import { expect, it } from 'vitest';
import { createDoc } from '../model/doc';
import { buildVisionOverlay } from '../agent/overlay';

it('keeps screenshot annotations and electrical rule markers independently selectable', () => {
  const doc = createDoc('Opt-in ERC');
  doc.items.r1 = {
    id: 'r1', type: 'component', symbol: 'resistor', ref: 'R1',
    x: 100, y: 100, rot: 0, flipX: false, value: '1k', props: {}, showRef: true, showValue: true,
  };
  const bounds = { x: 0, y: 0, w: 300, h: 200 };
  const annotated = buildVisionOverlay(doc, bounds, { theme: 'light', annotate: true, includeErc: false });
  expect(annotated).toContain('R1 (100,100)');
  expect(annotated).not.toContain('stroke-dasharray="3 2"');

  const checked = buildVisionOverlay(doc, bounds, { theme: 'light', includeErc: true });
  expect(checked).toContain('stroke-dasharray="3 2"');
  expect(checked).not.toContain('R1 (100,100)');
});
