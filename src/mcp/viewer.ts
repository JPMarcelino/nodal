import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import process from 'node:process';
import { docPages } from '../model/pages';
import type { Rect } from '../model/types';
import type { App, ViewerLink } from './app';
import { rasterScale, sceneSvg, viewerMeta, type Theme } from './render';
import { VERSION } from './server';
import { WsConn, acceptUpgrade } from './ws';
import VIEWER_HTML from './viewer.html?raw';

/**
 * The human's window: a tiny page (inlined HTML + vanilla JS) served on
 * 127.0.0.1, streaming Nodal's rendering of the circuit over a WebSocket on
 * every change, and taking the human's sketches, notes, selection and
 * Send / Approve back to the agent. A random key in the URL keeps other web
 * pages (and other users of the machine) out.
 */

export interface ViewerOptions {
  port?: number;
  /** Try this port first, falling back to any free one. */
  preferPort?: number;
  token?: string;
  log?: (s: string) => void;
}

interface Client {
  ws: WsConn;
  theme: Theme;
  page: string | null;
  sentRev: number;
  /** This tab asked for the rule check (off by default). */
  erc: boolean;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export class Viewer implements ViewerLink {
  url = '';
  port = 0;
  readonly token: string;
  private server: any = null;
  private clientsSet = new Set<Client>();
  private cache = new Map<string, { svg: string; box: Rect; meta: unknown }>();
  /** Rasterize requests waiting for a tab, and which tab was asked. */
  private pending = new Map<string, { client: Client; finish: (png: string | null) => void }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private log: (s: string) => void;
  private unsub: (() => void)[] = [];

  constructor(
    private app: App,
    private opts: ViewerOptions = {},
  ) {
    this.token = opts.token ?? randomBytes(12).toString('base64url');
    this.log = opts.log ?? (() => {});
  }

  clients() {
    return this.clientsSet.size;
  }

  async start(): Promise<string> {
    const tryListen = (port: number) =>
      new Promise<any>((resolve, reject) => {
        const srv = createServer((req: any, res: any) => this.http(req, res));
        srv.on('upgrade', (req: any, socket: any, head: any) => this.upgrade(req, socket, head));
        srv.once('error', reject);
        srv.listen(port, '127.0.0.1', () => resolve(srv));
      });
    const first = this.opts.port ?? this.opts.preferPort ?? 0;
    try {
      this.server = await tryListen(first);
    } catch (e) {
      if (this.opts.port !== undefined || first === 0) throw e;
      this.server = await tryListen(0);
    }
    this.port = this.server.address().port;
    this.url = `http://127.0.0.1:${this.port}/?k=${this.token}`;
    this.unsub.push(this.app.engine.onChange(() => this.schedule()));
    this.unsub.push(
      this.app.human.onChange((what) => {
        if (what === 'annotations') this.broadcast({ t: 'annotations', list: this.app.human.annotations });
        else this.broadcast(this.statusMsg());
      }),
    );
    return this.url;
  }

  stop() {
    for (const u of this.unsub) u();
    this.unsub = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const { finish } of [...this.pending.values()]) finish(null);
    for (const c of this.clientsSet) c.ws.close();
    this.clientsSet.clear();
    this.server?.close();
  }

  openInBrowser(): boolean {
    const [cmd, args] = process.platform === 'darwin' ? ['open', [this.url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', this.url]] : ['xdg-open', [this.url]];
    try {
      const child = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' });
      child.on('error', () => this.log(`nodal-mcp: could not open a browser; open ${this.url}`));
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  /* ---------------- HTTP ---------------- */

  private hostOk(req: any) {
    const host = String(req.headers.host ?? '');
    return host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}` || host === `[::1]:${this.port}`;
  }

  private http(req: any, res: any) {
    const url = new URL(req.url ?? '/', 'http://x');
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    if (!this.hostOk(req)) {
      res.writeHead(421, headers);
      return res.end('Misdirected request');
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, app: 'nodal-mcp', version: VERSION, tabs: this.clientsSet.size }));
    }
    if (url.pathname !== '/' && url.pathname !== '/index.html' && url.pathname !== '/download') {
      res.writeHead(404, headers);
      return res.end('Not found');
    }
    if (url.searchParams.get('k') !== this.token) {
      res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      return res.end('Nodal viewer: open the full URL the agent gave you (it carries a key).');
    }
    if (url.pathname === '/download') return this.download(url, res, headers);
    res.writeHead(200, {
      ...headers,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(VIEWER_HTML);
  }

  /** One-click downloads for the human: the .nodal file, or the page as SVG. */
  private download(url: URL, res: any, headers: Record<string, string>) {
    const e = this.app.engine;
    const format = url.searchParams.get('format') === 'svg' ? 'svg' : 'nodal';
    const pages = docPages(e.doc);
    const want = url.searchParams.get('page');
    const page = want && pages.some((p) => p.id === want) ? want : e.page;
    const base = (e.doc.name || 'circuit').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'circuit';
    try {
      const body = format === 'svg' ? sceneSvg(e.doc, page, url.searchParams.get('theme') === 'dark' ? 'dark' : 'light').svg : e.toText();
      res.writeHead(200, {
        ...headers,
        'content-type': format === 'svg' ? 'image/svg+xml; charset=utf-8' : 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${base}.${format}"`,
        // an SVG opened from here must not run anything
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      });
      res.end(body);
    } catch (err) {
      res.writeHead(500, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end(`Export failed: ${(err as Error).message}`);
    }
  }

  private upgrade(req: any, socket: any, head?: any) {
    const url = new URL(req.url ?? '/', 'http://x');
    const origin = req.headers.origin as string | undefined;
    const originOk = !origin || origin === `http://127.0.0.1:${this.port}` || origin === `http://localhost:${this.port}`;
    if (url.pathname !== '/ws' || url.searchParams.get('k') !== this.token || !this.hostOk(req) || !originOk) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const ws = acceptUpgrade(req, socket, head);
    if (!ws) return;
    const c: Client = { ws, theme: url.searchParams.get('theme') === 'dark' ? 'dark' : 'light', page: null, sentRev: -1, erc: false };
    this.clientsSet.add(c);
    ws.onclose = () => {
      this.clientsSet.delete(c);
      // a picture this tab was drawing will never come: let circuit_view fall back to SVG now
      for (const p of [...this.pending.values()]) if (p.client === c) p.finish(null);
    };
    ws.onmessage = (text) => this.onMessage(c, text);
    this.sendScene(c);
    ws.send(JSON.stringify({ t: 'annotations', list: this.app.human.annotations }));
    ws.send(JSON.stringify(this.statusMsg()));
  }

  /* ---------------- streaming ---------------- */

  private statusMsg() {
    const h = this.app.human;
    return { t: 'status', status: h.status, waiting: h.waiting, selection: h.selection, events: h.events.slice(-30).map((e) => ({ kind: e.kind, text: e.text, t: e.t })) };
  }

  private broadcast(msg: unknown) {
    const text = JSON.stringify(msg);
    for (const c of this.clientsSet) c.ws.send(text);
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const c of this.clientsSet) this.sendScene(c);
    }, 40);
  }

  private scene(page: string, theme: Theme, erc: boolean) {
    const key = `${this.app.engine.rev}|${page}|${theme}|${erc ? 'erc' : ''}`;
    let hit = this.cache.get(key);
    if (!hit) {
      const doc = this.app.engine.doc;
      const { svg, box } = sceneSvg(doc, page, theme);
      hit = { svg, box, meta: viewerMeta(doc, page, erc) };
      if (this.cache.size > 8) this.cache.clear();
      this.cache.set(key, hit);
    }
    return hit;
  }

  private sendScene(c: Client) {
    const e = this.app.engine;
    const pages = docPages(e.doc);
    // a page that went away (new / open / load / deleted) sends the tab back to the agent's page
    if (c.page && !pages.some((p) => p.id === c.page)) c.page = null;
    const page = c.page ?? e.page;
    const s = this.scene(page, c.theme, c.erc);
    c.sentRev = e.rev;
    c.ws.send(
      JSON.stringify({
        t: 'scene',
        rev: e.rev,
        name: e.doc.name,
        page,
        agentPage: e.page,
        pages: pages.map((p) => ({ id: p.id, name: p.name })),
        grid: e.doc.settings.grid,
        theme: c.theme,
        svg: s.svg,
        box: s.box,
        meta: s.meta,
        file: this.app.file,
      }),
    );
  }

  /* ---------------- from the human ---------------- */

  private onMessage(c: Client, text: string) {
    let m: any;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    const h = this.app.human;
    if (c.page && !docPages(this.app.engine.doc).some((p) => p.id === c.page)) c.page = null;
    const page = c.page ?? this.app.engine.page;
    switch (m?.t) {
      case 'theme':
        c.theme = m.theme === 'dark' ? 'dark' : 'light';
        this.sendScene(c);
        break;
      case 'erc':
        c.erc = m.on === true;
        this.sendScene(c);
        break;
      case 'page':
        c.page = typeof m.page === 'string' ? m.page : null;
        this.sendScene(c);
        break;
      case 'ann.add':
        h.add(m.ann, page);
        break;
      case 'ann.edit':
        h.editNote(m.id, m.text);
        break;
      case 'ann.move':
        h.moveNote(m.id, m.at, m.target === undefined ? undefined : m.target);
        break;
      case 'ann.restore':
        // the human's own undo / redo of markup: bring a removed mark back as it was
        if (Array.isArray(m.list)) for (const a of m.list.slice(0, 200)) h.add(a, typeof a?.page === 'string' && docPages(this.app.engine.doc).some((p) => p.id === a.page) ? a.page : page);
        break;
      case 'ann.remove':
        h.remove(m.ids);
        break;
      case 'ann.clear':
        h.clear();
        break;
      case 'select':
        h.select(m.ids);
        break;
      case 'send':
        h.submit('message', m.text, m.refs);
        break;
      case 'approve':
        h.submit('approve', m.text, m.refs);
        break;
      case 'raster.result': {
        const p = this.pending.get(String(m.id));
        if (p && p.client === c) p.finish(typeof m.png === 'string' && m.png.startsWith('data:image/png;base64,') ? m.png.slice('data:image/png;base64,'.length) : null);
        break;
      }
    }
  }

  /** Asks the most recently connected tab to draw an SVG to PNG. */
  rasterize(svg: string, box: Rect, maxSize: number): Promise<string | null> {
    const tabs = [...this.clientsSet];
    const c = tabs[tabs.length - 1];
    if (!c) return Promise.resolve(null);
    const id = randomBytes(6).toString('hex');
    const scale = rasterScale(box, maxSize);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), 10000);
      const finish = (png: string | null) => {
        clearTimeout(timer);
        if (!this.pending.delete(id)) return;
        resolve(png);
      };
      this.pending.set(id, { client: c, finish });
      c.ws.send(JSON.stringify({ t: 'raster', id, svg, w: Math.max(1, Math.round(box.w * scale)), h: Math.max(1, Math.round(box.h * scale)) }));
    });
  }
}
