export const FILTER_TYPES = ["duotone", "noise", "blur", "vignette", "sepia", "glow"] as const;
export type FilterType = (typeof FILTER_TYPES)[number];

export interface FilterOptions {
  /** Unique id prefix (SVG ids are global to the page). Default: "hc-<type>". */
  id?: string;
  /** duotone: color for shadows / highlights. */
  shadow?: string;
  highlight?: string;
  /** noise: grain strength 0-1 (default 0.25); blur: radius in px (default 6); vignette: darkness 0-1 (default 0.55); glow: radius px (default 8). */
  amount?: number;
  /** noise: grain size, higher = coarser (default 0.8 base frequency inverse scale). */
  size?: number;
  /** noise: fixed seed so renders are reproducible (default 7). */
  seed?: number;
}

export interface FilterSnippet {
  type: FilterType;
  id: string;
  /** Put once anywhere in the page body (zero-size inline SVG holding the <filter>). Empty for CSS-only filters. */
  svg: string;
  /** Add to your stylesheet. */
  css: string;
  /** How to use it. */
  usage: string;
}

function hex(color: string | undefined, fallback: string): [number, number, number] {
  const c = (color ?? fallback).trim();
  const m = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) throw new Error(`Invalid color "${c}" (use #rgb or #rrggbb).`);
  const h = m[1].length === 3 ? m[1].replace(/./g, (d) => d + d) : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function range(name: string, v: number | undefined, def: number, lo: number, hi: number): number {
  const x = v ?? def;
  if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`Invalid ${name}: ${x} (use ${lo} to ${hi}).`);
  return x;
}

const f = (n: number) => String(Math.round(n * 1000) / 1000);
const wrapSvg = (inner: string) =>
  `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>${inner}</defs></svg>`;

export function generateFilter(type: FilterType, o: FilterOptions = {}): FilterSnippet {
  if (!FILTER_TYPES.includes(type)) throw new Error(`Unknown filter "${type}". Available: ${FILTER_TYPES.join(", ")}.`);
  const id = o.id ?? `hc-${type}`;
  if (!/^[A-Za-z_][\w-]*$/.test(id)) throw new Error(`Invalid id "${id}" (letters, digits, - and _ only).`);

  switch (type) {
    case "duotone": {
      const [sr, sg, sb] = hex(o.shadow, "#254065");
      const [hr, hg, hb] = hex(o.highlight, "#f4f7fb");
      const svg = wrapSvg(
        `<filter id="${id}" color-interpolation-filters="sRGB">` +
          `<feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0"/>` +
          `<feComponentTransfer><feFuncR type="table" tableValues="${f(sr)} ${f(hr)}"/><feFuncG type="table" tableValues="${f(sg)} ${f(hg)}"/><feFuncB type="table" tableValues="${f(sb)} ${f(hb)}"/></feComponentTransfer>` +
          `</filter>`
      );
      return { type, id, svg, css: `.${id} { filter: url(#${id}); }`, usage: `Add class="${id}" to an <img> or any element.` };
    }
    case "noise": {
      const amount = range("amount", o.amount, 0.25, 0, 1);
      const size = range("size", o.size, 1, 0.2, 10);
      const seed = Math.round(range("seed", o.seed, 7, 0, 100000));
      const svg = wrapSvg(
        `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
          `<feTurbulence type="fractalNoise" baseFrequency="${f(0.8 / size)}" numOctaves="2" seed="${seed}" result="n"/>` +
          `<feColorMatrix in="n" type="matrix" values="2.4 0 0 0 -0.7  2.4 0 0 0 -0.7  2.4 0 0 0 -0.7  0 0 0 0 ${f(amount)}" result="g"/>` +
          `<feBlend in="g" in2="SourceGraphic" mode="overlay" result="b"/>` +
          `<feComposite in="b" in2="SourceGraphic" operator="in"/>` +
          `</filter>`
      );
      return { type, id, svg, css: `.${id} { filter: url(#${id}); }`, usage: `Add class="${id}" to an <img> or element to add film grain (deterministic seed ${seed}).` };
    }
    case "blur": {
      const r = range("amount", o.amount, 6, 0, 200);
      return { type, id, svg: "", css: `.${id} { filter: blur(${f(r)}px); }`, usage: `Add class="${id}". Wrap in an overflow:hidden box to avoid soft edges bleeding out.` };
    }
    case "vignette": {
      const d = range("amount", o.amount, 0.55, 0, 1);
      return {
        type, id, svg: "",
        css: `.${id} { position: relative; }\n.${id}::after { content: ""; position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,${f(d)}) 100%); }`,
        usage: `Add class="${id}" to a container (it needs a box: image wrapper, artboard, ...).`,
      };
    }
    case "sepia":
      return { type, id, svg: "", css: `.${id} { filter: sepia(${f(range("amount", o.amount, 0.8, 0, 1))}) contrast(1.05); }`, usage: `Add class="${id}".` };
    case "glow": {
      const r = range("amount", o.amount, 8, 0, 100);
      return { type, id, svg: "", css: `.${id} { filter: drop-shadow(0 0 ${f(r)}px currentColor); }`, usage: `Add class="${id}"; the glow takes the element's text color (works on transparent PNGs and SVG).` };
    }
  }
}

/** The snippet as one pasteable block. */
export function formatSnippet(s: FilterSnippet): string {
  return [
    `/* ${s.usage} */`,
    s.css,
    s.svg ? `\n<!-- put once in <body> -->\n${s.svg}` : "",
  ].join("\n").trimEnd() + "\n";
}
