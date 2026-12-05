import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  Eye,
  GripVertical,
  Lock,
  Plug,
  Power,
  Radio,
  RefreshCw,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { docPages, resolvePage } from '../model/pages';
import { goToItems, select, setPage, sharedDoc, toast, useStore } from '../store/store';
import { revealItems } from '../store/actions';
import { answerQuestion } from './api';
import { pauseAgentLink, reconnectAgentLink, releaseAgent, setAgentLink, stopAgentBridge, takeOverAgentLink } from './link';
import { clearAgentLog, DEFAULT_AGENT_URL, setAgent, useAgent, type AgentLogEntry, type GuardMode } from './state';
import { jumpToAgent, runCall } from './run';
import { agentSetupPrompt, bridgeFileUrl, setupSteps } from './setup';
import './agent.css';

const GUARDS: { value: GuardMode; label: string; title: string }[] = [
  { value: 'off', label: 'Off', title: 'You can edit anything while the agent works' },
  { value: 'items', label: 'Its work', title: 'While the agent works, you can’t change what it made or changed' },
  { value: 'all', label: 'Everything', title: 'While the agent works, the circuit is read-only for you' },
];

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Shows items of a log entry to the user. */
function showEntry(e: AgentLogEntry) {
  if (!e.ids?.length) return;
  const on = goToItems(e.ids);
  if (!on.length) return;
  select(on);
  revealItems(on);
}

/**
 * The AI agent panel: draggable floating HUD showing link/bridge status,
 * quick reconnect/stop controls, live goal & active call, reply box for
 * questions, filterable activity log, and guard/follow/undo controls.
 */
export function AgentPanel() {
  const a = useAgent();
  const userPage = useStore((s) => s.page);
  const doc = useStore((s) => s.doc);
  const panelRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const [reply, setReply] = useState('');
  const [url, setUrl] = useState(a.url);
  const [editsOnly, setEditsOnly] = useState(false);
  const [showBridge, setShowBridge] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ id: number; startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    setUrl(a.url);
  }, [a.url]);

  const visibleLog = editsOnly ? a.log.filter((e) => e.kind !== 'call' || !!e.ids?.length) : a.log;

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleLog.length, a.collapsed]);

  // Keep a custom dragged position clamped inside the stage on window resize
  useEffect(() => {
    if (!a.panelPos) return;
    const clamp = () => {
      const panel = panelRef.current;
      const stage = panel?.parentElement;
      if (!panel || !stage || !a.panelPos) return;
      const maxX = Math.max(8, stage.clientWidth - panel.offsetWidth - 8);
      const maxY = Math.max(8, stage.clientHeight - panel.offsetHeight - 8);
      const x = Math.min(maxX, Math.max(8, a.panelPos.x));
      const y = Math.min(maxY, Math.max(8, a.panelPos.y));
      if (x !== a.panelPos.x || y !== a.panelPos.y) setAgent({ panelPos: { x, y } });
    };
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [a.panelPos]);

  if (!a.enabled && a.status === 'idle') return null;

  const working = a.status === 'working';
  const state = a.paused
    ? 'paused'
    : !a.connected
      ? a.standby
        ? 'standby'
        : a.enabled
          ? 'waiting'
          : 'off'
      : working
        ? 'working'
        : a.status === 'done'
          ? 'done'
          : 'idle';
  const stateLabel = {
    off: 'Link off',
    paused: 'Stopped',
    standby: 'In standby',
    waiting: 'Waiting for bridge',
    idle: a.clients ? 'Agent connected' : 'Bridge ready',
    working: a.activeCall ? a.activeCall.label : 'Working',
    done: 'Done',
  }[state];
  const steps = setupSteps();
  const shared = sharedDoc();
  const agentPage = a.page && resolvePage(shared, a.page);
  const cursorPage = a.cursor?.page ?? agentPage;
  const elsewhere = working && cursorPage && cursorPage !== resolvePage(doc, userPage) ? docPages(shared).find((p) => p.id === cursorPage) : null;
  const followPaused = working && a.follow && a.followPausedUntil > Date.now();
  const send = (text: string | null) => {
    answerQuestion(text);
    setReply('');
  };
  const undoStep = () => void runCall('history.undo');

  const onHeadDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return;
    const panel = panelRef.current;
    const stage = panel?.parentElement;
    if (!panel || !stage) return;
    const pr = panel.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    dragRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pr.left - sr.left,
      origY: pr.top - sr.top,
    };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onHeadMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const panel = panelRef.current;
    const stage = panel?.parentElement;
    if (!panel || !stage) return;
    const maxX = Math.max(8, stage.clientWidth - panel.offsetWidth - 8);
    const maxY = Math.max(8, stage.clientHeight - panel.offsetHeight - 8);
    const x = Math.round(Math.min(maxX, Math.max(8, d.origX + (e.clientX - d.startX))));
    const y = Math.round(Math.min(maxY, Math.max(8, d.origY + (e.clientY - d.startY))));
    setAgent({ panelPos: { x, y } });
  };

  const onHeadUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.id === e.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const posStyle: React.CSSProperties = a.panelPos
    ? { left: a.panelPos.x, top: a.panelPos.y, right: 'auto', '--agent': a.color } as React.CSSProperties
    : ({ '--agent': a.color } as React.CSSProperties);

  return (
    <div
      ref={panelRef}
      className={`agent-panel${a.collapsed ? ' collapsed' : ''}${a.activeCall ? ' is-busy' : ''}${dragging ? ' is-dragging' : ''}`}
      style={posStyle}
      data-state={state}
    >
      <div
        className="agent-head"
        title="Drag to move panel · double-click to reset position"
        onPointerDown={onHeadDown}
        onPointerMove={onHeadMove}
        onPointerUp={onHeadUp}
        onPointerCancel={onHeadUp}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          setAgent({ panelPos: null });
        }}
      >
        <GripVertical size={12} className="agent-grip" />
        <span className="agent-dot" />
        <Bot size={15} />
        <span className="agent-name" title={a.goal || undefined}>
          {a.connected && a.status !== 'idle' ? a.name : 'AI agent'}
        </span>
        <span className="agent-state" title={stateLabel}>
          {stateLabel}
        </span>
        <button
          className="agent-icon"
          title="Reconnect to the agent bridge now"
          aria-label="Reconnect to agent bridge"
          onClick={() => {
            reconnectAgentLink();
            toast('Reconnecting to agent bridge…', 'info');
          }}
        >
          <RefreshCw size={13} />
        </button>
        <button
          className={a.paused ? 'agent-icon on' : 'agent-icon'}
          title={a.paused ? 'Start agent link' : 'Stop agent link (keep panel open)'}
          aria-label={a.paused ? 'Start agent link' : 'Stop agent link'}
          onClick={() => (a.paused ? reconnectAgentLink() : pauseAgentLink())}
        >
          <Power size={13} />
        </button>
        {a.connected && (
          <button
            className={showBridge ? 'agent-icon on' : 'agent-icon'}
            title="Bridge settings (URL, stop bridge process, setup prompt)"
            aria-label="Bridge settings"
            onClick={() => setShowBridge((v) => !v)}
          >
            <Plug size={13} />
          </button>
        )}
        <button className="agent-icon" title={a.collapsed ? 'Expand' : 'Collapse'} aria-label={a.collapsed ? 'Expand agent panel' : 'Collapse agent panel'} onClick={() => setAgent({ collapsed: !a.collapsed })}>
          {a.collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
        <button
          className="agent-icon"
          title="Close panel and turn the agent link off"
          aria-label="Close agent panel"
          onClick={() => {
            releaseAgent();
            setAgentLink(false);
            setAgent({ status: 'idle' });
          }}
        >
          <X size={14} />
        </button>
      </div>
      {working && (
        <div className={`agent-bar${a.progress?.fraction === undefined ? ' indeterminate' : ''}`}>
          <span style={a.progress?.fraction !== undefined ? { width: `${Math.round(a.progress.fraction * 100)}%` } : undefined} />
        </div>
      )}
      {a.collapsed && working && (a.progress?.text || a.goal) && (
        <div className="agent-collapsed-status">{a.activeCall?.label ?? a.progress?.text ?? a.goal}</div>
      )}
      {!a.collapsed && (
        <div className="agent-body">
          {a.connected && showBridge && (
            <div className="agent-bridge-box">
              <label className="agent-url">
                Bridge
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && url !== a.url) setAgentLink(true, url || DEFAULT_AGENT_URL);
                  }}
                  onBlur={() => url !== a.url && setAgentLink(true, url || DEFAULT_AGENT_URL)}
                  spellCheck={false}
                />
              </label>
              <div className="agent-bridge-actions">
                <button
                  className="agent-btn"
                  title="Drop and re-establish the WebSocket link"
                  onClick={() => {
                    reconnectAgentLink();
                    toast('Reconnected to bridge', 'info');
                  }}
                >
                  <RefreshCw size={12} /> Reconnect
                </button>
                <button
                  className="agent-btn"
                  title="Copy setup & connection prompt for your AI agent"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(agentSetupPrompt())
                      .then(() => toast('Copied setup prompt', 'success'))
                      .catch(() => toast('Couldn’t copy to clipboard', 'error'))
                  }
                >
                  <Copy size={12} /> Copy prompt
                </button>
                <button
                  className="agent-btn danger"
                  title="Shut down the local nodal-agent.mjs bridge process cleanly"
                  onClick={() => {
                    stopAgentBridge();
                    setShowBridge(false);
                    toast('Agent bridge stopped', 'info');
                  }}
                >
                  <Square size={11} /> Stop bridge
                </button>
              </div>
            </div>
          )}
          {a.paused && (
            <div className="agent-standby">
              <p>Agent link is stopped. Reconnect whenever you want an AI agent to work here again.</p>
              <div className="agent-bridge-actions">
                <button className="agent-btn primary" onClick={reconnectAgentLink}>
                  <Power size={13} /> Connect
                </button>
              </div>
            </div>
          )}
          {!a.paused && !a.connected && a.standby && (
            <div className="agent-standby">
              <p>Another Nodal window currently owns the agent link.</p>
              <button className="agent-btn primary" onClick={takeOverAgentLink}>
                <Radio size={13} /> Take over link here
              </button>
            </div>
          )}
          {!a.paused && !a.connected && !a.standby && (
            <div className="agent-setup">
              <p>Agents reach Nodal through a small bridge program on this computer (Node.js 18+).</p>
              <ol className="agent-steps">
                <li>
                  <a href={bridgeFileUrl()} download="nodal-agent.mjs">
                    Download the bridge
                  </a>{' '}
                  or: <code>{steps.download}</code>
                </li>
                <li>
                  Run it and leave it running: <code>{steps.runForeground}</code>
                </li>
                <li>
                  Your agent calls it from the command line, over HTTP, or as an MCP server: <code>{steps.mcp}</code>
                </li>
              </ol>
              <button
                className="agent-btn primary agent-copy"
                title="Instructions an AI agent (ChatGPT, Codex, Claude…) can follow to download the bridge, start it and connect"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(agentSetupPrompt())
                    .then(() => toast('Copied — paste it to your AI agent', 'success'))
                    .catch(() => toast('Couldn’t copy to the clipboard', 'error'))
                }
              >
                <Copy size={13} /> Copy setup for your AI agent
              </button>
              <label className="agent-url">
                Bridge
                <input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => url !== a.url && setAgentLink(true, url || DEFAULT_AGENT_URL)} spellCheck={false} />
              </label>
              {a.linkError && <p className="agent-error">{a.linkError} — retrying…</p>}
            </div>
          )}
          {(a.goal || a.progress?.text || a.activeCall) && (
            <div className="agent-goal">
              {a.goal && <div className="agent-goal-title">{a.goal}</div>}
              {(a.activeCall?.label || (a.progress?.text && working)) && (
                <div className="agent-now">
                  <span className="agent-now-dot" />
                  <span>{a.activeCall?.label ?? a.progress?.text}</span>
                </div>
              )}
            </div>
          )}
          {elsewhere && (
            <button className="agent-elsewhere" onClick={() => setPage(elsewhere.id)}>
              <Eye size={13} /> Working on page “{elsewhere.name}” — show it
            </button>
          )}
          {followPaused && !elsewhere && (
            <button className="agent-elsewhere" onClick={jumpToAgent}>
              <Crosshair size={13} /> Follow paused while you pan — jump to {a.name}
            </button>
          )}
          {a.question && (
            <div className="agent-question">
              <div className="agent-q-text">{a.question.text}</div>
              {!!a.question.choices.length && (
                <div className="agent-choices">
                  {a.question.choices.map((c) => (
                    <button key={c} onClick={() => send(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
              <form
                className="agent-reply"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (reply.trim()) send(reply.trim());
                }}
              >
                <input autoFocus value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply to the agent…" onKeyDown={(e) => e.stopPropagation()} />
                <button type="submit" disabled={!reply.trim()}>
                  Send
                </button>
                <button type="button" className="agent-skip" onClick={() => send(null)}>
                  Skip
                </button>
              </form>
            </div>
          )}
          {a.log.length > 0 && (
            <div className="agent-log-head">
              <span>Activity</span>
              <div className="agent-log-tools">
                <div className="agent-seg compact">
                  <button className={!editsOnly ? 'on' : ''} onClick={() => setEditsOnly(false)}>
                    All
                  </button>
                  <button className={editsOnly ? 'on' : ''} onClick={() => setEditsOnly(true)}>
                    Edits
                  </button>
                </div>
                <button className="agent-icon" title="Clear activity log" aria-label="Clear activity log" onClick={clearAgentLog}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          )}
          <div className="agent-log" ref={logRef}>
            {!visibleLog.length && <div className="agent-empty">{editsOnly ? 'No edits yet.' : 'Nothing yet. What the agent does shows up here as it happens.'}</div>}
            {visibleLog.map((e) => (
              <div
                key={e.id}
                className={`agent-entry k-${e.kind}${e.tone ? ` t-${e.tone}` : ''}${e.ids?.length ? ' has-ids' : ''}`}
                onClick={() => showEntry(e)}
                title={e.ids?.length ? `Show ${e.ids.length} item${e.ids.length === 1 ? '' : 's'}` : time(e.t)}
              >
                <span className="agent-time">{time(e.t)}</span>
                <span className="agent-text">{e.text}</span>
                {e.ids?.length ? <span className="agent-count">{e.ids.length}</span> : null}
              </div>
            ))}
          </div>
          <div className="agent-controls">
            <div className="agent-guard" title="Keeps your own edits off the agent’s drawing until it is done">
              <Lock size={12} />
              <span>Protect</span>
              <div className="agent-seg">
                {GUARDS.map((g) => (
                  <button key={g.value} className={a.guard === g.value ? 'on' : ''} title={g.title} onClick={() => setAgent({ guard: g.value })}>
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="agent-row">
              <label className="agent-check" title="Your view follows the agent’s edits (pauses while you move the view yourself)">
                <input type="checkbox" checked={a.follow} onChange={(e) => setAgent({ follow: e.target.checked })} /> Follow
              </label>
              <button className="agent-btn" disabled={!a.steps} title="Undo the agent’s last step" onClick={undoStep}>
                <Undo2 size={13} /> Undo step
              </button>
              {working && (
                <button className="agent-btn primary" title="Stop the agent’s session now and lift the guard" onClick={releaseAgent}>
                  Mark done
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
