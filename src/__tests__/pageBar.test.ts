import { describe, expect, it } from 'vitest';

const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
(g.window as Record<string, unknown>).addEventListener ??= () => {};
g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { measureTabScroll, tabScrollStep, wheelScrollDelta } = await import('../ui/PageBar');

describe('PageBar overflow & scroll helpers', () => {
  it('detects when tabs fit without overflow controls', () => {
    expect(measureTabScroll(0, 500, 420, false, 0)).toEqual({ overflows: false, left: false, right: false });
    expect(measureTabScroll(0, 500, 501, false, 0)).toEqual({ overflows: false, left: false, right: false });
  });

  it('tracks left/right scroll availability across the overflow range', () => {
    // At the start of an overflowing strip
    expect(measureTabScroll(0, 400, 900, false, 0)).toEqual({ overflows: true, left: false, right: true });
    // Scrolled partway through
    expect(measureTabScroll(200, 400, 900, true, 84)).toEqual({ overflows: true, left: true, right: true });
    // Scrolled all the way to the right edge
    expect(measureTabScroll(500, 400, 900, true, 84)).toEqual({ overflows: true, left: true, right: false });
  });

  it('hides nav controls without oscillating once all tabs fit without them', () => {
    // Available without nav = 570, navWidth = 84 -> available with nav = 486
    // Tabs total 590: still overflows with nav hidden (590 > 570 - 1)
    expect(measureTabScroll(0, 486, 590, true, 84).overflows).toBe(true);
    // Tabs shrink to 520: fits without nav (520 <= 486 + 84 - 1 = 569), so nav turns off cleanly
    expect(measureTabScroll(0, 486, 520, true, 84)).toEqual({ overflows: false, left: false, right: false });
    // Once off, 520 fits in 570 -> stays off
    expect(measureTabScroll(0, 520, 520, false, 0)).toEqual({ overflows: false, left: false, right: false });
    // Exact boundary (570): stays on rather than oscillating
    expect(measureTabScroll(0, 486, 570, true, 84).overflows).toBe(true);
  });

  it('converts vertical wheel deltas to horizontal pixels and preserves native horizontal scroll', () => {
    expect(wheelScrollDelta(0, 100, 0, 400)).toBe(100);
    expect(wheelScrollDelta(0, -100, 0, 400)).toBe(-100);
    // Firefox line mode (DOM_DELTA_LINE = 1)
    expect(wheelScrollDelta(0, 3, 1, 400)).toBe(72);
    // Page mode (DOM_DELTA_PAGE = 2)
    expect(wheelScrollDelta(0, 1, 2, 400)).toBe(400);
    // Native horizontal swipe (deltaX dominates) -> return 0 so browser handles it
    expect(wheelScrollDelta(40, 5, 0, 400)).toBe(0);
    expect(wheelScrollDelta(0, 0, 0, 400)).toBe(0);
  });

  it('computes a sensible scroll step proportional to visible strip width', () => {
    expect(tabScrollStep(100)).toBe(160);
    expect(tabScrollStep(500)).toBe(350);
  });
});
