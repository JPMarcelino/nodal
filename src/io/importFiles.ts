import { normalizeDoc } from '../model/doc';
import { snap } from '../model/geometry';
import { previewGridFit, snapDrawing } from '../model/gridFit';
import { docPages, pageItemIds, viewDoc } from '../model/pages';
import { insertSvgDrawing, type SvgImportOptions } from '../model/svgDrawing';
import type { CircuitDoc, Point, Rect } from '../model/types';
import { S, mergeUserSymbols, mutate, readOnly, readOnlyNotice, set, toast, vdoc } from '../store/store';
import { kicadToSymbols } from './kicadSymbols';
import { askSvgImport } from '../ui/SvgImportDialog';
import { openAnyFile, parseJsonText } from './files';
import { insertPictures, isPdf, isRaster, pdfToPictures, rasterToPicture } from './imageImport';
import { importLibraryText, importTemplateText, insertCircuit } from './sharing';
import { svgToDrawing } from './svgImport';
import { fragmentFromText } from './clipboardCopy';
import { sceneFromPicture, sceneFromSvgText, svgTitle } from './embeddedScene';
import { exportBox } from './export';

interface PictureSize {
  width?: number;
  height?: number;
}

/** The world rectangle an exported SVG covers, from its viewBox. */
function svgViewBox(text: string): Rect | null {
  const m = /<svg\b[^>]*\bviewBox\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(text);
  const n = m ? (m[1] ?? m[2]).trim().split(/[\s,]+/).map(Number) : [];
  return n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? { x: n[0], y: n[1], w: n[2], h: n[3] } : null;
}

const sameBox = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;

/**
 * Which page an older picture shows, judged by what the picture covers: the
 * SVG viewBox (or a PNG's proportions) against each page's export window. An
 * export made before pictures were scoped to their page still carried the
 * whole circuit, and may be named after the circuit rather than the page, so
 * the picture's own geometry is the reliable clue.
 */
function picturePageId(doc: CircuitDoc, text: string, size?: PictureSize): string | undefined {
  const viewBox = text.trimStart().startsWith('<') ? svgViewBox(text) : null;
  const box: Rect | null =
    viewBox ?? (size?.width && size.height ? { x: 0, y: 0, w: size.width, h: size.height } : null);
  if (!box) return undefined;
  const pages = docPages(doc);
  const windows: { id: string; box: Rect }[] = [];
  for (const p of pages) {
    const view = viewDoc(doc, p.id);
    if (!Object.keys(view.items).length) continue;
    windows.push({ id: p.id, box: exportBox(view, { theme: 'light', background: false, padding: 20 }) });
  }
  if (!windows.length) return undefined;
  if (viewBox) {
    const exact = windows.filter((w) => sameBox(w.box, viewBox));
    if (exact.length === 1) return exact[0].id;
  }
  // the picture's shape: only a clear winner counts (pages often look alike)
  const aspect = box.w / box.h;
  const scored = windows
    .map((w) => ({ id: w.id, err: Math.abs(w.box.w / w.box.h - aspect) / aspect }))
    .sort((a, b) => a.err - b.err);
  const [best, next] = scored;
  return best && best.err <= 0.01 && (!next || next.err >= best.err + 0.01) ? best.id : undefined;
}

/** A file's name without its extension, for messages. */
const baseName = (name: string) => name.replace(/\.(nodal-lib\.json|nodal-template\.json|[a-z0-9]+)$/i, '').trim() || name;

/**
 * Whether the open circuit can't take an import (View mode, a view-only live
 * session); says so. mutate would refuse quietly and the import report 0 items.
 */
function refuseReadOnly(): boolean {
  if (!readOnly()) return false;
  readOnlyNotice();
  return true;
}

/** The page name an exported picture was of: its SVG title, else its file name. */
function scenePageHint(name: string, text: string): string | undefined {
  const title = text.trimStart().startsWith('<') ? svgTitle(text) : null;
  return title ?? (name.replace(/\.(nodal|json|png|svg)$/i, '').trim() || undefined);
}

/** Everything "Import file…" and drag & drop understand. */
export const IMPORT_FILTER = [
  { name: 'Nodal files, KiCad symbols, SVG, PDF and images', extensions: ['nodal', 'json', 'kicad_sym', 'svg', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'] },
];

export const viewCentre = (): Point => {
  const { view, canvasSize } = S();
  return { x: (canvasSize.w / 2 - view.x) / view.zoom, y: (canvasSize.h / 2 - view.y) / view.zoom };
};

/**
 * Imports one file by sniffing its contents: a circuit is added to the open one, a symbol library
 * merges into "My symbols", a template / copied selection is inserted at `at`,
 * and an SVG becomes editable wires and shapes placed at `at` (asking how, unless `svg` says).
 */
export async function importFileText(name: string, text: string, at?: Point, svg?: SvgImportOptions, picture?: PictureSize): Promise<void> {
  try {
    const trimmed = text.trimStart();
    // a picture copied from Nodal (Ctrl+C, Export → Copy) carries its items: bring them back editable
    const copied = fragmentFromText(text);
    if (copied) {
      if (refuseReadOnly()) return;
      const ids = importTemplateText(JSON.stringify(copied), at);
      if (ids.length) toast(`Inserted ${ids.length} item${ids.length === 1 ? '' : 's'} copied from Nodal`, 'success');
      return;
    }
    // a KiCad symbol library: its parts join My symbols
    if (/\.kicad_sym$/i.test(name) || trimmed.startsWith('(kicad_symbol_lib')) {
      const lib = baseName(name.replace(/\.kicad_sym$/i, ''));
      const defs = kicadToSymbols(text, lib, 'My symbols').map((d) => ({ ...d, custom: true }));
      if (!defs.length) throw new Error('This KiCad file has no symbols');
      const fresh = Object.fromEntries(defs.filter((d) => !S().userLibrary[d.id]).map((d) => [d.id, d]));
      const n = Object.values(fresh).filter((d) => !d.variantOf).length;
      if (n) mergeUserSymbols(fresh);
      toast(n ? `Added ${n} KiCad symbol${n > 1 ? 's' : ''} from “${lib}” to My symbols` : 'These KiCad symbols are already in My symbols', n ? 'success' : 'info');
      return;
    }
    // an SVG exported with its circuit inside is that circuit, not a drawing
    const embedded = sceneFromSvgText(text);
    if (!embedded && (/\.svg$/i.test(name) || (trimmed.startsWith('<') && /<svg[\s>]/i.test(text)))) {
      if (refuseReadOnly()) return;
      await importSvgDrawing(name, text, at ?? viewCentre(), svg);
      return;
    }
    // a picture carries one page; an older one may still carry the whole circuit
    const fromPicture = !!embedded || /\.png$/i.test(name);
    const page = fromPicture ? scenePageHint(name, text) : undefined;
    let data: { format?: unknown };
    try {
      data = parseJsonText(embedded ?? text);
    } catch {
      throw new Error('Nodal can import circuits (.nodal), symbol libraries (Nodal or KiCad), templates, SVG, PDF and images');
    }
    switch (data?.format) {
      case 'nodal': {
        // dropped or imported circuits are added to this one; File → Open replaces it
        const src = normalizeDoc(data);
        if (refuseReadOnly()) return;
        const pageId = fromPicture ? picturePageId(src, text, picture) : undefined;
        // the symbol page is one page: a many-page circuit dropped on it lands there as one
        const ids = insertCircuit(src, at, { onePage: fromPicture || !!S().symbolSession, page, pageId });
        if (!ids.length) return; // refused (a gesture is running, say): nothing was added
        const drawn = docPages(src).filter((p) => pageItemIds(src, p.id).length).length;
        const what = !fromPicture && drawn > 1 ? `${drawn} pages` : `${ids.length} item${ids.length === 1 ? '' : 's'}`;
        toast(`Added “${baseName(name)}” (${what}, grouped; double-click to edit inside)`, 'success');
        return;
      }
      case 'nodal-library': {
        const n = importLibraryText(text, { overwrite: false });
        toast(n ? `Imported ${n} symbol${n > 1 ? 's' : ''}` : 'No new symbols to import', n ? 'success' : 'info');
        return;
      }
      case 'nodal-template':
      case 'nodal-fragment': {
        if (refuseReadOnly()) return;
        const ids = importTemplateText(text, at);
        if (ids.length) toast(`Inserted template (${ids.length} items)`, 'success');
        return;
      }
      default:
        throw new Error('This JSON is not a Nodal circuit, library or template');
    }
  } catch (e) {
    toast(`Could not import “${baseName(name)}”: ${(e as Error).message}`, 'error');
  }
}

/** Grid pitch as shown to people: no float noise. */
const fmtGrid = (g: number) => `${+g.toFixed(4)} px`;

/**
 * Adds an SVG as editable items (grouped), centred on `at`, in one undo step;
 * asks how unless `opts` is given. Every point of the drawing ends up on the
 * grid: either the grid is refined until it does (and still holds whatever is
 * on the page), or the points are moved onto the current grid.
 */
async function importSvgDrawing(fileName: string, text: string, at: Point, opts?: SvgImportOptions) {
  const drawing = svgToDrawing(text);
  const name = fileName.replace(/\.svg$/i, '').trim() || 'Imported SVG';
  const g = S().doc.settings.grid;
  const place = { x: snap(at.x, g), y: snap(at.y, g) };
  const fit = previewGridFit(drawing, g, Object.keys(S().doc.items).length > 0, place);
  const how = opts ?? (await askSvgImport(name, drawing, fit));
  if (!how) return;
  const pitch = how.grid === 'snap' ? g : fit.refined;
  const fitted = snapDrawing(drawing, pitch, place).drawing;
  const ids: string[] = [];
  const ok = mutate((d) => {
    if (pitch !== g) d.settings.grid = pitch;
    ids.push(...insertSvgDrawing(d as CircuitDoc, fitted, place, S().scope, name, how));
  }, ids);
  if (!ok) return;
  // settling can fold pieces away: keep only what is there selected
  const kept = ids.filter((id) => vdoc().items[id]);
  if (kept.length !== ids.length) set({ selection: kept });
  const count = (type: string) => ids.filter((id) => S().doc.items[id]?.type === type).length;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  const [parts, wires] = [count('component'), count('wire')];
  const rest = ids.length - parts - wires;
  const what = [parts && n(parts, 'part'), wires && n(wires, 'wire'), rest && n(rest, wires || parts ? 'other item' : 'item')].filter(Boolean).join(', ');
  const grid = pitch !== g ? `; grid ${fmtGrid(g)} → ${fmtGrid(pitch)}` : '';
  toast(`Imported “${name}” — ${what || 'nothing'}${grid} (grouped; double-click to edit inside)`, 'success');
}

/** Imports one file of any supported kind; text formats go through `importFileText`. */
async function importOneFile(file: File, at?: Point) {
  try {
    await importOneFileUnsafe(file, at);
  } catch (e) {
    toast(`Could not import “${baseName(file.name)}”: ${(e as Error).message}`, 'error');
  }
}

async function importOneFileUnsafe(file: File, at?: Point) {
  // a PNG exported with its circuit inside is that circuit, not a picture
  const embedded =
    /\.png$/i.test(file.name) || file.type === 'image/png' ? await sceneFromPicture(file).catch(() => null) : null;
  if (embedded) return importFileText(file.name, embedded.json, at, undefined, { width: embedded.width, height: embedded.height });
  if (isRaster(file) || isPdf(file)) {
    if (refuseReadOnly()) return;
    try {
      let pictures;
      let note = '';
      let suffix = '';
      if (isPdf(file)) {
        const { pages, total } = await pdfToPictures(file);
        if (!pages.length) throw new Error('The PDF has no pages');
        pictures = pages;
        const n = pages.length;
        note = `${n} page${n === 1 ? '' : 's'} from `;
        suffix = total > n ? ` (first ${n} of ${total} pages)` : '';
      } else {
        pictures = [await rasterToPicture(file)];
      }
      if (!insertPictures(pictures, at ?? viewCentre()).length) return; // refused: nothing was added
      toast(`Inserted ${note}“${baseName(file.name)}”${suffix}`, 'success');
    } catch (e) {
      toast(`Could not import “${baseName(file.name)}”: ${(e as Error).message}`, 'error');
    }
    return;
  }
  await importFileText(file.name, await file.text(), at);
}

/** Imports files dropped onto the app, in order. */
export async function importDroppedFiles(files: FileList | File[], at?: Point) {
  for (const f of [...files]) await importOneFile(f, at);
}

/** File → Import…: picks any supported file. */
export async function importFile() {
  try {
    const picked = await openAnyFile(IMPORT_FILTER);
    if (picked) await importOneFile(picked.file);
  } catch (e) {
    toast(`Could not import the file: ${(e as Error).message}`, 'error');
  }
}
