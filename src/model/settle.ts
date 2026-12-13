import { settleConnectors } from './connectors';
import { resolveWireOverlaps } from './overlap';
import { produce } from 'immer';
import { attachLandedPins, ownLeadsAcrossPins } from './pinContacts';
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
  if (!held.size) return settleConnectors(joinTouches(resolveWireOverlaps(prev, landed)));
  const hold = (d: CircuitDoc, on: boolean) => {
    for (const id of held) {
      const w = d.items[id];
      if (!w) continue;
      if (on) w.locked = true;
      else delete w.locked;
    }
  };
  const out = joinTouches(resolveWireOverlaps(prev, produce(landed, (d) => hold(d as CircuitDoc, true))));
  return settleConnectors(produce(out, (d) => hold(d as CircuitDoc, false)));
}
