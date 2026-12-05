import type { SymbolDef } from '../types';
import { sym } from './dsl';
import { passive } from './library/passive';
import { power } from './library/power';
import { semiconductors } from './library/semiconductors';
import { ics } from './library/ics';
import { logic } from './library/logic';
import { electromechanical } from './library/electromechanical';
import { output } from './library/output';
import { meters } from './library/meters';
import { connectors } from './library/connectors';

export const CATEGORY_ORDER = [
  'Passive',
  'Semiconductors',
  'ICs & Analog',
  'Logic',
  'Power & Sources',
  'Switches & Relays',
  'Output & Sensors',
  'Meters & Test',
  'Connectors & Labels',
];

export const BUILTIN_SYMBOLS: SymbolDef[] = [
  ...passive,
  ...semiconductors,
  ...ics,
  ...logic,
  ...power,
  ...electromechanical,
  ...output,
  ...meters,
  ...connectors,
];

/**
 * Pin marker of the symbol editor's page (see model/symbolPage): a tiny symbol
 * whose single port is the pin, named by its reference. Not in the library.
 */
export const PIN_SYMBOL = '__pin';
export const PIN_DEF: SymbolDef = sym(PIN_SYMBOL, 'Pin', 'Symbol pins', {
  w: 20,
  h: 20,
  prefix: '',
  // Cadence-style terminal: a crisp square pad with a centre dot marking where the wire lands
  draw: 'SC #e05a6d\nW 1.6\nR 6 6 8 8\nCF 10 10 1.8',
  ports: 'p:10,10',
});

const BUILTIN_BY_ID: Record<string, SymbolDef> = Object.fromEntries(BUILTIN_SYMBOLS.map((s) => [s.id, s]));

export const BUILTIN: Record<string, SymbolDef> = {
  ...BUILTIN_BY_ID,
  // Legacy aliases after promoting the simplified source-arrow + bulk MOSFETs to the defaults
  'nmos-c': BUILTIN_BY_ID['nmos'],
  'pmos-c': BUILTIN_BY_ID['pmos'],
  'nmos-depletion-c': BUILTIN_BY_ID['nmos-depletion'],
  'pmos-depletion-c': BUILTIN_BY_ID['pmos-depletion'],
  [PIN_SYMBOL]: PIN_DEF,
};

export const MISSING_SYMBOL: SymbolDef = sym('__missing', 'Missing symbol', 'Other', {
  w: 40,
  h: 40,
  prefix: 'U',
  draw: 'R 2 2 36 36; T 20 26 18 m ?',
  ports: '',
});
