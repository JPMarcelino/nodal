import { create } from 'zustand';
import { isDesktop } from '../io/files';
import { createDoc } from '../model/doc';
import { resolvePage } from '../model/pages';
import type { CircuitDoc, Point } from '../model/types';
import * as A from '../store/actions';
import { X, useExplain } from '../store/explain';
import { S, sharedDoc, applyExternal, pauseAutosave, replaceDoc, set as setApp, toast, useStore, type AppState } from '../store/store';
import { importRoomKey, newRoomKey, open, randomId, seal } from './crypto';
import { SyncState, changedKeys, docFromEntries, writeEntries, type Entry } from './sync';

/*
 * A live session: the WebSocket to the room relay, encryption, document sync
 * and presence (cursors, selections, viewports). See sync.ts for the merge
 * rules and collab-server/ for the relay.
 *
 * Share links are view-only. Whoever starts a session keeps a secret edit
 * token for the room (in localStorage, never in the link) and the relay only
 * accepts changes from connections that present it. Viewers get their own
 * circuit back when they leave, or keep a copy of the shared one with
 * "Leave and keep a copy". When the host leaves, the room ends: the relay
 * deletes it and disconnects everyone.
 */

/**
 * The relay for live sessions. A company build can point it at its own relay
 * (VITE_COLLAB_URL=wss://…, see collab-server/) or turn live sessions off
 * entirely (VITE_COLLAB_URL=off): then nothing ever connects to a relay.
 */
export const COLLAB_URL: string = import.meta.env.VITE_COLLAB_URL ?? 'wss://nodal-collab.nodal-collab.workers.dev';
export const COLLAB_ENABLED = !!COLLAB_URL && COLLAB_URL !== 'off';
/** Links made from the desktop app point at the web app, so anyone can open them. */
export const PUBLIC_APP_URL: string = import.meta.env.VITE_PUBLIC_APP_URL || 'https://jpmarcelino.github.io/nodal/';

export interface PeerView {
  /** World point at the centre of their canvas. */
  cx: number;
  cy: number;
  zoom: number;
}

export interface Peer {
  id: string;
  name: string;
  color: string;
  cursor?: Point;
  selection: string[];
  view?: PeerView;
  /** Page they have open (unset: an older client, taken to be on the first page). */
  page?: string;
  /** Laser pointer: 1 = laser tool on, 2 = button held (draws a trail). */
  laser?: number;
  /** Can change the circuit (the person who shared it), rather than only watch. */
  edit?: boolean;
}

export interface Me {
  name: string;
  color: string;
}

export interface CollabState {
  status: 'off' | 'connecting' | 'live' | 'reconnecting';
  link: string | null;
  limit?: { retryAt: number; billing: boolean };
  me: Me;
  peers: Record<string, Peer>;
  /** Peer whose viewport this client mirrors. */
  following: string | null;
}

export const PEER_COLORS = ['#e8590c', '#1c7ed6', '#2f9e44', '#c2255c', '#7048e8', '#0c8599', '#e67700', '#5c940d', '#ae3ec9', '#d6336c'];
const PEER_GREY = '#868e96';
/** A colour is drawn straight into CSS and SVG, so only plain hex is allowed (never url(…)). */
const PEER_COLOR = /^#[0-9a-f]{6}$/i;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Presence fields come from other people's browsers: keep only what can safely be drawn. */
const asPeerColor = (v: unknown): string => (typeof v === 'string' && PEER_COLOR.test(v) ? v : PEER_GREY);
const asPeerPoint = (v: unknown): Point | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const { x, y } = v as Partial<Point>;
  return isNum(x) && isNum(y) ? { x, y } : undefined;
};
const asPeerView = (v: unknown): PeerView | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const { cx, cy, zoom } = v as Partial<PeerView>;
  return isNum(cx) && isNum(cy) && isNum(zoom) && zoom > 0 ? { cx, cy, zoom } : undefined;
};
const asPeerSelection = (v: unknown): string[] =>
  Array.isArray(v) ? v.slice(0, 500).filter((id): id is string => typeof id === 'string') : [];
const ADJECTIVES = ['Swift', 'Bright', 'Quiet', 'Clever', 'Steady', 'Lucky', 'Bold', 'Calm', 'Keen', 'Nimble', 'Sunny', 'Brave'];
const PARTS = ['Capacitor', 'Resistor', 'Inductor', 'Diode', 'Transistor', 'Relay', 'Crystal', 'Fuse', 'Op-amp', 'Mosfet', 'Varistor', 'Thermistor'];
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

const ME_KEY = 'nodal.collab.me';
function loadMe(): Me {
  try {
    const raw = JSON.parse(localStorage.getItem(ME_KEY) ?? 'null') as Me | null;
    if (raw && typeof raw.name === 'string') {
      if (typeof raw.color === 'string' && PEER_COLOR.test(raw.color)) return raw;
      // keep the person's name; only the unusable colour is replaced
      const me = { ...raw, color: pick(PEER_COLORS) };
      localStorage.setItem(ME_KEY, JSON.stringify(me));
      return me;
    }
  } catch {
    /* fall through */
  }
  const me = { name: `${pick(ADJECTIVES)} ${pick(PARTS)}`, color: pick(PEER_COLORS) };
  localStorage.setItem(ME_KEY, JSON.stringify(me));
  return me;
}

/** Edit tokens of the rooms this browser started, by room id. */
const OWNED_KEY = 'nodal.collab.owned';
function ownedTokens(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(OWNED_KEY) ?? 'null') as Record<string, string> | null;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}
function forgetToken(r: string) {
  const owned = ownedTokens();
  delete owned[r];
  localStorage.setItem(OWNED_KEY, JSON.stringify(owned));
}
function rememberToken(r: string, token: string) {
  // the newest rooms only: older sessions can still be watched, just not edited from here
  const kept = Object.entries(ownedTokens()).filter(([id]) => id !== r).slice(-49);
  localStorage.setItem(OWNED_KEY, JSON.stringify(Object.fromEntries([...kept, [r, token]])));
}

export const useCollab = create<CollabState>(() => ({ status: 'off', link: null, me: loadMe(), peers: {}, following: null }));
const C = () => useCollab.getState();
const setC = (p: Partial<CollabState> | ((s: CollabState) => Partial<CollabState>)) => useCollab.setState(p);

/* ------------------------------------------------------------------ */
/* Session state                                                       */
/* ------------------------------------------------------------------ */

let ws: WebSocket | null = null;
let room = '';
let key: CryptoKey | null = null;
let myId = '';
let sync = new SyncState();
/** The document as last sent / received; local edits are the diff against it. */
let lastSynced: CircuitDoc | null = null;
/** Guests replace their document with the room's on their first connect. */
let awaitingRoom = false;
/** Secret that lets this client edit the room (only the person who started it has one). */
let editToken: string | undefined;
/** What a guest had open before joining, put back when they leave. */
let ownDoc: Pick<AppState, 'doc' | 'page' | 'past' | 'future' | 'filePath' | 'dirty' | 'view'> | null = null;
let connectedOnce = false;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Set while this module writes to the store, so those writes aren't sent back out. */
let applying = false;
let followApplying = false;
let inbox: Promise<void> = Promise.resolve();
let outbox: Promise<void> = Promise.resolve();

const live = () => C().status !== 'off';

function quietly(fn: () => void) {
  applying = true;
  try {
    fn();
  } finally {
    applying = false;
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function linkFor(r: string, k: string): string {
  const base = isDesktop() ? PUBLIC_APP_URL : `${location.origin}${location.pathname}`;
  return `${base}#room=${r},${k}`;
}

/** Extracts room id and key from a share link (or just its #fragment). */
export function parseLink(text: string): { room: string; key: string } | null {
  const m = text.trim().match(/#room=([A-Za-z0-9_-]{8,64}),([A-Za-z0-9_-]{16,64})/);
  return m ? { room: m[1], key: m[2] } : null;
}

// Only a subscriber who has already hit a limit may opt in. Never persist the key,
// include it in a link, or send it to peers. An ordinary session needs no HTTP call.
let memberKey = '';
export const subscriptionUrl = /^https:\/\/[a-z0-9.-]+\/subscribe$/.test(import.meta.env.VITE_SUBSCRIPTION_URL ?? '')
  ? import.meta.env.VITE_SUBSCRIPTION_URL as string : '';

export async function useSharingKey(value: string) {
  if (!C().limit?.billing || !subscriptionUrl || !/^[A-Za-z0-9_-]{43}$/.test(value) || !COLLAB_URL.startsWith('wss://'))
    throw new Error('Please check your sharing key.');
  memberKey = value;
  return startSession();
}

async function reserve(r: string, token: string) {
  if (!memberKey) return;
  let response: Response;
  try {
    response = await fetch(COLLAB_URL.replace(/^wss:/, 'https:') + '/permit/' + r, {
      method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { Authorization: 'Bearer ' + memberKey }, body: token, signal: AbortSignal.timeout(7000),
    });
  } catch {
    memberKey = '';
    throw new Error('Couldn’t check your subscription. Try again or use free sharing.');
  }
  if (response.status === 204) return;
  memberKey = '';
  if (response.status === 429) throw new Error('Please wait a minute before starting another session.');
  if (response.status === 401 || response.status === 403) throw new Error('We couldn’t find active sharing for that key.');
  throw new Error('Couldn’t check your subscription. Try again or use free sharing.');
}

/** Resolve only once the relay has accepted this room. Never copy a refused link. */
export function accepted(link: string): Promise<boolean> {
  const ready = () => C().link !== link || C().status === 'live';
  if (ready()) return Promise.resolve(C().link === link);
  return new Promise(resolve => {
    const stop = useCollab.subscribe(() => {
      if (!ready()) return;
      stop();
      resolve(C().link === link);
    });
  });
}

/** Opens a new room with the current circuit and returns its share link. */
export async function startSession(): Promise<string> {
  if (!COLLAB_ENABLED) throw new Error('Live sessions are turned off in this build');
  const r = randomId(12);
  const k = newRoomKey();
  const token = randomId(24);
  await reserve(r, token);
  rememberToken(r, token);
  await connect(r, k, false);
  return linkFor(r, k);
}

/** Joins the room in a share link, replacing the open circuit with the shared one. */
export async function joinSession(link: string): Promise<boolean> {
  if (!COLLAB_ENABLED) {
    toast('Live sessions are turned off in this build', 'error');
    return false;
  }
  const parsed = parseLink(link);
  if (!parsed) {
    toast('That is not a Nodal session link', 'error');
    return false;
  }
  if (live() && parsed.room === room) return true;
  await connect(parsed.room, parsed.key, true);
  return true;
}

export async function leaveSession(opts?: { keepCopy?: boolean }) {
  if (!live()) return;
  flushLocal();
  if (saveTimer) await saveNow();
  await outbox;
  const viewer = S().viewOnly;
  const shared = sharedDoc();
  // the host leaving ends the room for everyone, and the relay deletes it
  const ended = !viewer && !!editToken && ws?.readyState === WebSocket.OPEN;
  if (ended) {
    ws!.send(JSON.stringify({ t: 'end' }));
    forgetToken(room);
  }
  shutdown();
  if (opts?.keepCopy && viewer) {
    // a dynamic import: fileActions pulls in the export stack, which session.ts must not depend on
    const { openSessionCopy } = await import('../io/fileActions');
    if (await openSessionCopy(shared)) toast('Left the live session. A copy of the circuit is open.', 'info');
    return;
  }
  toast(
    viewer
      ? 'Left the live session. Your own circuit is back.'
      : ended
        ? 'Ended the live session. The circuit stays open here.'
        : 'Left the live session. The circuit stays open here; the room is deleted within a day.',
    'info',
  );
}

/** Whether leaving ends the session for everyone (this client is its host). */
export const isHost = () => live() && !!editToken && !S().viewOnly;

export function setMyName(name: string) {
  const me = { ...C().me, name: name.trim().slice(0, 40) || C().me.name };
  setC({ me });
  localStorage.setItem(ME_KEY, JSON.stringify(me));
  sendPresence();
}

export function setMyColor(color: string) {
  if (!PEER_COLOR.test(color)) return;
  const me = { ...C().me, color };
  setC({ me });
  localStorage.setItem(ME_KEY, JSON.stringify(me));
  sendPresence();
}

export function follow(id: string | null) {
  setC({ following: id && id !== C().following ? id : null });
  const p = id ? C().peers[id] : undefined;
  if (p?.view) followView(p.view);
}

/** Joins the session in the page URL, if there is one (web). */
export function joinFromUrl() {
  if (isDesktop() || !COLLAB_ENABLED) return;
  const check = () => {
    if (parseLink(location.hash)) void joinSession(location.hash);
  };
  check();
  window.addEventListener('hashchange', check);
}

/* ------------------------------------------------------------------ */
/* Connection                                                          */
/* ------------------------------------------------------------------ */

async function connect(r: string, k: string, guest: boolean) {
  if (live()) shutdown();
  try {
    key = await importRoomKey(k);
  } catch {
    toast('That session link is damaged (bad key)', 'error');
    return;
  }
  room = r;
  editToken = ownedTokens()[r];
  sync = new SyncState();
  awaitingRoom = guest;
  if (guest) {
    // the symbol editor page closes on joining (replaceDoc): keep the circuit set aside behind it
    const s = S().symbolSession?.stash ?? S();
    ownDoc = { doc: s.doc, page: s.page, past: s.past, future: s.future, filePath: s.filePath, dirty: s.dirty, view: s.view };
  }
  connectedOnce = false;
  failures = 0;
  if (!guest) {
    sync.seed(sharedDoc());
    lastSynced = sharedDoc();
  }
  pauseAutosave(true);
  const link = linkFor(r, k);
  setC({ status: 'connecting', limit: undefined, link, peers: {}, following: null });
  if (!isDesktop()) history.replaceState(null, '', `#room=${r},${k}`);
  openSocket();
}

function openSocket() {
  const sock = new WebSocket(`${COLLAB_URL}/room/${room}${editToken ? `?w=${editToken}` : ''}`);
  ws = sock;
  sock.onmessage = (e) => {
    if (sock !== ws || typeof e.data !== 'string') return;
    const msg = JSON.parse(e.data);
    // handled at once: the relay closes the socket right after, and that mustn't look like a dropped connection
    if (msg.t === 'limit' && !connectedOnce && !awaitingRoom && editToken) {
      forgetToken(room);
      shutdown();
      const retryAt = Number(msg.retryAt);
      if (Number.isFinite(retryAt) && retryAt > Date.now() && retryAt < Date.now() + 2 * 86400000)
        setC({ limit: { retryAt, billing: msg.billing === true } });
      else toast('Please try sharing again later.', 'info');
      return;
    }
    if (msg.t === 'ended') return roomEnded();
    inbox = inbox.then(() => handle(sock, msg)).catch((err) => console.warn('[collab]', err));
  };
  sock.onclose = () => {
    if (sock !== ws) return;
    ws = null;
    if (!live()) return;
    failures++;
    if (!connectedOnce && failures >= 4) {
      shutdown();
      toast('Could not reach the collaboration server. Check your connection and try again.', 'error');
      return;
    }
    setC({ status: connectedOnce ? 'reconnecting' : 'connecting', peers: {} });
    retryTimer = setTimeout(openSocket, Math.min(15000, 1000 * 2 ** Math.min(failures - 1, 4)));
  };
}

function roomEnded() {
  const viewer = S().viewOnly;
  const joining = awaitingRoom;
  forgetToken(room);
  shutdown();
  toast(
    joining ? 'This live session has ended.' : viewer ? 'The host ended the live session. Your own circuit is back.' : 'The live session was ended.',
    'info',
  );
}

function shutdown() {
  clearTimeout(retryTimer);
  clearTimeout(flushTimer);
  clearTimeout(saveTimer);
  clearTimeout(presenceTimer);
  flushTimer = saveTimer = presenceTimer = undefined;
  const sock = ws;
  ws = null;
  sock?.close(1000);
  key = null;
  lastSynced = null;
  sync = new SyncState();
  // a viewer's copy of the shared circuit goes away with the session
  if (ownDoc && S().viewOnly) quietly(() => setApp({ ...ownDoc!, selection: [], scope: undefined, highlight: null, wirePart: null }));
  ownDoc = null;
  awaitingRoom = false;
  setApp({ viewOnly: false });
  pauseAutosave(false);
  setC({ status: 'off', link: null, peers: {}, following: null });
  if (!isDesktop() && parseLink(location.hash)) history.replaceState(null, '', location.pathname + location.search);
}

function send(t: 'b' | 'p' | 'save', data: unknown) {
  const k = key;
  if (!k || (t !== 'p' && S().viewOnly)) return;
  outbox = outbox
    .then(async () => {
      const d = await seal(k, data);
      if (ws && ws.readyState === WebSocket.OPEN && key === k) ws.send(JSON.stringify({ t, d }));
    })
    .catch((err) => console.warn('[collab]', err));
}

type ServerMsg =
  | { t: 'init'; you: string; peers: string[]; editors?: string[]; edit?: boolean; snapshot: string | null }
  | { t: 'join'; id: string; edit?: boolean }
  | { t: 'leave'; id: string }
  | { t: 'b' | 'p'; from: string; d: string };

// An end notification bypasses the inbox and restores the guest's document
// immediately. Discard both queued and in-flight work from a retired socket.
async function handle(sock: WebSocket, msg: ServerMsg) {
  const k = key;
  if (!k || sock !== ws) return;
  switch (msg.t) {
    case 'init': {
      myId = msg.you;
      const peers: Record<string, Peer> = {};
      for (const id of msg.peers) peers[id] = { id, name: '…', color: '#868e96', selection: [], edit: msg.editors?.includes(id) };
      const snapshot = msg.snapshot ? await open<Entry[]>(k, msg.snapshot).catch(() => null) : null;
      if (sock !== ws) return;
      if (msg.snapshot && !snapshot) {
        shutdown();
        toast('Could not open this session: the link key does not match', 'error');
        return;
      }
      // set before the shared circuit arrives, so none of it lands in this viewer's version history
      setApp({ viewOnly: msg.edit !== true });
      if (awaitingRoom) {
        awaitingRoom = false;
        sync.clear();
        const doc = snapshot ? docFromEntries(sync.accept(snapshot)) : createDoc('Shared circuit');
        // everyone in a room shares one version history key
        quietly(() => replaceDoc({ ...doc, id: `room:${room}` }));
        lastSynced = S().doc;
        if (!snapshot && !msg.peers.length) toast('This session is empty: nobody has shared a circuit in it yet', 'info');
        setApp({ selection: [] });
        requestAnimationFrame(() => { if (sock === ws) A.fitView(); });
      } else {
        if (snapshot) mergeRemote(snapshot);
        // whoever opened the room, or reconnects after editing offline, brings the stored copy and the others up to date
        send('save', sync.snapshot(sharedDoc()));
        if (connectedOnce && msg.peers.length) send('b', sync.snapshot(sharedDoc()));
      }
      connectedOnce = true;
      failures = 0;
      setC({ status: 'live', peers });
      sendPresence();
      break;
    }
    case 'join': {
      setC((s) => ({ peers: { ...s.peers, [msg.id]: { id: msg.id, name: '…', color: '#868e96', selection: [], edit: msg.edit } } }));
      sendPresence();
      // one editor (lowest id is as good as any stable choice) catches the newcomer up; viewers can't
      const editors = Object.values(C().peers)
        .filter((p) => p.edit && p.id !== msg.id)
        .map((p) => p.id);
      if (!S().viewOnly && [myId, ...editors].sort()[0] === myId) send('b', sync.snapshot(sharedDoc()));
      break;
    }
    case 'leave':
      setC((s) => {
        const peers = { ...s.peers };
        delete peers[msg.id];
        return { peers, following: s.following === msg.id ? null : s.following };
      });
      break;
    case 'b': {
      const entries = await open<Entry[]>(k, msg.d).catch(() => null);
      if (sock === ws && Array.isArray(entries)) mergeRemote(entries);
      break;
    }
    case 'p': {
      const p = await open<Partial<Peer>>(k, msg.d).catch(() => null);
      if (sock !== ws || !p) return;
      const peer: Peer = {
        id: msg.from,
        name: typeof p.name === 'string' ? p.name.slice(0, 40) : '…',
        color: asPeerColor(p.color),
        cursor: asPeerPoint(p.cursor),
        selection: asPeerSelection(p.selection),
        view: asPeerView(p.view),
        page: typeof p.page === 'string' ? p.page.slice(0, 80) : undefined,
        laser: p.laser === 1 || p.laser === 2 ? p.laser : 0,
        edit: C().peers[msg.from]?.edit,
      };
      setC((s) => ({ peers: { ...s.peers, [msg.from]: peer } }));
      if (C().following === msg.from && peer.view) followView(peer.view);
      break;
    }
  }
}

function mergeRemote(entries: Entry[]) {
  flushLocal();
  const won = sync.accept(entries);
  if (!won.length) return;
  quietly(() => applyExternal((d) => writeEntries(d, won)));
  lastSynced = sharedDoc();
}

/* ------------------------------------------------------------------ */
/* Outgoing edits                                                      */
/* ------------------------------------------------------------------ */

let flushTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveDue = 0;

function flushLocal() {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  if (!lastSynced || awaitingRoom) return;
  const doc = sharedDoc();
  if (doc === lastSynced) return;
  const keys = changedKeys(lastSynced, doc);
  lastSynced = doc;
  if (!keys.length) return;
  send('b', sync.local(doc, keys));
  scheduleSave();
}

/** The room's stored copy is refreshed by whoever edits, at most every few seconds. */
function scheduleSave() {
  const now = Date.now();
  if (!saveTimer) saveDue = now + 8000;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), Math.max(0, Math.min(1500, saveDue - now)));
}

async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  send('save', sync.snapshot(sharedDoc()));
  await outbox;
}

let lastViewOnlyToast = 0;

/** Undoes a change a viewer made by some route the store's own guards don't cover (opening a file, say). */
function revertViewerEdit() {
  if (!lastSynced) return;
  const doc = lastSynced;
  quietly(() => setApp({ doc, past: [], future: [], filePath: null, dirty: false }));
  if (Date.now() - lastViewOnlyToast > 4000) {
    lastViewOnlyToast = Date.now();
    toast('This live session is view-only. Leave it to work on your own circuit.', 'info');
  }
}

useStore.subscribe((s, prev) => {
  if (!live() || applying) return;
  const changed = sharedDoc(s) !== sharedDoc(prev);
  if (changed && s.viewOnly && !awaitingRoom) revertViewerEdit();
  else if (changed && !flushTimer) flushTimer = setTimeout(flushLocal, 50);
  if (s.view !== prev.view && !followApplying && C().following) setC({ following: null });
  if (s.cursor !== prev.cursor || s.selection !== prev.selection || s.view !== prev.view || s.canvasSize !== prev.canvasSize || s.tool !== prev.tool || s.page !== prev.page) schedulePresence();
});

useExplain.subscribe((s, prev) => {
  if (live() && s.laserDown !== prev.laserDown) schedulePresence();
});

window.addEventListener('beforeunload', () => {
  if (!live()) return;
  flushLocal();
  if (saveTimer) void saveNow();
});

/* ------------------------------------------------------------------ */
/* Presence                                                            */
/* ------------------------------------------------------------------ */

let presenceTimer: ReturnType<typeof setTimeout> | undefined;
let lastPresence = 0;
const PRESENCE_MS = 66;

function schedulePresence() {
  if (presenceTimer) return;
  presenceTimer = setTimeout(sendPresence, Math.max(0, PRESENCE_MS - (Date.now() - lastPresence)));
}

function sendPresence() {
  clearTimeout(presenceTimer);
  presenceTimer = undefined;
  if (C().status !== 'live') return;
  lastPresence = Date.now();
  const { cursor, selection, view, canvasSize } = S();
  const { name, color } = C().me;
  send('p', {
    name,
    color,
    cursor,
    laser: S().tool === 'laser' ? (X().laserDown ? 2 : 1) : 0,
    selection: selection.slice(0, 500),
    page: resolvePage(S().doc, S().page),
    view: { cx: (canvasSize.w / 2 - view.x) / view.zoom, cy: (canvasSize.h / 2 - view.y) / view.zoom, zoom: view.zoom },
  });
}

function followView(v: PeerView) {
  if (!Number.isFinite(v.cx) || !Number.isFinite(v.cy) || !(v.zoom > 0)) return;
  const { w, h } = S().canvasSize;
  followApplying = true;
  try {
    setApp({ view: { x: w / 2 - v.cx * v.zoom, y: h / 2 - v.cy * v.zoom, zoom: v.zoom } });
  } finally {
    followApplying = false;
  }
}
