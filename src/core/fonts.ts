import fs from "node:fs";
import path from "node:path";
import { loadProjectConfig } from "./project.js";

export interface AddFontOptions {
  projectDir: string;
  family: string;
  weights?: number[];
  italic?: boolean;
}

export interface AddFontResult {
  family: string;
  files: string[];
  cssFile: string;
  linkedInEntry: boolean;
  warnings: string[];
}

const FONTS_DIR = "assets/fonts";
const FONTS_CSS = "fonts.css";

// An older browser UA makes Google Fonts serve one full-coverage TTF per style
// instead of many unicode-range woff2 subsets, which is simpler to bundle locally.
const GOOGLE_FONTS_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_12) AppleWebKit/537.36 Chrome/49.0";

interface FontFaceBlock {
  weight: string;
  style: string;
  unicodeRange?: string;
  subset?: string;
  url: string;
}

function slug(family: string): string {
  return family.replace(/[^A-Za-z0-9]+/g, "");
}

function buildCssUrl(family: string, weights: number[], italic: boolean): string {
  const fam = encodeURIComponent(family).replace(/%20/g, "+");
  const axis = italic
    ? `ital,wght@${weights.map((w) => `0,${w}`).concat(weights.map((w) => `1,${w}`)).join(";")}`
    : `wght@${weights.join(";")}`;
  return `https://fonts.googleapis.com/css2?family=${fam}:${axis}&display=swap`;
}

function parseFontFaces(css: string): FontFaceBlock[] {
  const blocks: FontFaceBlock[] = [];
  const re = /(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*{([^}]*)}/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const body = m[2];
    const url = body.match(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/i)?.[1];
    if (!url) continue;
    blocks.push({
      url,
      subset: m[1],
      weight: body.match(/font-weight:\s*([^;]+);/i)?.[1].trim() ?? "400",
      style: body.match(/font-style:\s*([^;]+);/i)?.[1].trim() ?? "normal",
      unicodeRange: body.match(/unicode-range:\s*([^;]+);/i)?.[1].trim(),
    });
  }
  return blocks;
}

export async function addGoogleFont(opts: AddFontOptions): Promise<AddFontResult> {
  const family = opts.family.trim();
  if (!family) throw new Error("Font family name is required.");
  const weights = [...new Set(opts.weights?.length ? opts.weights : [400, 700])].sort((a, b) => a - b);
  if (weights.some((w) => !Number.isInteger(w) || w < 1 || w > 1000)) {
    throw new Error(`Invalid weights: ${weights.join(", ")}`);
  }

  const res = await fetch(buildCssUrl(family, weights, opts.italic ?? false), {
    headers: { "User-Agent": GOOGLE_FONTS_UA },
  });
  if (!res.ok) {
    throw new Error(
      `Google Fonts returned ${res.status} for "${family}" (weights ${weights.join(",")}). ` +
        `Check the family name and that those weights exist.`
    );
  }
  const faces = parseFontFaces(await res.text());
  if (faces.length === 0) {
    throw new Error(`No font files found for "${family}".`);
  }

  const fontsDir = path.join(opts.projectDir, FONTS_DIR);
  fs.mkdirSync(fontsDir, { recursive: true });

  const files: string[] = [];
  const cssBlocks: string[] = [];
  const used = new Set<string>();

  for (const face of faces) {
    const ext = path.extname(new URL(face.url).pathname) || ".ttf";
    let name = `${slug(family)}-${face.weight}${face.style === "italic" ? "-italic" : ""}${
      face.subset ? `-${face.subset}` : ""
    }`;
    while (used.has(name)) name += "-x";
    used.add(name);
    const fileName = `${name}${ext}`;

    const fontRes = await fetch(face.url);
    if (!fontRes.ok) {
      throw new Error(`Failed to download ${face.url} (${fontRes.status}).`);
    }
    fs.writeFileSync(path.join(fontsDir, fileName), Buffer.from(await fontRes.arrayBuffer()));
    files.push(path.posix.join(FONTS_DIR, fileName));

    const format = ext === ".woff2" ? "woff2" : ext === ".woff" ? "woff" : "truetype";
    cssBlocks.push(
      [
        "@font-face {",
        `  font-family: "${family}";`,
        `  font-style: ${face.style};`,
        `  font-weight: ${face.weight};`,
        "  font-display: block;",
        `  src: url("${FONTS_DIR}/${fileName}") format("${format}");`,
        ...(face.unicodeRange ? [`  unicode-range: ${face.unicodeRange};`] : []),
        "}",
      ].join("\n")
    );
  }

  // Replace any existing @font-face rules for this family, keep the rest.
  const cssPath = path.join(opts.projectDir, FONTS_CSS);
  const existing = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, "utf-8") : "";
  const familyRe = new RegExp(
    `@font-face\\s*{[^}]*font-family:\\s*["']?${family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*;[^}]*}\\s*`,
    "gi"
  );
  const kept = existing.replace(familyRe, "").trim();
  fs.writeFileSync(cssPath, `${kept ? kept + "\n\n" : ""}${cssBlocks.join("\n\n")}\n`);

  const warnings: string[] = [];
  if (opts.italic && !faces.some((f) => f.style === "italic")) {
    warnings.push(
      `No italic styles exist for "${family}"; italic text will be synthesized (slanted) by the browser.`
    );
  }

  return {
    family,
    warnings,
    files,
    cssFile: FONTS_CSS,
    linkedInEntry: linkFontsCss(opts.projectDir),
  };
}

/** Adds <link rel="stylesheet" href="fonts.css"> to the entry HTML if missing. */
function linkFontsCss(projectDir: string): boolean {
  const config = loadProjectConfig(projectDir);
  const entryPath = path.join(projectDir, config.entry);
  if (!fs.existsSync(entryPath)) return false;

  const html = fs.readFileSync(entryPath, "utf-8");
  if (/<link\b[^>]*href\s*=\s*["']fonts\.css["']/i.test(html)) return true;

  const tag = `<link rel="stylesheet" href="${FONTS_CSS}" />`;
  let updated: string;
  if (/<head\b[^>]*>/i.test(html)) {
    updated = html.replace(/<head\b[^>]*>/i, (open) => `${open}\n  ${tag}`);
  } else {
    return false;
  }
  fs.writeFileSync(entryPath, updated);
  return true;
}
