import fs from "node:fs";
import path from "node:path";
import * as fontkit from "fontkit";
import { rangeCovers } from "./unicode.js";

export interface TextOutlineOptions {
  text: string;
  /** Path to a TTF/OTF/WOFF/WOFF2/TTC font file. */
  fontFile?: string;
  /** Resolve fonts from the project's fonts.css by family instead (see `fonts add`). */
  family?: string;
  weight?: number;
  italic?: boolean;
  projectDir?: string;
  /** Font size in px (default 64). */
  size?: number;
  /** Baseline origin (default x=0, y=ascent so the result is top-aligned). */
  x?: number;
  y?: number;
  /** Extra spacing after each glyph, in px. */
  letterSpacing?: number;
  fill?: string;
  /** Decimal places in path data (default 2). */
  precision?: number;
}

export interface TextOutlineResult {
  /** SVG path data for all glyphs. */
  d: string;
  /** Advance width of the line in px. */
  width: number;
  /** ascent + descent in px. */
  height: number;
  ascent: number;
  descent: number;
  baselineY: number;
  glyphCount: number;
  /** Characters no font could render. */
  missing: string[];
  fontFiles: string[];
  /** A complete standalone SVG document. */
  svg: string;
}

interface Face {
  file: string;
  range?: string;
}

type FkFont = fontkit.Font;

const fontCache = new Map<string, FkFont>();

function loadFont(file: string): FkFont {
  const resolved = path.resolve(file);
  const cached = fontCache.get(resolved);
  if (cached) return cached;
  if (!fs.existsSync(resolved)) throw new Error(`Font file not found: ${resolved}`);
  let font = fontkit.create(fs.readFileSync(resolved)) as FkFont | fontkit.FontCollection;
  if ("fonts" in font) font = font.fonts[0]; // .ttc/.dfont: use the first face
  fontCache.set(resolved, font as FkFont);
  return font as FkFont;
}

/** Find the @font-face files for a family/weight in the project's CSS (fonts.css first). */
export function resolveFamilyFaces(
  projectDir: string,
  family: string,
  weight = 400,
  italic = false
): Face[] {
  const cssFiles = ["fonts.css", "styles.css"]
    .map((f) => path.join(projectDir, f))
    .filter((f) => fs.existsSync(f));
  const wanted = family.trim().toLowerCase();
  const candidates: { face: Face; weight: number; italic: boolean }[] = [];
  for (const cssFile of cssFiles) {
    const css = fs.readFileSync(cssFile, "utf-8");
    const re = /@font-face\s*{([^}]*)}/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(css)) !== null) {
      const body = m[1];
      const fam = body.match(/font-family:\s*["']?([^;"']+)["']?\s*;/i)?.[1].trim().toLowerCase();
      if (fam !== wanted) continue;
      const url = body.match(/url\(\s*["']?([^)"']+)["']?\s*\)/i)?.[1];
      if (!url || /^(?:https?:)?\/\//i.test(url) || url.startsWith("data:")) continue;
      const w = parseInt(body.match(/font-weight:\s*(\d+)/i)?.[1] ?? "400", 10);
      const it = /font-style:\s*italic/i.test(body);
      candidates.push({
        face: {
          file: path.resolve(path.dirname(cssFile), url.split(/[?#]/)[0]),
          range: body.match(/unicode-range:\s*([^;]+);/i)?.[1].trim(),
        },
        weight: w,
        italic: it,
      });
    }
  }
  if (candidates.length === 0) {
    throw new Error(
      `No local @font-face found for "${family}" in ${projectDir}. Run \`hypercanvas fonts add "${family}"\` first, or pass a font file.`
    );
  }
  const styled = candidates.filter((c) => c.italic === italic);
  const pool = styled.length ? styled : candidates;
  const best = pool.reduce((a, b) => (Math.abs(b.weight - weight) < Math.abs(a.weight - weight) ? b : a));
  return pool.filter((c) => c.weight === best.weight).map((c) => c.face);
}

const round = (n: number, p: number): string => {
  const v = Number(n.toFixed(p));
  return Object.is(v, -0) ? "0" : String(v);
};

export function textToOutlines(opts: TextOutlineOptions): TextOutlineResult {
  const size = opts.size ?? 64;
  if (!Number.isFinite(size) || size <= 0) throw new Error(`Invalid size: ${size}`);
  if (!opts.text) throw new Error("Text is required.");
  const precision = opts.precision ?? 2;

  let faces: Face[];
  if (opts.fontFile) {
    faces = [{ file: path.resolve(opts.projectDir ?? process.cwd(), opts.fontFile) }];
  } else if (opts.family) {
    faces = resolveFamilyFaces(
      path.resolve(opts.projectDir ?? process.cwd()),
      opts.family,
      opts.weight,
      opts.italic
    );
  } else {
    throw new Error("Provide a font file or a font family.");
  }
  const fonts = faces.map((f) => ({ face: f, font: loadFont(f.file) }));

  // Split the text into runs, each shaped with the first font whose
  // unicode-range covers it (so mixed Hindi + English works with split subsets).
  const runs: { fontIdx: number; text: string }[] = [];
  const missing: string[] = [];
  for (const ch of opts.text) {
    const cp = ch.codePointAt(0)!;
    const isNeutral = /\s/.test(ch);
    let idx = -1;
    const current = runs.length ? runs[runs.length - 1].fontIdx : -1;
    if (isNeutral && current >= 0 && fonts[current].font.hasGlyphForCodePoint(cp)) {
      idx = current;
    } else {
      idx = fonts.findIndex(
        (f) => rangeCovers(f.face.range, cp) && f.font.hasGlyphForCodePoint(cp)
      );
      if (idx < 0) idx = fonts.findIndex((f) => f.font.hasGlyphForCodePoint(cp));
    }
    if (idx < 0) {
      if (!missing.includes(ch)) missing.push(ch);
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && last.fontIdx === idx) last.text += ch;
    else runs.push({ fontIdx: idx, text: ch });
  }
  if (runs.length === 0) {
    throw new Error(`None of the characters can be rendered by the font(s): ${[...opts.text].join(" ")}`);
  }

  const primary = fonts[runs[0].fontIdx].font;
  const ascent = (primary.ascent / primary.unitsPerEm) * size;
  const descent = (Math.abs(primary.descent) / primary.unitsPerEm) * size;
  const baselineY = opts.y ?? ascent;
  const originX = opts.x ?? 0;
  const spacing = opts.letterSpacing ?? 0;

  const parts: string[] = [];
  let pen = originX;
  let glyphCount = 0;
  for (const run of runs) {
    const font = fonts[run.fontIdx].font;
    const s = size / font.unitsPerEm;
    const layout = font.layout(run.text);
    for (let i = 0; i < layout.glyphs.length; i++) {
      const glyph = layout.glyphs[i];
      const pos = layout.positions[i];
      const gx = pen + pos.xOffset * s;
      const gy = baselineY - pos.yOffset * s;
      glyphCount++;
      const pt = (x: number, y: number) => `${round(gx + x * s, precision)} ${round(gy - y * s, precision)}`;
      const cmds = glyph.path.commands;
      for (const c of cmds) {
        const a = c.args as number[];
        if (c.command === "moveTo") parts.push(`M${pt(a[0], a[1])}`);
        else if (c.command === "lineTo") parts.push(`L${pt(a[0], a[1])}`);
        else if (c.command === "quadraticCurveTo") parts.push(`Q${pt(a[0], a[1])} ${pt(a[2], a[3])}`);
        else if (c.command === "bezierCurveTo") {
          parts.push(`C${pt(a[0], a[1])} ${pt(a[2], a[3])} ${pt(a[4], a[5])}`);
        } else if (c.command === "closePath") parts.push("Z");
      }
      pen += pos.xAdvance * s + spacing;
    }
  }

  const d = parts.join("");
  const width = pen - originX;
  const height = ascent + descent;
  const fill = opts.fill ?? "#000";
  const w = round(width, precision);
  const h = round(height, precision);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<path fill="${fill}" d="${d}"/></svg>\n`;

  return {
    d,
    width,
    height,
    ascent,
    descent,
    baselineY,
    glyphCount,
    missing,
    fontFiles: [...new Set(runs.map((r) => fonts[r.fontIdx].face.file))],
    svg,
  };
}
