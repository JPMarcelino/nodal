import { settleConnectors } from './connectors';
import { resolveWireOverlaps } from './overlap';
import { produce } from 'immer';
import { cleanup } from './ops';
import { attachLandedPins, needsCleanup, ownLeadsAcrossPins } from './pinContacts';
import { joinTouches } from './touches';
import type { CircuitDoc } from './types';

/**
 * Tidies the connections an edit made, once it is committed (never mid-drag):
 * parts placed or moved onto wires connect to them, wires left lying on top
 * of each other are merged into one run with junctions, and whatever touches
 * is recorded as connected (see joinTouches). Connectors glued to what moved
 * get their stored ends brought up to date.
 */
export function settleEdit(prev: CircuitDoc, next: CircuitDoc): CircuitDoc {
  if (prev === next) return next;
  const landed = attachLandedPins(prev, next);
  // a turned or flipped part can lay one of its own leads across another of its pins: that lead
  // is held (as a locked wire is) while touches are recorded, so the part is not shorted
  const held = ownLeadsAcrossPins(prev, landed);
  let out: CircuitDoc;
  if (!held.size) {
    out = joinTouches(resolveWireOverlaps(prev, landed));
  } else {
    const hold = (d: CircuitDoc, on: boolean) => {
      for (const id of held) {
        const w = d.items[id];
        if (!w) continue;
        if (on) w.locked = true;
        else delete w.locked;
      }
    };
    const joined = joinTouches(resolveWireOverlaps(prev, produce(landed, (d) => hold(d as CircuitDoc, true))));
    out = produce(joined, (d) => hold(d as CircuitDoc, false));
  }
  if (needsCleanup(out)) out = produce(out, (d) => cleanup(d as CircuitDoc));
  return settleConnectors(out);
}
