import { memo, useMemo } from 'react';
import { inferSide } from '../model/symbols/dsl';
import { pagePins, pageToSymbol, pinId } from '../model/symbolPage';
import type { CircuitDoc, Side } from '../model/types';
import { useStore } from '../store/store';

const OUT: Record<Side, [number, number]> = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };

/**
 * The symbol editor page's guides, drawn CAD-style (after Cadence's symbol
 * editor): an origin crosshair at (0, 0), the outline the saved symbol will
 * have (drawing and pins, on the 10 px grid) with corner brackets and its size,
 * ghost reference / value labels where a placed part shows them, and at each
 * pin a short stub with an arrowhead pointing the way wires leave it. Pins
 * sharing a name are ringed in red.
 */
export const SymbolOutline = memo(function SymbolOutline({ doc, z }: { doc: CircuitDoc; z: number }) {
  const prefix = useStore((s) => s.symbolSession?.meta.prefix ?? '');
  const value = useStore((s) => s.symbolSession?.meta.value ?? '');
  const info = useMemo(() => {
    let box: { x: number; y: number; w: number; h: number } | null = null;
    try {
      const s = pageToSymbol(doc);
      if (s) box = { x: s.origin.x, y: s.origin.y, w: s.w, h: s.h };
    } catch {
      /* duplicate pin names: drawn below */
    }
    const pins = pagePins(doc).filter(p => !p.hidden);
    const count = new Map<string, number>();
    for (const p of pins) count.set(pinId(p.ref), (count.get(pinId(p.ref)) ?? 0) + 1);
    return { box, pins, dup: (ref: string) => (count.get(pinId(ref)) ?? 0) > 1 };
  }, [doc]);
  const { box, pins, dup } = info;
  const k = 1 / z;
  const cross = 26 * k;
  const dims = box ? `${box.w} × ${box.h} px` : '';
  const pillW = dims.length * 5.6 * k + 12 * k;
  const bracket = box ? Math.min(10 * k, box.w / 3, box.h / 3) : 0;
  return (
    <g className="symbol-outline" pointerEvents="none">
      <g className="symbol-origin">
        <line x1={-cross} y1={0} x2={cross} y2={0} strokeWidth={k} />
        <line x1={0} y1={-cross} x2={0} y2={cross} strokeWidth={k} />
        <circle cx={0} cy={0} r={2.2 * k} strokeWidth={k} />
        <text x={-4 * k} y={12 * k} fontSize={9 * k} textAnchor="end">
          0,0
        </text>
      </g>
      {box && (
        <>
          <rect x={box.x} y={box.y} width={box.w} height={box.h} className="symbol-outline-box" strokeWidth={k} strokeDasharray={`${4 * k} ${3 * k}`} />
          <path
            className="symbol-outline-corners"
            strokeWidth={1.8 * k}
            d={[
              `M${box.x} ${box.y + bracket}V${box.y}H${box.x + bracket}`,
              `M${box.x + box.w - bracket} ${box.y}H${box.x + box.w}V${box.y + bracket}`,
              `M${box.x + box.w} ${box.y + box.h - bracket}V${box.y + box.h}H${box.x + box.w - bracket}`,
              `M${box.x + bracket} ${box.y + box.h}H${box.x}V${box.y + box.h - bracket}`,
            ].join('')}
          />
          <g className="symbol-outline-pill">
            <rect x={box.x + box.w - pillW} y={box.y + box.h + 5 * k} width={pillW} height={14 * k} rx={7 * k} strokeWidth={k} />
            <text x={box.x + box.w - pillW / 2} y={box.y + box.h + 15 * k} fontSize={9.5 * k} textAnchor="middle">
              {dims}
            </text>
          </g>
          <text className="symbol-ghost-label" x={box.x} y={box.y - 7 * k} fontSize={11 * k}>
            {(prefix || 'U') + '?'}
          </text>
          <text className="symbol-ghost-label" x={box.x} y={box.y + box.h + 14 * k} fontSize={11 * k}>
            {value || 'Value'}
          </text>
        </>
      )}
      {pins.map((p) => {
        const side = box ? inferSide(p.x - box.x, p.y - box.y, box.w, box.h) : 'left';
        const [dx, dy] = OUT[side];
        const len = Math.max(8, 14 * k);
        const ex = p.x + dx * len;
        const ey = p.y + dy * len;
        const a = 4 * k;
        const b = 2.6 * k;
        // arrowhead pointing outwards (the direction wires leave the pin)
        const head = `${ex + dx * a},${ey + dy * a} ${ex - dy * b},${ey + dx * b} ${ex + dy * b},${ey - dx * b}`;
        const d = dup(p.ref);
        return (
          <g key={p.id} className={d ? 'symbol-pin-guide dup' : 'symbol-pin-guide'}>
            <line x1={p.x} y1={p.y} x2={ex} y2={ey} strokeWidth={1.4 * k} />
            <polygon points={head} />
            {(z >= 0.75 || d) && (
              <text x={ex + dx * 9 * k} y={ey + dy * 14 * k + 4 * k} textAnchor={dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle'} fontSize={11 * k}>
                {p.ref}
              </text>
            )}
            {d && <circle cx={p.x} cy={p.y} r={10} strokeWidth={1.6 * k} className="symbol-pin-dup" />}
          </g>
        );
      })}
    </g>
  );
});
