import { useEffect, useMemo, useState } from 'react';
import { docBounds, itemBounds } from '../model/doc';
import { measureText } from '../model/geometry';
import { viewPage } from '../model/pages';
import type { CircuitDoc, WireItem } from '../model/types';
import { wirePolyline } from '../model/wires';
import { guardActive, useAgent } from './state';

const FLASH_MS = 1800;
const BUBBLE_MS = 7000;
const TRAIL_MS = 950;
const ACTION_MS = 3400;
const SCAN_MS = 1500;
/** The cursor stays this long after the agent is done, fading out. */
const DONE_MS = 5000;

/** Re-renders once `ms` have passed since `t` (to let a flash, trail, scan or bubble go). */
function useExpiry(t: number | undefined, ms: number): boolean {
  const [, tick] = useState(0);
  const live = t !== undefined && Date.now() - t < ms;
  useEffect(() => {
    if (!live || t === undefined) return;
    const id = setTimeout(() => tick((n) => n + 1), ms - (Date.now() - t) + 25);
    return () => clearTimeout(id);
  }, [live, t, ms]);
  return live;
}

function clip(text: string, n: number) {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

/**
 * The AI agent on the canvas (world coordinates, inside the view transform):
 * - A subtle dashed zone around the items it is protecting (when guard is on)
 * - A viewfinder scan pulse when it inspects the drawing with doc.screenshot
 * - Typed highlights for what it just touched (pop-in for added parts, glowing
 *   path trace along newly routed wires, soft halo for inspected items)
 * - A smooth fading motion trail and precision cursor with name, live action
 *   chip, and measured speech bubble.
 */
export function AgentPresence({ doc, z }: { doc: CircuitDoc; z: number }) {
  const a = useAgent();
  const page = viewPage(doc);
  const flashLive = useExpiry(a.flash?.t, FLASH_MS);
  const bubbleLive = useExpiry(a.bubble?.t, BUBBLE_MS);
  const trailLive = useExpiry(a.prevCursor?.t, TRAIL_MS);
  const actionLive = useExpiry(a.action?.t, ACTION_MS);
  const scanLive = useExpiry(a.scan?.t, SCAN_MS);
  const doneLive = useExpiry(a.status === 'done' ? a.statusAt : undefined, DONE_MS);
  const guarded = guardActive(a) && a.guard === 'items';
  const owned = useMemo(() => (guarded ? docBounds(doc, [...a.owned].filter((id) => doc.items[id])) : null), [guarded, doc, a.owned]);
  const addedSet = useMemo(() => new Set(a.flash?.added ?? []), [a.flash]);
  const wireSet = useMemo(() => new Set(a.flash?.wires ?? []), [a.flash]);
  if (!a.connected && a.status === 'idle') return null;

  const k = 1 / z;
  const flashIds = flashLive && a.flash?.page === page ? a.flash.ids.slice(0, 400) : [];
  const flashKind = a.flash?.kind ?? 'edit';
  const done = a.status === 'done';
  const cursor = a.cursor?.page === page && a.status !== 'idle' && (!done || doneLive) ? a.cursor : null;
  const lockedAll = guardActive(a) && a.guard === 'all';
  const lockText = 'circuit locked while it works';
  const lockW = Math.ceil(measureText(lockText, 10.5).w) + 26;
  const trail = cursor && trailLive && a.prevCursor?.page === page ? a.prevCursor : null;
  const scan = scanLive && a.scan?.page === page ? a.scan.rect : null;
  const working = a.status === 'working';
  const label = a.name;

  // Live action chip beside the cursor: active in-flight call wins over recent action
  const actionText = a.activeCall?.label
    ? clip(a.activeCall.label, 44)
    : actionLive && a.action
      ? clip(a.action.text, 44)
      : null;
  const bubble = bubbleLive && a.bubble ? clip(a.bubble.text, 96) : null;

  const labelW = Math.ceil(measureText(label, 11.5).w) + 18;
  const actionW = actionText ? Math.ceil(measureText(actionText, 11).w) + 18 : 0;
  const bubbleW = bubble ? Math.min(540, Math.ceil(measureText(bubble, 11.5).w) + 22) : 0;
  const ownedLabel = `${label} · working here`;
  const ownedTagW = Math.ceil(measureText(ownedLabel, 11).w) + 16;

  // Viewfinder corner bracket length in world coords
  const corner = scan ? Math.min(22 * k, Math.min(scan.w, scan.h) * 0.22) : 0;

  return (
    <g className={`agent-presence${working ? ' is-working' : ''}`} pointerEvents="none" style={{ '--agent': a.color } as React.CSSProperties}>
      {owned && (
        <g className="agent-owned">
          <rect
            className="agent-owned-box"
            x={owned.x - 16}
            y={owned.y - 16}
            width={owned.w + 32}
            height={owned.h + 32}
            rx={10 * k}
            strokeWidth={1.4 * k}
            strokeDasharray={`${6 * k} ${5 * k}`}
          />
          <g transform={`translate(${owned.x - 16} ${owned.y - 16}) scale(${k})`}>
            <rect className="agent-owned-tag" x={0} y={-23} width={ownedTagW} height={19} rx={6} />
            <text x={8} y={-10} fontSize={11}>
              {ownedLabel}
            </text>
          </g>
        </g>
      )}

      {scan && (
        <g className="agent-scan" key={a.scan!.t}>
          <rect className="agent-scan-fill" x={scan.x} y={scan.y} width={scan.w} height={scan.h} rx={4 * k} />
          <path
            className="agent-scan-corners"
            strokeWidth={2 * k}
            d={[
              `M ${scan.x} ${scan.y + corner} L ${scan.x} ${scan.y} L ${scan.x + corner} ${scan.y}`,
              `M ${scan.x + scan.w - corner} ${scan.y} L ${scan.x + scan.w} ${scan.y} L ${scan.x + scan.w} ${scan.y + corner}`,
              `M ${scan.x + scan.w} ${scan.y + scan.h - corner} L ${scan.x + scan.w} ${scan.y + scan.h} L ${scan.x + scan.w - corner} ${scan.y + scan.h}`,
              `M ${scan.x + corner} ${scan.y + scan.h} L ${scan.x} ${scan.y + scan.h} L ${scan.x} ${scan.y + scan.h - corner}`,
            ].join(' ')}
          />
        </g>
      )}

      {flashIds.length > 0 && (
        <g className={`agent-flash k-${flashKind}`} key={a.flash!.t}>
          {flashIds.map((id) => {
            const it = doc.items[id];
            if (!it) return null;
            if (it.type === 'wire' && (wireSet.has(id) || flashKind === 'edit')) {
              const pts = wirePolyline(doc, it as WireItem);
              if (pts.length >= 2) {
                const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
                return (
                  <g key={id} className="agent-flash-wire">
                    <path className="agent-wire-glow" d={d} strokeWidth={7 * k} />
                    <path className="agent-wire-core" d={d} strokeWidth={2.4 * k} strokeDasharray={`${8 * k} ${6 * k}`} style={{ '--dash-len': `${14 * k}px` } as React.CSSProperties} />
                  </g>
                );
              }
            }
            const b = itemBounds(doc, it);
            if (!b) return null;
            const cls = flashKind === 'inspect' ? 'agent-flash-inspect' : addedSet.has(id) ? 'agent-flash-added' : 'agent-flash-mod';
            return <rect key={id} className={cls} x={b.x - 6} y={b.y - 6} width={b.w + 12} height={b.h + 12} rx={6 * k} strokeWidth={2 * k} />;
          })}
        </g>
      )}

      {trail && cursor && (
        <line
          key={trail.t}
          className="agent-trail"
          x1={trail.x}
          y1={trail.y}
          x2={cursor.x}
          y2={cursor.y}
          strokeWidth={1.8 * k}
          strokeDasharray={`${5 * k} ${4 * k}`}
        />
      )}

      {cursor && (
        <g className={`agent-cursor${done ? ' is-done' : ''}`} key={done ? `done-${a.statusAt}` : 'live'} style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
          <g transform={`scale(${k})`}>
            {working && <circle className="agent-cursor-halo" cx={0} cy={0} r={13} />}
            <path className="agent-cursor-pointer" d="M 0 0 L 0 15.5 L 4.2 12 L 7.4 17.5 L 9.8 16.2 L 6.6 10.8 L 11.8 10.6 Z" />
            <g transform="translate(15 10)">
              <rect className="agent-cursor-tag" width={labelW} height={20} rx={10} />
              <text x={9} y={13.8} fontSize={11.5} fontWeight={600}>
                {label}
              </text>
              {actionText && (
                <g transform={`translate(${labelW + 5} 0)`} className={`agent-action-chip${a.activeCall ? ' live' : ''}`}>
                  <rect width={actionW} height={20} rx={10} />
                  <text x={9} y={13.6} fontSize={11}>
                    {actionText}
                  </text>
                </g>
              )}
            </g>
            {lockedAll && (
              <g transform={`translate(15 ${bubble ? 64 : 35})`} className="agent-lock-chip">
                <rect width={lockW} height={18} rx={9} />
                <path d="M 8.5 8 v -2 a 2.5 2.5 0 0 1 5 0 v 2 M 7.5 8 h 7 v 5.5 h -7 Z" strokeWidth={1.2} />
                <text x={20} y={12.6} fontSize={10.5}>
                  {lockText}
                </text>
              </g>
            )}
            {bubble && (
              <g transform="translate(15 35)" className={`agent-bubble t-${a.bubble!.tone ?? 'info'}`}>
                <rect width={bubbleW} height={25} rx={8} />
                <text x={11} y={16.5} fontSize={11.5}>
                  {bubble}
                </text>
              </g>
            )}
          </g>
        </g>
      )}
    </g>
  );
}
