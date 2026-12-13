import type { App } from './app';
import { INSTRUCTIONS } from './docs';
import { RESOURCES, TOOLS, callTool, readResource } from './tools';

/**
 * The MCP protocol over stdio: newline-delimited JSON-RPC 2.0 (no SDK needed).
 * Requests are handled concurrently, so a human_feedback that waits for the
 * human never blocks other calls.
 */

export const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/* eslint-disable @typescript-eslint/no-explicit-any */
type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any; result?: any; error?: any };

export type Notify = (method: string, params: unknown) => void;

const err = (id: Msg['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const ok = (id: Msg['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });

/** Answers one JSON-RPC message (null for notifications); `signal` aborts a long call (cancellation). */
export async function handleMessage(app: App, msg: Msg, notify: Notify = () => {}, signal?: AbortSignal): Promise<unknown | null> {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') return msg && 'id' in msg && !('result' in msg) && !('error' in msg) ? err(msg.id, -32600, 'Invalid request') : null;
  const isRequest = msg.id !== undefined && msg.id !== null;
  const p = msg.params ?? {};
  try {
    switch (msg.method) {
      case 'initialize': {
        const asked = String(p.protocolVersion ?? '');
        return ok(msg.id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[1],
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } },
          serverInfo: { name: 'nodal', title: 'Nodal circuit designer', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return isRequest ? ok(msg.id, {}) : null;
      case 'tools/list':
        return ok(msg.id, { tools: TOOLS });
      case 'tools/call': {
        const token = p._meta?.progressToken;
        let n = 0;
        const progress = token !== undefined ? (message: string) => notify('notifications/progress', { progressToken: token, progress: ++n, message }) : undefined;
        return ok(msg.id, await callTool(app, String(p.name ?? ''), p.arguments ?? {}, { progress, signal }));
      }
      case 'resources/list':
        return ok(msg.id, { resources: RESOURCES });
      case 'resources/templates/list':
        return ok(msg.id, { resourceTemplates: [] });
      case 'resources/read':
        return ok(msg.id, { contents: [readResource(app, String(p.uri ?? ''))] });
      case 'prompts/list':
        return ok(msg.id, { prompts: [] });
      case 'logging/setLevel':
        return ok(msg.id, {});
      default:
        if (!isRequest) return null; // notifications/initialized, cancelled, …
        return err(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    return isRequest ? err(msg.id, -32603, (e as Error).message) : null;
  }
}

export interface StdioServer {
  /** Requests still being answered. */
  inflight(): number;
  /** Resolves once no request is in flight. */
  idle(): Promise<void>;
}

const key = (id: unknown) => JSON.stringify(id);

/**
 * Serves MCP on a readable / writable pair (process.stdin / stdout).
 * notifications/cancelled aborts the named request (a human_feedback wait
 * stops at once) and its answer is never written, as the spec asks.
 */
export function serveStdio(app: App, input: any, output: any, log: (s: string) => void = () => {}): StdioServer {
  const write = (v: unknown) => output.write(`${JSON.stringify(v)}\n`);
  const notify: Notify = (method, params) => write({ jsonrpc: '2.0', method, params });
  const running = new Map<string, AbortController>();
  let pending = 0;
  const idlers: (() => void)[] = [];
  const settle = () => {
    if (pending) return;
    for (const fn of idlers.splice(0)) fn();
  };
  const handle = (m: Msg): Promise<unknown | null> => {
    if (m && typeof m === 'object' && m.method === 'notifications/cancelled') {
      const id = m.params?.requestId;
      if (id !== undefined) running.get(key(id))?.abort();
      return Promise.resolve(null);
    }
    const isCall = m && typeof m === 'object' && m.id !== undefined && m.id !== null && typeof m.method === 'string';
    if (!isCall) return handleMessage(app, m, notify);
    const ac = new AbortController();
    const k = key(m.id);
    running.set(k, ac);
    return handleMessage(app, m, notify, ac.signal)
      .then((answer) => (ac.signal.aborted ? null : answer))
      .finally(() => {
        if (running.get(k) === ac) running.delete(k);
      });
  };
  let buf = '';
  input.setEncoding?.('utf8');
  input.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg: Msg | Msg[];
      try {
        msg = JSON.parse(line);
      } catch {
        write(err(null, -32700, 'Parse error'));
        continue;
      }
      const list = Array.isArray(msg) ? msg : [msg];
      pending++;
      Promise.all(list.map(handle))
        .then((answers) => {
          const real = answers.filter((a) => a !== null);
          if (!real.length) return;
          write(Array.isArray(msg) ? real : real[0]);
        })
        .catch((e) => log(`nodal-mcp: ${(e as Error).stack ?? e}`))
        .finally(() => {
          pending--;
          settle();
        });
    }
  });
  return {
    inflight: () => pending,
    idle: () => (pending ? new Promise<void>((r) => idlers.push(r)) : Promise.resolve()),
  };
}
