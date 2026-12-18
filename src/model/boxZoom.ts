import { rectFromPoints } from './geometry';
import type { Point } from './types';

export function isBoxZoomDrag(start: Point, end: Point): boolean {
  const box = rectFromPoints(start, end);
  return Math.max(box.w, box.h) >= 5;
}

export function zoomViewForBox(
  view: Point & { zoom: number },
  canvas: { w: number; h: number },
  start: Point,
  end: Point,
): Point & { zoom: number } {
  const box = rectFromPoints(start, end);
  if (!isBoxZoomDrag(start, end) || canvas.w <= 0 || canvas.h <= 0) return view;

  const factor = Math.min(canvas.w / box.w, canvas.h / box.h);
  // Match the camera's wheel and pinch limits.
  const zoom = Math.min(8, Math.max(0.1, view.zoom * factor));
  const centerX = (box.x + box.w / 2 - view.x) / view.zoom;
  const centerY = (box.y + box.h / 2 - view.y) / view.zoom;
  return { zoom, x: canvas.w / 2 - centerX * zoom, y: canvas.h / 2 - centerY * zoom };
}
