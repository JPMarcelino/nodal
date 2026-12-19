import { Copy, CopyPlus, LogIn, LogOut, Radio } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { accepted, subscriptionUrl, useSharingKey, COLLAB_ENABLED, PEER_COLORS, isHost, joinSession, leaveSession, parseLink, setMyColor, setMyName, startSession, useCollab } from '../collab/session';
import { toast, useStore } from '../store/store';
import { ask } from './Ask';

/** The host leaving ends the session for everyone, so they confirm first. */
async function leave() {
  if (isHost()) {
    const others = Object.keys(useCollab.getState().peers).length;
    const end = await ask(
      'End the live session?',
      `Leaving ends the session for everyone${others ? ` (${others} ${others === 1 ? 'person is' : 'people are'} watching)` : ''}. The link stops working and the shared copy is deleted. Your circuit stays open here.`,
      [
        { label: 'Cancel', value: false },
        { label: 'End session', value: true, kind: 'danger' },
      ],
      false,
    );
    if (!end) return;
  }
  await leaveSession();
}

async function copyLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toast('Session link copied', 'success');
  } catch {
    toast('Could not copy: select the link and copy it by hand', 'error');
  }
}

/** Top of the Share dialog: start, join or manage a live session. */
export function LiveSession() {
  const limit = useCollab(s => s.limit);
  const [key, setKey] = useState('');
  useEffect(() => {
    if (!limit) return;
    const id = setTimeout(() => useCollab.setState({ limit: undefined }), Math.max(0, limit.retryAt - Date.now()));
    return () => clearTimeout(id);
  }, [limit]);
  const status = useCollab((s) => s.status);
  const link = useCollab((s) => s.link);
  const me = useCollab((s) => s.me);
  const peers = useCollab((s) => s.peers);
  const viewOnly = useStore((s) => s.viewOnly);
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(me.name);
  const count = Object.keys(peers).length;
  // the name shown follows the session's (set elsewhere, or normalised when saved); Esc cancels an edit
  useEffect(() => setName(me.name), [me.name]);
  const nameCancelled = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // inside the dialog, its own Esc handler blurs the field before the field's key handler runs: note the cancel first
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && e.target === nameRef.current) nameCancelled.current = true;
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const doJoin = () => {
    if (!parseLink(paste)) return;
    void joinSession(paste);
    setPaste('');
  };

  const start = async (unlock = false) => {
    setBusy(true);
    try {
      const l = await (unlock ? useSharingKey(key.trim()) : startSession());
      setKey('');
      if (await accepted(l)) await copyLink(l);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t start a live session.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!COLLAB_ENABLED)
    return (
      <section className="live-session">
        <div className="live-head">
          <Radio size={18} />
          <div>
            <b>Live collaboration</b>
            <div className="muted small">Live sessions are turned off in this build. Nothing is sent to a collaboration server.</div>
          </div>
        </div>
      </section>
    );

  return (
    <section className="live-session">
      <div className="live-head">
        <Radio size={18} />
        <div>
          <b>Live collaboration</b>
          <div className="muted small">
            {status === 'off'
              ? 'Share a view-only link: others watch this circuit live as you edit it, with everyone’s cursor shown. They can’t change it, and it closes for them when they leave. The circuit is end-to-end encrypted: the key is in the link, so only people you send it to can open it.'
              : viewOnly
                ? 'You are viewing someone else’s circuit. You can’t change it. Leaving brings back your own circuit, or choose “Leave and keep a copy” to keep the shared one as your own new circuit.'
                : count
                  ? `${count} other ${count === 1 ? 'person' : 'people'} here. Click an avatar in the top bar to follow their view.`
                  : 'Nobody else is here yet. Send them the link.'}
          </div>
        </div>
      </div>

      {status === 'off' ? (
        <div className="live-actions">
          <button className="primary-btn" disabled={busy} onClick={() => start()}>
            <Radio size={14} /> Start live session
          </button>
          {limit && limit.retryAt > Date.now() && <div className="live-limit">
            <p role="status">Five live sessions have started on this network in the last 24 hours.
              You can start another for free {new Date(limit.retryAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.
              You can still join a session or send a saved drawing.</p>
            {limit.billing && subscriptionUrl && <>
              <a href={subscriptionUrl} target="_blank" rel="noopener noreferrer">Need more? Host without a daily limit for €2.99/month</a>
              <details><summary>Already subscribed?</summary>
                <div className="row-gap">
                  <input type="password" autoComplete="off" className="input" placeholder="Sharing key" aria-label="Sharing key" value={key} onChange={e => setKey(e.target.value)} />
                  <button className="secondary-btn" disabled={!key.trim() || busy} onClick={() => start(true)}>Use key</button>
                </div>
                <span className="muted small">The key stays in memory until you reload or close Nodal.</span>
              </details>
            </>}
          </div>}
          <div className="row-gap live-join">
            <input
              className="input mono"
              placeholder="…or paste a session link to join"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && doJoin()}
            />
            <button className="secondary-btn" disabled={busy || !parseLink(paste)} onClick={doJoin}>
              <LogIn size={14} /> Join
            </button>
          </div>
        </div>
      ) : status === 'connecting' ? (
        <div className="row-gap"><span role="status">Connecting…</span><button className="secondary-btn" onClick={() => leaveSession()}>Cancel</button></div>
      ) : (
        <div className="live-actions">
          <div className="row-gap">
            <input className="input mono" readOnly value={link ?? ''} onFocus={(e) => e.currentTarget.select()} />
            <button className="primary-btn" onClick={() => link && copyLink(link)}>
              <Copy size={14} /> Copy link
            </button>
          </div>
          <div className="row-gap live-me">
            <span className="muted small">Your name</span>
            <input
              ref={nameRef}
              className="input"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onFocus={() => (nameCancelled.current = false)}
              onBlur={() => {
                if (nameCancelled.current) {
                  nameCancelled.current = false;
                  return setName(me.name);
                }
                if (name !== me.name) setMyName(name);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                else if (e.key === 'Escape') {
                  e.stopPropagation();
                  nameCancelled.current = true;
                  setName(me.name);
                  e.currentTarget.blur();
                }
              }}
            />
            <div className="swatches">
              {PEER_COLORS.map((c) => (
                <button key={c} className={c === me.color ? 'swatch active' : 'swatch'} style={{ background: c }} title="Your cursor colour" onClick={() => setMyColor(c)} />
              ))}
            </div>
            <button className="secondary-btn danger" onClick={() => void leave()}>
              <LogOut size={14} /> {viewOnly ? 'Leave' : 'End session'}
            </button>
            {viewOnly && (
              <button className="secondary-btn" onClick={() => void leaveSession({ keepCopy: true })}>
                <CopyPlus size={14} /> Leave and keep a copy
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
