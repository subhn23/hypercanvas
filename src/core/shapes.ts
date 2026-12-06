/** Pure-math generators for common vector shapes. All return SVG path data. */

export type ShapeType = "star" | "polygon" | "rounded-rect" | "chamfer-rect" | "arrow" | "circle" | "ellipse";

export interface ShapeSpec {
  type: ShapeType;
  cx?: number;
  cy?: number;
  /** star: number of points (default 5). */
  points?: number;
  /** star: outer radius; polygon/circle: radius (default 100). */
  outer?: number;
  /** star: inner radius (default 0.4 × outer). */
  inner?: number;
  /** polygon: number of sides (default 6). */
  sides?: number;
  /** Rotation in degrees (star/polygon/arrow). 0 points the first vertex up; arrows point right. */
  angle?: number;
  /** rounded-rect/chamfer-rect/ellipse: size. */
  width?: number;
  height?: number;
  /** rounded-rect: corner radius (rx) and optional ry. */
  rx?: number;
  ry?: number;
  /** chamfer-rect: corner cut size. */
  chamfer?: number;
  /** arrow: total length, head length, head width, shaft width. */
  length?: number;
  headLength?: number;
  headWidth?: number;
  shaftWidth?: number;
  precision?: number;
}

const KAPPA = 0.5522847498307936;

function need(name: string, v: number, min = 0, inclusive = false): number {
  if (!Number.isFinite(v) || (inclusive ? v < min : v <= min)) {
    throw new Error(`Invalid ${name}: ${v}${inclusive ? "" : " (must be greater than " + min + ")"}`);
  }
  return v;
}

export function generateShape(spec: ShapeSpec): string {
  const p = spec.precision ?? 3;
  const r = (n: number) => {
    const v = Number(n.toFixed(p));
    return String(Object.is(v, -0) ? 0 : v);
  };
  const pt = (x: number, y: number) => `${r(x)} ${r(y)}`;
  const cx = spec.cx ?? 0;
  const cy = spec.cy ?? 0;
  const rot = ((spec.angle ?? 0) * Math.PI) / 180;

  const poly = (verts: [number, number][]) =>
    `M${verts.map(([x, y]) => pt(x, y)).join("L")}Z`;

  switch (spec.type) {
    case "star": {
      const n = Math.round(need("points", spec.points ?? 5, 2, true));
      const outer = need("outer", spec.outer ?? 100);
      const inner = need("inner", spec.inner ?? outer * 0.4);
      if (inner >= outer) throw new Error(`Star inner radius (${inner}) must be smaller than outer (${outer}).`);
      const verts: [number, number][] = [];
      for (let i = 0; i < n * 2; i++) {
        const radius = i % 2 === 0 ? outer : inner;
        const a = rot - Math.PI / 2 + (i * Math.PI) / n;
        verts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
      }
      return poly(verts);
    }
    case "polygon": {
      const n = Math.round(need("sides", spec.sides ?? 6, 3, true));
      const radius = need("radius", spec.outer ?? 100);
      const verts: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const a = rot - Math.PI / 2 + (i * 2 * Math.PI) / n;
        verts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
      }
      return poly(verts);
    }
    case "rounded-rect": {
      const w = need("width", spec.width ?? 200);
      const h = need("height", spec.height ?? 100);
      const rx = Math.min(need("rx", spec.rx ?? 16, 0, true), w / 2);
      const ry = Math.min(need("ry", spec.ry ?? rx, 0, true), h / 2);
      const x = cx - w / 2;
      const y = cy - h / 2;
      if (rx === 0 || ry === 0) return poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
      const kx = rx * KAPPA;
      const ky = ry * KAPPA;
      return (
        `M${pt(x + rx, y)}L${pt(x + w - rx, y)}C${pt(x + w - rx + kx, y)} ${pt(x + w, y + ry - ky)} ${pt(x + w, y + ry)}` +
        `L${pt(x + w, y + h - ry)}C${pt(x + w, y + h - ry + ky)} ${pt(x + w - rx + kx, y + h)} ${pt(x + w - rx, y + h)}` +
        `L${pt(x + rx, y + h)}C${pt(x + rx - kx, y + h)} ${pt(x, y + h - ry + ky)} ${pt(x, y + h - ry)}` +
        `L${pt(x, y + ry)}C${pt(x, y + ry - ky)} ${pt(x + rx - kx, y)} ${pt(x + rx, y)}Z`
      );
    }
    case "chamfer-rect": {
      const w = need("width", spec.width ?? 200);
      const h = need("height", spec.height ?? 100);
      const c = Math.min(need("chamfer", spec.chamfer ?? 16, 0, true), w / 2, h / 2);
      const x = cx - w / 2;
      const y = cy - h / 2;
      if (c === 0) return poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
      return poly([
        [x + c, y], [x + w - c, y], [x + w, y + c], [x + w, y + h - c],
        [x + w - c, y + h], [x + c, y + h], [x, y + h - c], [x, y + c],
      ]);
    }
    case "circle":
    case "ellipse": {
      const rxx = spec.type === "circle" ? need("radius", spec.outer ?? 50) : need("width", spec.width ?? 200) / 2;
      const ryy = spec.type === "circle" ? rxx : need("height", spec.height ?? 100) / 2;
      const kx = rxx * KAPPA;
      const ky = ryy * KAPPA;
      return (
        `M${pt(cx + rxx, cy)}C${pt(cx + rxx, cy + ky)} ${pt(cx + kx, cy + ryy)} ${pt(cx, cy + ryy)}` +
        `C${pt(cx - kx, cy + ryy)} ${pt(cx - rxx, cy + ky)} ${pt(cx - rxx, cy)}` +
        `C${pt(cx - rxx, cy - ky)} ${pt(cx - kx, cy - ryy)} ${pt(cx, cy - ryy)}` +
        `C${pt(cx + kx, cy - ryy)} ${pt(cx + rxx, cy - ky)} ${pt(cx + rxx, cy)}Z`
      );
    }
    case "arrow": {
      const length = need("length", spec.length ?? 200);
      const headLength = need("head-length", spec.headLength ?? length * 0.35);
      const headWidth = need("head-width", spec.headWidth ?? length * 0.35);
      const shaftWidth = need("shaft-width", spec.shaftWidth ?? headWidth * 0.4);
      if (headLength >= length) throw new Error(`Arrow head length (${headLength}) must be shorter than the arrow (${length}).`);
      if (shaftWidth > headWidth) throw new Error(`Arrow shaft width (${shaftWidth}) cannot exceed head width (${headWidth}).`);
      // Arrow pointing right, centered on (cx, cy), then rotated.
      const x0 = -length / 2;
      const neck = x0 + length - headLength;
      const sw = shaftWidth / 2;
      const hw = headWidth / 2;
      const local: [number, number][] = [
        [x0, -sw], [neck, -sw], [neck, -hw], [x0 + length, 0], [neck, hw], [neck, sw], [x0, sw],
      ];
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      return poly(local.map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]));
    }
    default:
      throw new Error(`Unknown shape: ${(spec as { type: string }).type}`);
  }
}

export const SHAPE_TYPES: ShapeType[] = [
  "star",
  "polygon",
  "rounded-rect",
  "chamfer-rect",
  "arrow",
  "circle",
  "ellipse",
];
