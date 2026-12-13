import { existsSync, mkdirSync, renameSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import type { Rect } from '../model/types';
import { Engine, fail } from './engine';
import { Human } from './human';

/** What the MCP tools need from a running viewer (null while none is up). */
export interface ViewerLink {
  url: string;
  /** Connected viewer tabs. */
  clients(): number;
  /** PNG (base64, no data: prefix) of an SVG, drawn by a connected tab; null when no tab can. */
  rasterize(svg: string, box: Rect, maxSize: number): Promise<string | null>;
  /** Opens the viewer in the user's browser. */
  openInBrowser(): boolean;
}

export interface AppOptions {
  /** A .nodal file: loaded when it exists, written after every change. */
  file?: string | null;
  autosave?: boolean;
}

let writeSeq = 0;

/** The engine, the human's markup, the file on disk and the viewer, as one session. */
export class App {
  engine: Engine;
  human = new Human();
  file: string | null;
  autosave: boolean;
  viewer: ViewerLink | null = null;
  /** Starts the viewer on demand (set by the CLI; absent in pure headless use). */
  startViewer: (() => Promise<ViewerLink>) | null = null;
  lastSaveError: string | null = null;

  constructor(opts: AppOptions = {}) {
    this.file = opts.file ? resolve(opts.file) : null;
    this.autosave = opts.autosave ?? !!this.file;
    this.engine = new Engine(this.file && existsSync(this.file) ? Engine.parse(readFileSync(this.file, 'utf8')) : undefined);
    this.engine.onChange((why) => {
      // switching the working page changes nothing on disk
      if (why.startsWith('page ')) return;
      if (this.autosave && this.file) {
        try {
          this.write(this.file);
          this.lastSaveError = null;
        } catch (e) {
          this.lastSaveError = (e as Error).message;
        }
      }
    });
  }

  /** Writes the document atomically. */
  write(path: string, text: string | Uint8Array = this.engine.toText()) {
    const p = resolve(path);
    mkdirSync(dirname(p), { recursive: true });
    // pid + a counter: two writes in the same millisecond (or two servers on one file) never share a temp file
    const tmp = `${p}.tmp-${process.pid}-${(++writeSeq).toString(36)}-${Date.now().toString(36)}`;
    writeFileSync(tmp, text);
    renameSync(tmp, p);
    return p;
  }

  save(path?: string): string {
    const p = path ? resolve(path) : (this.file ?? fail('bad_params', 'No file yet: pass path'));
    this.write(p);
    if (!this.file || path) {
      this.file = p;
      this.autosave = true;
    }
    return p;
  }

  open(path: string) {
    const p = resolve(path);
    if (!existsSync(p)) fail('not_found', `No file ${p}`);
    const doc = Engine.parse(readFileSync(p, 'utf8'));
    this.file = p;
    this.autosave = true;
    // the file is already on disk: don't rewrite it on load
    const keep = this.autosave;
    this.autosave = false;
    this.engine.replace(doc, `open ${p}`);
    this.autosave = keep;
    return p;
  }

  async ensureViewer(): Promise<ViewerLink | null> {
    if (this.viewer) return this.viewer;
    if (!this.startViewer) return null;
    this.viewer = await this.startViewer();
    return this.viewer;
  }
}
