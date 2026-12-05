import catalog from './catalog.json';
import { sharedDoc } from '../store/store';
import { installGuard } from './guard';
import { runCall } from './run';
import { A, logAgent, setAgent, useAgent } from './state';
import { isLoopbackAgentUrl } from './url';

export { isLoopbackAgentUrl };

/**
 * The app's end of the agent link: a WebSocket to the agent bridge
 * (agent-bridge/nodal-agent.mjs), a small local program that agents reach
 * over MCP, HTTP or its command line. The bridge forwards each call here; the
 * app runs it (agent/run.ts) and answers. Nothing is listened on in the app
 * itself, so a web page can't drive it: the bridge decides who may call.
 *
 *   bridge → app  { type: 'call', id, method, params }
 *   app → bridge  { type: 'result', id, result } | { type: 'result', id, error }
 *   app → bridge  { type: 'hello', … } on connect, { type: 'event', entry } for the activity feed
 *   bridge → app  { type: 'cancel', id } the bridge timed the call out: skip it if it hasn't started
 *   bridge → app  { type: 'clients', count } agents connected; { type: 'standby' } another window took the link
 */

let ws: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let backoff = 1000;
let standingBy = false;
/** Calls run one after another, in the order they came. */
let queue: Promise<void> = Promise.resolve();
/** Calls the bridge gave up on (timed out or cancelled by MCP) before they started: skipped, not run late. */
const cancelled = new Set<unknown>();

function send(msg: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function connect() {
  clearTimeout(retry);
  const { url, enabled, paused } = A();
  if (!enabled || paused || ws) return;
  if (!isLoopbackAgentUrl(url)) {
    setAgent({ linkError: `Refused ${url}: the agent bridge must run on this computer (ws://127.0.0.1)` });
    return;
  }
  let sock: WebSocket;
  try {
    sock = new WebSocket(url);
  } catch (e) {
    setAgent({ linkError: (e as Error).message });
    return schedule();
  }
  ws = sock;
  sock.onopen = () => {
    if (ws !== sock) return;
    backoff = 1000;
    standingBy = false;
    setAgent({ connected: true, standby: false, linkError: null });
    const doc = sharedDoc();
    send({
      type: 'hello',
      role: 'app',
      app: 'nodal',
      version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
      catalogVersion: catalog.version,
      methods: catalog.methods.length,
      catalog,
      doc: { id: doc.id ?? null, name: doc.name },
    });
    logAgent({ kind: 'system', text: 'Connected to the agent bridge' });
  };
  sock.onmessage = (ev) => {
    if (ws !== sock) return;
    let msg: { type?: string; id?: unknown; method?: string; params?: Record<string, unknown>; count?: number };
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type === 'call' && typeof msg.method === 'string') {
      const { id, method, params } = msg;
      queue = queue
        .then(async () => {
          if (cancelled.delete(id)) return;
          const res = await runCall(method, params ?? {});
          send({ type: 'result', id, ...res });
        })
        .catch((e) => {
          console.error('[agent] queue error', e);
          send({ type: 'result', id, error: { code: 'internal', message: (e as Error)?.message ?? String(e) } });
        });
    } else if (msg.type === 'cancel') {
      cancelled.add(msg.id);
      // ids of calls that already finished would otherwise pile up
      if (cancelled.size > 1000) cancelled.clear();
    } else if (msg.type === 'clients') {
      setAgent({ clients: msg.count ?? 0 });
    } else if (msg.type === 'standby') {
      // Another Nodal window took over the bridge — stay in standby instead of ping-pong reconnecting.
      standingBy = true;
      setAgent({ standby: true, linkError: 'Another Nodal window has the agent link' });
    }
  };
  sock.onerror = () => {
    if (ws !== sock) return;
    setAgent({ linkError: `No agent bridge at ${url}` });
  };
  sock.onclose = () => {
    // a socket replaced by a newer one (URL changed, link restarted) must not touch the new link
    if (ws !== sock) return;
    const was = A().connected;
    ws = null;
    setAgent({ connected: false });
    if (was) logAgent({ kind: 'system', text: standingBy ? 'Agent link moved to another window' : 'Agent bridge disconnected' });
    if (!standingBy) schedule();
  };
}

function schedule() {
  clearTimeout(retry);
  const { enabled, paused } = A();
  if (!enabled || paused || standingBy) return;
  retry = setTimeout(connect, backoff);
  backoff = Math.min(10000, backoff * 1.6);
}

function disconnect() {
  clearTimeout(retry);
  const sock = ws;
  ws = null;
  sock?.close();
  setAgent({ connected: false });
}

/** Turns the agent link on or off (remembered across visits). */
export function setAgentLink(on: boolean, url?: string) {
  standingBy = false;
  if (url) setAgent({ url });
  setAgent({ enabled: on, standby: false, paused: false, linkError: null });
  disconnect();
  if (on) {
    backoff = 1000;
    connect();
  }
}

/** Immediately drops and re-establishes the bridge connection (resets backoff & standby). */
export function reconnectAgentLink() {
  standingBy = false;
  setAgent({ enabled: true, standby: false, paused: false, linkError: null });
  disconnect();
  backoff = 1000;
  connect();
}

/** Stops/disconnects the bridge link while keeping the panel open so the user can reconnect anytime. */
export function pauseAgentLink() {
  standingBy = false;
  releaseAgent();
  setAgent({ paused: true, standby: false, linkError: null, clients: 0 });
  disconnect();
  logAgent({ kind: 'user', text: 'Stopped the agent link' });
}

/** Asks the local bridge process to shut down cleanly and pauses the link. */
export function stopAgentBridge() {
  standingBy = false;
  releaseAgent();
  if (ws?.readyState === WebSocket.OPEN) {
    send({ type: 'shutdown' });
  }
  setAgent({ paused: true, standby: false, linkError: null, clients: 0 });
  disconnect();
  logAgent({ kind: 'user', text: 'Stopped the local agent bridge process' });
}

/** Reclaims the bridge link from standby (e.g. when another Nodal window took it). */
export function takeOverAgentLink() {
  reconnectAgentLink();
}

/** The user ends the agent's session from the panel: the guard lifts. */
export function releaseAgent() {
  const a = A();
  if (a.status !== 'working') return;
  setAgent({ status: 'done', progress: null });
  logAgent({ kind: 'user', text: 'Marked the agent done (guard lifted)' });
  send({ type: 'event', entry: { kind: 'user', text: 'The user marked your work done; the guard is lifted.' } });
}

let started = false;
/** Starts the link (once, at startup): `?agent` / `#agent` in the address turns it on, with an optional bridge URL. */
export function startAgentLink() {
  if (started) return;
  started = true;
  installGuard();
  try {
    const q = new URLSearchParams(location.search);
    const fromHash = /(?:^#|[&#])agent(?:=([^&]*))?/.exec(location.hash);
    if (q.has('agent') || fromHash) {
      const raw = q.get('agent') || (fromHash?.[1] ? decodeURIComponent(fromHash[1]) : '');
      setAgent({ enabled: true, ...(raw && /^wss?:\/\//.test(raw) && isLoopbackAgentUrl(raw) ? { url: raw } : /^\d+$/.test(raw) ? { url: `ws://127.0.0.1:${raw}/app` } : {}) });
    }
  } catch {
    /* no location (tests) */
  }
  // the activity log goes out to the bridge too, for agents watching the feed
  useAgent.subscribe((s, prev) => {
    if (s.log !== prev.log && s.log.length) {
      const last = s.log[s.log.length - 1];
      if (last !== prev.log[prev.log.length - 1] && (last.kind === 'user' || last.kind === 'system')) send({ type: 'event', entry: { kind: last.kind, text: last.text, t: last.t } });
    }
  });
  if (A().enabled) connect();
}
