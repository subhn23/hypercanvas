import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import {
  type ArtboardInfo,
  type PreflightConfig,
  loadProjectConfig,
  parseArtboardsFromHtml,
} from "./project.js";

export type PreflightRule =
  | "image-dpi"
  | "image-broken"
  | "font-missing"
  | "font-load-error"
  | "font-devanagari"
  | "contrast"
  | "overflow"
  | "text-clipped"
  | "safe-area";

export interface PreflightIssue {
  level: "error" | "warning";
  rule: PreflightRule;
  artboard: string;
  message: string;
  selector?: string;
}

export interface ImageReport {
  artboard: string;
  selector: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  /** Natural pixels per CSS pixel. 1 = pixel-exact at 1x. */
  pixelRatio: number;
  /** Effective DPI assuming 96 CSS px per inch. */
  effectiveDpi: number;
}

export interface PreflightReport {
  ok: boolean;
  artboards: ArtboardInfo[];
  issues: PreflightIssue[];
  images: ImageReport[];
  summary: { errors: number; warnings: number; byRule: Record<string, number> };
}

export interface PreflightOptions {
  projectDir: string;
  /** Output scale to check images against. Defaults to project defaultScale or 1. */
  scale?: number;
}

interface PageSettings {
  index: number;
  id: string;
  scale: number;
  minDpi: number | null;
  safeMargin: number;
  minContrast: number;
}

interface PageResult {
  issues: Omit<PreflightIssue, "artboard">[];
  images: Omit<ImageReport, "artboard">[];
}

const MAX_PER_RULE = 15;

export async function runPreflight(opts: PreflightOptions): Promise<PreflightReport> {
  const config = loadProjectConfig(opts.projectDir);
  const entryPath = path.join(opts.projectDir, config.entry);
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Entry file not found: ${entryPath}`);
  }
  const artboards = parseArtboardsFromHtml(fs.readFileSync(entryPath, "utf-8"));
  if (artboards.length === 0) {
    throw new Error(`No .artboard elements found in ${config.entry}.`);
  }

  const scale = opts.scale ?? config.defaultScale ?? 1;
  const pf: PreflightConfig = config.preflight ?? {};

  const browser = await chromium.launch({ headless: true });
  const issues: PreflightIssue[] = [];
  const images: ImageReport[] = [];
  try {
    const maxWidth = Math.max(...artboards.map((a) => a.width), 1);
    const maxHeight = Math.max(...artboards.map((a) => a.height), 1);
    const context = await browser.newContext({
      viewport: { width: maxWidth, height: maxHeight },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);

    for (const e of await collectFontFaceErrors(page)) {
      issues.push({ level: "error", rule: "font-load-error", artboard: "(project)", message: e });
    }

    for (let i = 0; i < artboards.length; i++) {
      const ab = artboards[i];
      const settings: PageSettings = {
        index: i,
        id: ab.id,
        scale,
        minDpi: pf.minDpi ?? null,
        safeMargin: pf.safeMargin ?? 16,
        minContrast: pf.minContrast ?? 4.5,
      };
      const result = (await page.evaluate(analyzeArtboard, settings)) as PageResult;
      for (const issue of capPerRule(result.issues)) {
        issues.push({ ...issue, artboard: ab.id });
      }
      for (const img of result.images) images.push({ ...img, artboard: ab.id });
    }
  } finally {
    await browser.close();
  }

  const byRule: Record<string, number> = {};
  for (const i of issues) byRule[i.rule] = (byRule[i.rule] ?? 0) + 1;
  const errors = issues.filter((i) => i.level === "error").length;
  return {
    ok: errors === 0,
    artboards,
    issues,
    images,
    summary: { errors, warnings: issues.length - errors, byRule },
  };
}

function capPerRule(issues: Omit<PreflightIssue, "artboard">[]): Omit<PreflightIssue, "artboard">[] {
  const counts = new Map<string, number>();
  const out: Omit<PreflightIssue, "artboard">[] = [];
  const overflow = new Map<string, Omit<PreflightIssue, "artboard">>();
  for (const issue of issues) {
    const n = (counts.get(issue.rule) ?? 0) + 1;
    counts.set(issue.rule, n);
    if (n <= MAX_PER_RULE) {
      out.push(issue);
    } else {
      overflow.set(issue.rule, issue);
    }
  }
  for (const [rule, first] of overflow) {
    out.push({
      level: first.level,
      rule: rule as PreflightRule,
      message: `…and ${(counts.get(rule) ?? 0) - MAX_PER_RULE} more "${rule}" issues in this artboard.`,
    });
  }
  return out;
}

async function collectFontFaceErrors(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    document.fonts.forEach((face) => {
      if (face.status === "error") {
        const family = face.family.replace(/^["']|["']$/g, "");
        const key = `${family}|${face.weight}|${face.style}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(
          `Font "${family}" (weight ${face.weight}, ${face.style}) is declared but its file failed to load.`
        );
      }
    });
    return out;
  });
}

/**
 * Runs inside the page (serialized by Playwright) - must be fully self-contained.
 */
async function analyzeArtboard(s: PageSettings): Promise<PageResult> {
  const issues: PageResult["issues"] = [];
  const images: PageResult["images"] = [];

  const all = Array.from(document.querySelectorAll(".artboard"));
  const ab =
    all.find((el) => el.getAttribute("data-artboard") === s.id || el.getAttribute("id") === s.id) ??
    all[s.index];
  if (!ab) return { issues, images };
  const abRect = ab.getBoundingClientRect();

  const GENERIC = new Set([
    "serif",
    "sans-serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-serif",
    "ui-sans-serif",
    "ui-monospace",
    "ui-rounded",
    "emoji",
    "math",
    "fangsong",
    "-apple-system",
    "blinkmacsystemfont",
  ]);

  const selectorOf = (e: Element): string => {
    let sel = e.tagName.toLowerCase();
    if (e.id) sel += `#${e.id}`;
    else if (typeof e.className === "string" && e.className.trim()) {
      sel += `.${e.className.trim().split(/\s+/)[0]}`;
    }
    const text = (e.textContent ?? "").trim().replace(/\s+/g, " ");
    if (text && e.children.length === 0) sel += ` "${text.slice(0, 24)}${text.length > 24 ? "…" : ""}"`;
    return sel;
  };

  const isVisible = (e: Element): boolean => {
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const elements = [ab, ...Array.from(ab.querySelectorAll("*"))].filter(isVisible);
  const hasOwnText = (e: Element): boolean =>
    Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
  const textElements = elements.filter(hasOwnText);

  // ---------- images ----------
  const cssPerNatural = (
    nw: number,
    nh: number,
    bw: number,
    bh: number,
    mode: string
  ): number => {
    if (mode === "cover") return Math.max(bw / nw, bh / nh);
    if (mode === "contain" || mode === "scale-down") return Math.min(bw / nw, bh / nh);
    if (mode === "none") return 1;
    return bw / nw; // fill / default
  };
  const reportImage = (e: Element, src: string, nw: number, nh: number, scaleCss: number) => {
    const ratio = 1 / scaleCss;
    const dpi = ratio * 96;
    const sel = selectorOf(e);
    const shortSrc = src.startsWith("data:") ? "data:…" : src.split("/").slice(-2).join("/");
    images.push({
      selector: sel,
      src: shortSrc,
      naturalWidth: nw,
      naturalHeight: nh,
      renderedWidth: Math.round(nw * scaleCss),
      renderedHeight: Math.round(nh * scaleCss),
      pixelRatio: Math.round(ratio * 100) / 100,
      effectiveDpi: Math.round(dpi),
    });
    if (ratio < s.scale * 0.999) {
      issues.push({
        level: "warning",
        rule: "image-dpi",
        selector: sel,
        message: `Image ${shortSrc} (${nw}×${nh}px) is displayed at ${Math.round(nw * scaleCss)}×${Math.round(nh * scaleCss)} CSS px, so it will be upscaled at ${s.scale}x output (${Math.round(dpi)} effective DPI).`,
      });
    } else if (s.minDpi !== null && dpi < s.minDpi) {
      issues.push({
        level: "warning",
        rule: "image-dpi",
        selector: sel,
        message: `Image ${shortSrc} is ${Math.round(dpi)} effective DPI, below the minimum of ${s.minDpi}.`,
      });
    }
  };

  for (const e of elements) {
    if (e.tagName !== "IMG") continue;
    const img = e as HTMLImageElement;
    const src = img.currentSrc || img.src;
    if (!img.complete || img.naturalWidth === 0) {
      issues.push({
        level: "error",
        rule: "image-broken",
        selector: selectorOf(e),
        message: `Image failed to load: ${src}`,
      });
      continue;
    }
    if (/\.svg(?:[?#]|$)/i.test(src) || src.startsWith("data:image/svg")) continue; // vector
    const r = img.getBoundingClientRect();
    const mode = getComputedStyle(img).objectFit;
    reportImage(
      e,
      src,
      img.naturalWidth,
      img.naturalHeight,
      cssPerNatural(img.naturalWidth, img.naturalHeight, r.width, r.height, mode)
    );
  }

  const loadImage = (url: string): Promise<HTMLImageElement | null> =>
    new Promise((resolve) => {
      const im = new Image();
      const timer = setTimeout(() => resolve(null), 5000);
      im.onload = () => {
        clearTimeout(timer);
        resolve(im);
      };
      im.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      im.src = url;
    });

  for (const e of elements) {
    const cs = getComputedStyle(e);
    const urls = Array.from(cs.backgroundImage.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)).map(
      (m) => m[1]
    );
    if (urls.length === 0) continue;
    const r = e.getBoundingClientRect();
    const sizes = cs.backgroundSize.split(",").map((x) => x.trim());
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      if (/\.svg(?:[?#]|$)/i.test(url) || url.startsWith("data:image/svg")) continue;
      const im = await loadImage(url);
      if (!im) {
        issues.push({
          level: "error",
          rule: "image-broken",
          selector: selectorOf(e),
          message: `Background image failed to load: ${url}`,
        });
        continue;
      }
      const nw = im.naturalWidth;
      const nh = im.naturalHeight;
      const size = sizes[i] ?? sizes[0] ?? "auto";
      let scaleCss: number;
      if (size === "cover") scaleCss = Math.max(r.width / nw, r.height / nh);
      else if (size === "contain") scaleCss = Math.min(r.width / nw, r.height / nh);
      else {
        const first = size.split(/\s+/)[0];
        if (first.endsWith("%")) scaleCss = ((parseFloat(first) / 100) * r.width) / nw;
        else if (first.endsWith("px")) scaleCss = parseFloat(first) / nw;
        else scaleCss = 1;
      }
      reportImage(e, url, nw, nh, scaleCss);
    }
  }

  // ---------- fonts ----------
  const declared: { family: string; status: string; range: string }[] = [];
  document.fonts.forEach((f) =>
    declared.push({
      family: f.family.replace(/^["']|["']$/g, "").toLowerCase(),
      status: f.status,
      range: f.unicodeRange || "U+0-10FFFF",
    })
  );
  const declaredFamilies = new Set(declared.map((d) => d.family));

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const sample = "mmmmmmmmmmlliWWW0123";
  const measure = (font: string): number => {
    if (!ctx) return 0;
    ctx.font = font;
    return ctx.measureText(sample).width;
  };
  const installedCache = new Map<string, boolean>();
  const isInstalled = (family: string): boolean => {
    const key = family.toLowerCase();
    if (declaredFamilies.has(key)) return true;
    const hit = installedCache.get(key);
    if (hit !== undefined) return hit;
    const q = `"${family.replace(/"/g, "")}"`;
    const result =
      measure(`72px ${q}, monospace`) !== measure("72px monospace") ||
      measure(`72px ${q}, serif`) !== measure("72px serif");
    installedCache.set(key, result);
    return result;
  };

  const rangeCovers = (range: string, cp: number): boolean =>
    range.split(",").some((token) => {
      const t = token.trim().replace(/^U\+/i, "");
      if (t.includes("?")) {
        const lo = parseInt(t.replace(/\?/g, "0"), 16);
        const hi = parseInt(t.replace(/\?/g, "F"), 16);
        return cp >= lo && cp <= hi;
      }
      const [a, b] = t.split("-");
      const lo = parseInt(a, 16);
      const hi = b ? parseInt(b, 16) : lo;
      return cp >= lo && cp <= hi;
    });

  const reportedFonts = new Set<string>();
  const reportedDeva = new Set<string>();
  for (const e of textElements) {
    const cs = getComputedStyle(e);
    const families = cs.fontFamily
      .split(",")
      .map((f) => f.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    const first = families[0];
    if (first && !GENERIC.has(first.toLowerCase()) && !isInstalled(first)) {
      const key = first.toLowerCase();
      if (!reportedFonts.has(key)) {
        reportedFonts.add(key);
        issues.push({
          level: "warning",
          rule: "font-missing",
          selector: selectorOf(e),
          message: `Font "${first}" is not declared with @font-face and not installed; text falls back to "${families[1] ?? "the default font"}". Run \`hypercanvas fonts add "${first}"\`.`,
        });
      }
    }

    const ownText = Array.from(e.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? "")
      .join("");
    if (/[ऀ-ॿ]/.test(ownText)) {
      const covered = families.some((fam) =>
        declared.some(
          (d) =>
            d.family === fam.toLowerCase() &&
            d.status !== "error" &&
            rangeCovers(d.range, 0x0915)
        )
      );
      const stackKey = families.join("|");
      if (!covered && !reportedDeva.has(stackKey)) {
        reportedDeva.add(stackKey);
        issues.push({
          level: "warning",
          rule: "font-devanagari",
          selector: selectorOf(e),
          message: `Devanagari text uses font stack "${cs.fontFamily}" but no declared font covers Devanagari; it relies on system fallback fonts. Run \`hypercanvas fonts add "Mukta"\` (or "Noto Sans Devanagari").`,
        });
      }
    }
  }

  // ---------- contrast ----------
  const toRgba = (color: string): [number, number, number, number] => {
    if (!ctx) return [0, 0, 0, 255];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  };
  const over = (
    top: [number, number, number, number],
    bottom: [number, number, number]
  ): [number, number, number] => {
    const a = top[3] / 255;
    return [
      top[0] * a + bottom[0] * (1 - a),
      top[1] * a + bottom[1] * (1 - a),
      top[2] * a + bottom[2] * (1 - a),
    ];
  };
  const luminance = (c: [number, number, number]): number => {
    const f = (v: number) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const backgroundOf = (e: Element): [number, number, number] | null => {
    const layers: [number, number, number, number][] = [];
    let node: Element | null = e;
    while (node) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage !== "none") return null; // gradient/image: unknown
      const bg = toRgba(cs.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 255) break;
      node = node.parentElement;
    }
    let base: [number, number, number] = [255, 255, 255];
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };

  for (const e of textElements) {
    const cs = getComputedStyle(e);
    if (cs.backgroundClip === "text" || (cs as CSSStyleDeclaration & { webkitBackgroundClip?: string }).webkitBackgroundClip === "text") {
      continue;
    }
    const bg = backgroundOf(e);
    if (!bg) continue;
    const fgRaw = toRgba(cs.color);
    let opacity = 1;
    for (let n: Element | null = e; n; n = n.parentElement) {
      opacity *= parseFloat(getComputedStyle(n).opacity || "1");
    }
    const fgWithOpacity: [number, number, number, number] = [
      fgRaw[0],
      fgRaw[1],
      fgRaw[2],
      fgRaw[3] * opacity,
    ];
    const fg = over(fgWithOpacity, bg);
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const needed = large ? Math.min(3, s.minContrast) : s.minContrast;
    if (ratio < needed) {
      issues.push({
        level: "warning",
        rule: "contrast",
        selector: selectorOf(e),
        message: `Low contrast ${ratio.toFixed(2)}:1 (needs ${needed}:1 for ${large ? "large" : "normal"} text): ${cs.color} on rgb(${bg.map(Math.round).join(", ")}).`,
      });
    }
  }

  // ---------- overflow & clipping ----------
  const overflowing = new Set<Element>();
  for (const e of elements) {
    if (e === ab) continue;
    const r = e.getBoundingClientRect();
    const out =
      r.left < abRect.left - 1 ||
      r.top < abRect.top - 1 ||
      r.right > abRect.right + 1 ||
      r.bottom > abRect.bottom + 1;
    if (!out) continue;
    overflowing.add(e);
    if (e.parentElement && overflowing.has(e.parentElement)) continue;
    const sides: string[] = [];
    if (r.left < abRect.left - 1) sides.push(`left by ${Math.round(abRect.left - r.left)}px`);
    if (r.top < abRect.top - 1) sides.push(`top by ${Math.round(abRect.top - r.top)}px`);
    if (r.right > abRect.right + 1) sides.push(`right by ${Math.round(r.right - abRect.right)}px`);
    if (r.bottom > abRect.bottom + 1) sides.push(`bottom by ${Math.round(r.bottom - abRect.bottom)}px`);
    issues.push({
      level: "warning",
      rule: "overflow",
      selector: selectorOf(e),
      message: `Extends beyond the artboard (${sides.join(", ")}); the overflow is cropped in output.`,
    });
  }

  for (const e of elements) {
    const cs = getComputedStyle(e);
    const clipsX = cs.overflowX !== "visible";
    const clipsY = cs.overflowY !== "visible";
    if (!(clipsX || clipsY)) continue;
    const he = e as HTMLElement;
    const xClipped = clipsX && he.scrollWidth > he.clientWidth + 1;
    const yClipped = clipsY && he.scrollHeight > he.clientHeight + 1;
    if ((xClipped || yClipped) && e !== ab && (hasOwnText(e) || e.textContent?.trim())) {
      issues.push({
        level: "warning",
        rule: "text-clipped",
        selector: selectorOf(e),
        message: `Content is clipped by overflow: ${he.scrollWidth}×${he.scrollHeight}px of content in a ${he.clientWidth}×${he.clientHeight}px box.`,
      });
    }
  }

  // ---------- safe area ----------
  if (s.safeMargin > 0) {
    for (const e of textElements) {
      const range = document.createRange();
      range.selectNodeContents(e);
      const r = range.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const left = r.left - abRect.left;
      const top = r.top - abRect.top;
      const right = abRect.right - r.right;
      const bottom = abRect.bottom - r.bottom;
      if (left < 0 || top < 0 || right < 0 || bottom < 0) continue; // reported as overflow
      const near: string[] = [];
      if (left < s.safeMargin) near.push(`left ${Math.round(left)}px`);
      if (top < s.safeMargin) near.push(`top ${Math.round(top)}px`);
      if (right < s.safeMargin) near.push(`right ${Math.round(right)}px`);
      if (bottom < s.safeMargin) near.push(`bottom ${Math.round(bottom)}px`);
      if (near.length) {
        issues.push({
          level: "warning",
          rule: "safe-area",
          selector: selectorOf(e),
          message: `Text is within the ${s.safeMargin}px safe margin (${near.join(", ")} from the edge).`,
        });
      }
    }
  }

  return { issues, images };
}
