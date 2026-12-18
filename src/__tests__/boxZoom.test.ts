import { describe, expect, it } from 'vitest';
import { isBoxZoomDrag, zoomViewForBox } from '../model/boxZoom';

describe('box zoom', () => {
  const canvas = { w: 800, h: 600 };

  it('fits a reverse drag and centers it in a panned, zoomed view', () => {
    const view = { x: 25, y: -50, zoom: 2 };
    expect(zoomViewForBox(view, canvas, { x: 500, y: 450 }, { x: 100, y: 50 }))
      .toEqual({ x: -12.5, y: -150, zoom: 3 });
  });

  it('treats a small movement as a click', () => {
    expect(isBoxZoomDrag({ x: 0, y: 0 }, { x: 4, y: -4 })).toBe(false);
  });

  it('clamps both limits and handles a horizontal drag', () => {
    const view = { x: 0, y: 0, zoom: 1 };
    expect(zoomViewForBox(view, canvas, { x: 0, y: 0 }, { x: 5, y: 0 }))
      .toEqual({ x: 380, y: 300, zoom: 8 });
    expect(zoomViewForBox(view, canvas, { x: 0, y: 0 }, { x: 16000, y: 0 }))
      .toEqual({ x: -400, y: 300, zoom: 0.1 });
  });
});
