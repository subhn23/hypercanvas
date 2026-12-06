import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import PathKitInit from "pathkit-wasm";

/* eslint-disable @typescript-eslint/no-explicit-any */
type PathKitModule = any;
type PKPath = any;

let pathKitPromise: Promise<PathKitModule> | undefined;

/** Lazily load Skia's PathKit (WASM). The binary is passed in explicitly so it works on Node 18+. */
export function getPathKit(): Promise<PathKitModule> {
  if (!pathKitPromise) {
    const require = createRequire(import.meta.url);
    const dir = path.dirname(require.resolve("pathkit-wasm/package.json"));
    const wasmBinary = fs.readFileSync(path.join(dir, "bin", "pathkit.wasm"));
    pathKitPromise = (PathKitInit as (o: unknown) => Promise<PathKitModule>)({ wasmBinary });
  }
  return pathKitPromise;
}

export type BooleanOp = "union" | "subtract" | "intersect" | "exclude";
export type FillRule = "nonzero" | "evenodd";
export type LineJoin = "miter" | "round" | "bevel";
export type LineCap = "butt" | "round" | "square";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PathResult {
  d: string;
  bounds: Bounds;
}

export interface PathFormatOptions {
  /** Decimal places in the output (default 3). */
  precision?: number;
  fillRule?: FillRule;
}

function formatNumbers(d: string, precision: number): string {
  return d.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (m) => {
    const v = Number(Number(m).toFixed(precision));
    return Object.is(v, -0) ? "0" : String(v);
  });
}


// ---------------------------------------------------------------------------
// Winding normalization
//
// PathKit returns boolean-op results with an EVEN-ODD fill type, and holes wound
// in the SAME direction as their outer contour. `toSVGString()` drops the fill
// type, so pasting that path data into an SVG (default `nonzero`) fills the holes.
// We re-orient contours by nesting depth (outer = positive area, hole = negative,
// island-in-hole = positive, ...) so the data renders identically under both rules.
// ---------------------------------------------------------------------------

type Pt = [number, number];
type Seg =
  | { t: "L"; p: Pt }
  | { t: "Q"; c: Pt; p: Pt }
  | { t: "C"; c1: Pt; c2: Pt; p: Pt };
interface Contour {
  start: Pt;
  segs: Seg[];
  closed: boolean;
}

function parseContours(d: string): Contour[] | null {
  const contours: Contour[] = [];
  let cur: Contour | null = null;
  const re = /([MLQCZ])([^MLQCZ]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) {
    const cmd = m[1];
    const n = m[2].trim() === "" ? [] : m[2].trim().split(/[\s,]+/).map(Number);
    if (n.some((v) => !Number.isFinite(v))) return null;
    if (cmd === "M" && n.length === 2) {
      cur = { start: [n[0], n[1]], segs: [], closed: false };
      contours.push(cur);
    } else if (!cur) {
      return null;
    } else if (cmd === "L" && n.length === 2) cur.segs.push({ t: "L", p: [n[0], n[1]] });
    else if (cmd === "Q" && n.length === 4) cur.segs.push({ t: "Q", c: [n[0], n[1]], p: [n[2], n[3]] });
    else if (cmd === "C" && n.length === 6) {
      cur.segs.push({ t: "C", c1: [n[0], n[1]], c2: [n[2], n[3]], p: [n[4], n[5]] });
    } else if (cmd === "Z") cur.closed = true;
    else return null; // unsupported (e.g. stray coordinates): leave the path untouched
  }
  return contours;
}

function flatten(c: Contour): Pt[] {
  const pts: Pt[] = [c.start];
  let last = c.start;
  for (const s of c.segs) {
    if (s.t === "L") pts.push(s.p);
    else {
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        const u = 1 - t;
        if (s.t === "Q") {
          pts.push([
            u * u * last[0] + 2 * u * t * s.c[0] + t * t * s.p[0],
            u * u * last[1] + 2 * u * t * s.c[1] + t * t * s.p[1],
          ]);
        } else {
          pts.push([
            u * u * u * last[0] + 3 * u * u * t * s.c1[0] + 3 * u * t * t * s.c2[0] + t * t * t * s.p[0],
            u * u * u * last[1] + 3 * u * u * t * s.c1[1] + 3 * u * t * t * s.c2[1] + t * t * t * s.p[1],
          ]);
        }
      }
    }
    last = s.p;
  }
  return pts;
}

const signedArea = (poly: Pt[]): number => {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
};

function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function reverseContour(c: Contour): Contour {
  const pts: Pt[] = [c.start, ...c.segs.map((s) => s.p)];
  const segs: Seg[] = [];
  for (let k = c.segs.length; k >= 1; k--) {
    const s = c.segs[k - 1];
    const to = pts[k - 1];
    if (s.t === "L") segs.push({ t: "L", p: to });
    else if (s.t === "Q") segs.push({ t: "Q", c: s.c, p: to });
    else segs.push({ t: "C", c1: s.c2, c2: s.c1, p: to });
  }
  return { start: pts[pts.length - 1], segs, closed: c.closed };
}

function contourToString(c: Contour): string {
  const p = (pt: Pt) => `${pt[0]} ${pt[1]}`;
  let out = `M${p(c.start)}`;
  for (const s of c.segs) {
    if (s.t === "L") out += `L${p(s.p)}`;
    else if (s.t === "Q") out += `Q${p(s.c)} ${p(s.p)}`;
    else out += `C${p(s.c1)} ${p(s.c2)} ${p(s.p)}`;
  }
  return out + (c.closed ? "Z" : "");
}

/** Re-orient contours by nesting depth so the data is correct under both fill rules. */
export function normalizeWinding(d: string): string {
  const contours = parseContours(d);
  if (!contours || contours.length < 2 || contours.some((c) => !c.closed || c.segs.length < 2)) return d;
  const polys = contours.map(flatten);
  return contours
    .map((c, i) => {
      const probe = polys[i][0];
      let depth = 0;
      for (let j = 0; j < contours.length; j++) {
        if (j !== i && pointInPolygon(probe, polys[j])) depth++;
      }
      const wantPositive = depth % 2 === 0;
      const isPositive = signedArea(polys[i]) > 0;
      return contourToString(isPositive === wantPositive ? c : reverseContour(c));
    })
    .join("");
}

async function withPaths<T>(
  inputs: { d: string; fillRule?: FillRule }[],
  fn: (PathKit: PathKitModule, paths: PKPath[]) => T
): Promise<T> {
  const PathKit = await getPathKit();
  const paths: PKPath[] = [];
  try {
    for (const input of inputs) {
      if (!input.d.trim()) throw new Error("Empty path data.");
      const p = PathKit.FromSVGString(input.d);
      if (!p) throw new Error(`Invalid SVG path data: ${input.d.slice(0, 60)}`);
      p.setFillType(input.fillRule === "evenodd" ? PathKit.FillType.EVENODD : PathKit.FillType.WINDING);
      paths.push(p);
    }
    return fn(PathKit, paths);
  } finally {
    for (const p of paths) p.delete?.();
  }
}

function result(p: PKPath, opts: PathFormatOptions, normalize = true): PathResult {
  const b = p.getBounds();
  const precision = opts.precision ?? 3;
  const raw = p.toSVGString();
  return {
    d: formatNumbers(normalize ? normalizeWinding(raw) : raw, precision),
    bounds: {
      x: Number(b.fLeft.toFixed(precision)),
      y: Number(b.fTop.toFixed(precision)),
      width: Number((b.fRight - b.fLeft).toFixed(precision)),
      height: Number((b.fBottom - b.fTop).toFixed(precision)),
    },
  };
}

/** Boolean operation on two paths: union, subtract (a − b), intersect, exclude (XOR). */
export async function booleanOp(
  op: BooleanOp,
  a: string,
  b: string,
  opts: PathFormatOptions = {}
): Promise<PathResult> {
  return withPaths([{ d: a, fillRule: opts.fillRule }, { d: b, fillRule: opts.fillRule }], (PK, [pa, pb]) => {
    const kind = {
      union: PK.PathOp.UNION,
      subtract: PK.PathOp.DIFFERENCE,
      intersect: PK.PathOp.INTERSECT,
      exclude: PK.PathOp.XOR,
    }[op];
    if (kind === undefined) throw new Error(`Unknown boolean op: ${op}`);
    const out = pa.copy().op(pb, kind);
    if (!out) throw new Error(`Boolean ${op} failed (the paths may be degenerate).`);
    try {
      return result(out, opts);
    } finally {
      out.delete?.();
    }
  });
}

/** Merge overlapping contours and remove self-intersections. */
export async function simplifyPath(d: string, opts: PathFormatOptions = {}): Promise<PathResult> {
  return withPaths([{ d, fillRule: opts.fillRule }], (_PK, [p]) => {
    const out = p.copy().simplify();
    if (!out) throw new Error("Simplify failed.");
    try {
      return result(out, opts);
    } finally {
      out.delete?.();
    }
  });
}

export interface StrokeOptions extends PathFormatOptions {
  width: number;
  join?: LineJoin;
  cap?: LineCap;
  miterLimit?: number;
}

/** "Stroke to path": the filled outline of a stroked path. */
export async function strokeToPath(d: string, o: StrokeOptions): Promise<PathResult> {
  if (!Number.isFinite(o.width) || o.width <= 0) throw new Error(`Invalid stroke width: ${o.width}`);
  return withPaths([{ d, fillRule: o.fillRule }], (PK, [p]) => {
    const out = p.copy().stroke({
      width: o.width,
      join: { miter: PK.StrokeJoin.MITER, round: PK.StrokeJoin.ROUND, bevel: PK.StrokeJoin.BEVEL }[o.join ?? "round"],
      cap: { butt: PK.StrokeCap.BUTT, round: PK.StrokeCap.ROUND, square: PK.StrokeCap.SQUARE }[o.cap ?? "butt"],
      miter_limit: o.miterLimit ?? 4,
    });
    if (!out) throw new Error("Stroke failed.");
    try {
      // Stroker output is already correct under nonzero (overlaps are intentional), so don't re-orient it.
      return result(out, o, false);
    } finally {
      out.delete?.();
    }
  });
}

/**
 * Grow (distance > 0) or shrink (distance < 0) a filled shape, like Inkscape's
 * Dynamic/Linked Offset. Built from a stroke of width 2·|distance| combined
 * with the original shape.
 */
export async function offsetPath(
  d: string,
  distance: number,
  o: PathFormatOptions & { join?: LineJoin; miterLimit?: number } = {}
): Promise<PathResult> {
  if (!Number.isFinite(distance) || distance === 0) throw new Error(`Invalid offset distance: ${distance}`);
  return withPaths([{ d, fillRule: o.fillRule }], (PK, [p]) => {
    const stroked = p.copy().stroke({
      width: Math.abs(distance) * 2,
      join: { miter: PK.StrokeJoin.MITER, round: PK.StrokeJoin.ROUND, bevel: PK.StrokeJoin.BEVEL }[o.join ?? "round"],
      cap: PK.StrokeCap.BUTT,
      miter_limit: o.miterLimit ?? 4,
    });
    if (!stroked) throw new Error("Offset failed.");
    const base = p.copy().simplify() ?? p.copy();
    const out = base.op(stroked, distance > 0 ? PK.PathOp.UNION : PK.PathOp.DIFFERENCE);
    stroked.delete?.();
    if (!out) throw new Error("Offset failed (the shape may be degenerate).");
    try {
      return result(out, o);
    } finally {
      out.delete?.();
    }
  });
}

/** Split a path into dashes: `on` px drawn, `off` px skipped, starting at `phase`. */
export async function dashPath(
  d: string,
  on: number,
  off: number,
  phase = 0,
  opts: PathFormatOptions = {}
): Promise<PathResult & { segments: number }> {
  if (!(on > 0) || !(off >= 0)) throw new Error(`Invalid dash pattern: on=${on} off=${off}`);
  return withPaths([{ d, fillRule: opts.fillRule }], (_PK, [p]) => {
    const out = p.copy().dash(on, off, phase);
    if (!out) throw new Error("Dash failed.");
    try {
      const r = result(out, opts, false);
      return { ...r, segments: (r.d.match(/M/g) ?? []).length };
    } finally {
      out.delete?.();
    }
  });
}

/** Bounding box of path data (no geometry changes). */
export async function measurePath(d: string, precision = 3): Promise<Bounds> {
  return withPaths([{ d }], (_PK, [p]) => result(p, { precision }, false).bounds);
}

export type PathOperation = BooleanOp | "simplify" | "offset" | "stroke" | "dash";

export interface PathOperationRequest extends PathFormatOptions {
  op: PathOperation;
  a: string;
  b?: string;
  /** offset: grow (>0) / shrink (<0) distance. */
  distance?: number;
  /** stroke: stroke width. */
  width?: number;
  join?: LineJoin;
  cap?: LineCap;
  miterLimit?: number;
  /** dash: dash and gap lengths and start phase. */
  on?: number;
  off?: number;
  phase?: number;
}

/** Single entry point used by the CLI and MCP tool. Inputs may be raw path data or SVG markup. */
export async function runPathOperation(req: PathOperationRequest): Promise<PathResult & { segments?: number }> {
  const a = extractPathData(req.a);
  const fmt: PathFormatOptions = { precision: req.precision, fillRule: req.fillRule };
  switch (req.op) {
    case "union":
    case "subtract":
    case "intersect":
    case "exclude": {
      if (!req.b) throw new Error(`"${req.op}" needs two paths (a and b).`);
      return booleanOp(req.op, a, extractPathData(req.b), fmt);
    }
    case "simplify":
      return simplifyPath(a, fmt);
    case "offset":
      if (req.distance === undefined) throw new Error('"offset" needs a distance (positive grows, negative shrinks).');
      return offsetPath(a, req.distance, { ...fmt, join: req.join, miterLimit: req.miterLimit });
    case "stroke":
      if (req.width === undefined) throw new Error('"stroke" needs a width.');
      return strokeToPath(a, { ...fmt, width: req.width, join: req.join, cap: req.cap, miterLimit: req.miterLimit });
    case "dash":
      if (req.on === undefined) throw new Error('"dash" needs an "on" length (and optionally "off" and "phase").');
      return dashPath(a, req.on, req.off ?? req.on, req.phase ?? 0, fmt);
    default:
      throw new Error(`Unknown path operation: ${req.op}`);
  }
}

/** Wrap path data in a standalone SVG sized to its bounds. */
export function pathToSvg(d: string, bounds: Bounds, o: { fill?: string; padding?: number } = {}): string {
  const pad = o.padding ?? 0;
  const x = bounds.x - pad;
  const y = bounds.y - pad;
  const w = bounds.width + pad * 2;
  const h = bounds.height + pad * 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">` +
    `<path fill="${o.fill ?? "#000"}" d="${d}"/></svg>\n`
  );
}

/** Pull path data out of an SVG file/string (all <path d="…"> joined), or return raw path data unchanged. */
export function extractPathData(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith("<")) return trimmed;
  const ds = [...trimmed.matchAll(/<path\b[^>]*?\sd\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2]);
  if (ds.length === 0) throw new Error("No <path d=\"…\"> found in the SVG.");
  return ds.join(" ");
}
