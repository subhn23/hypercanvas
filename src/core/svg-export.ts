import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { optimizeSvgString } from "./svgopt.js";
import { type ArtboardInfo, DEFAULT_VIEWPORT, loadProjectConfig, parseArtboardsFromHtml, stripHtmlComments } from "./project.js";

export type SvgExportMode = "auto" | "native" | "foreignobject";

export interface SvgExportOptions {
  projectDir: string;
  /** Output file; with `all`, an output directory. */
  outPath: string;
  artboardId?: string;
  all?: boolean;
  /**
   * native: extract the artboard's inline <svg> (editable in Inkscape/Illustrator).
   * foreignobject: wrap the HTML (renders in browsers; NOT editable in vector editors).
   * auto (default): native when the artboard is just an <svg>, otherwise foreignobject.
   */
  mode?: SvgExportMode;
  /** Run SVGO on native exports (default true). */
  optimize?: boolean;
  onWarning?: (message: string) => void;
}

export interface SvgExportFile {
  artboard: string;
  file: string;
  mode: "native" | "foreignobject";
  bytes: number;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

function toDataUri(file: string): string | null {
  const mime = MIME[path.extname(file).toLowerCase()];
  if (!mime || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
}

/** Inline local url(...) assets and @imports of one CSS file/string. */
function inlineCss(css: string, baseDir: string, projectDir: string, warn: (m: string) => void, seen = new Set<string>()): string {
  let out = css.replace(
    /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|"([^"]*)"|'([^']*)')\s*[^;]*;/gi,
    (_m, a, b, c, d, e) => {
      const ref = (a ?? b ?? c ?? d ?? e ?? "").split(/[?#]/)[0];
      if (!ref || /^(?:https?:)?\/\//i.test(ref)) {
        warn(`Skipped external CSS @import: ${ref}`);
        return "";
      }
      const file = path.resolve(baseDir, ref);
      if (seen.has(file) || !fs.existsSync(file)) return "";
      seen.add(file);
      return inlineCss(fs.readFileSync(file, "utf-8"), path.dirname(file), projectDir, warn, seen);
    }
  );
  out = out.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi, (m, a, b, c) => {
    const ref = (a ?? b ?? c ?? "").trim();
    if (!ref || ref.startsWith("data:") || ref.startsWith("#")) return m;
    if (/^(?:https?:)?\/\//i.test(ref)) {
      warn(`External asset not embedded: ${ref}`);
      return m;
    }
    const uri = toDataUri(path.resolve(baseDir, ref.split(/[?#]/)[0]));
    if (!uri) {
      warn(`Could not embed CSS asset: ${ref}`);
      return m;
    }
    return `url("${uri}")`;
  });
  return out;
}

/** All of the page's CSS (linked local files + <style> blocks, in order) with assets inlined. */
function collectCss(html: string, projectDir: string, warn: (m: string) => void): string {
  const parts: string[] = [];
  const re = /<link\b[^>]*>|<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[0].toLowerCase().startsWith("<style")) {
      parts.push(inlineCss(m[1], projectDir, projectDir, warn));
    } else if (/rel\s*=\s*["']?stylesheet/i.test(m[0])) {
      const href = m[0].match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const ref = (href?.[1] ?? href?.[2] ?? "").split(/[?#]/)[0];
      if (!ref) continue;
      if (/^(?:https?:)?\/\//i.test(ref)) {
        warn(`External stylesheet not embedded: ${ref}`);
        continue;
      }
      const file = path.resolve(projectDir, ref);
      if (fs.existsSync(file)) {
        parts.push(inlineCss(fs.readFileSync(file, "utf-8"), path.dirname(file), projectDir, warn));
      } else {
        warn(`Stylesheet not found: ${ref}`);
      }
    }
  }
  return parts.join("\n");
}

/** Make html/body/:root rules apply to the export wrapper instead. */
function retargetRootSelectors(css: string): string {
  return css.replace(/(^|[\s,}])(html|body|:root)(?=\s*[,{])/gi, "$1.hc-export");
}

function stripFontFaces(css: string): string {
  return css.replace(/@font-face\s*{[^}]*}/gi, "");
}

interface PageExtract {
  mode: "native" | "foreignobject";
  /** Serialized XML of either the <svg> (native) or the artboard (foreignobject). */
  xml: string;
  width: number;
  height: number;
  background: string | null;
  /** native: where the inline svg sits inside the artboard. */
  box: { x: number; y: number; width: number; height: number } | null;
  hasText: boolean;
  /** Inherited text styles from <body> for foreignobject wrappers. */
  inherited: string;
  nativeBlocker: string | null;
}

function extractArtboard(args: { index: number; id: string }): PageExtract {
  const all = Array.from(document.querySelectorAll(".artboard"));
  const ab =
    all.find((el) => el.getAttribute("data-artboard") === args.id || el.getAttribute("id") === args.id) ??
    all[args.index];
  if (!ab) throw new Error(`Artboard "${args.id}" not found in DOM.`);
  const abRect = ab.getBoundingClientRect();
  const cs = getComputedStyle(ab);

  const absolutize = (root: Element) => {
    const all2 = [root, ...Array.from(root.querySelectorAll("*"))];
    for (const el of all2) {
      for (const attr of ["src", "href", "xlink:href"]) {
        const v = el.getAttribute(attr);
        if (!v || v.startsWith("#") || v.startsWith("data:") || /^[a-z][a-z0-9+.-]*:/i.test(v)) continue;
        if (el.tagName.toLowerCase() === "a") continue;
        try {
          el.setAttribute(attr, new URL(v, document.baseURI).href);
        } catch {
          /* leave as is */
        }
      }
      const style = el.getAttribute("style");
      if (style && /url\(/i.test(style)) {
        el.setAttribute(
          "style",
          style.replace(/url\(\s*(["']?)([^)"']+)\1\s*\)/gi, (m, q, u) => {
            if (u.startsWith("data:") || u.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(u)) return m;
            try {
              return `url("${new URL(u, document.baseURI).href}")`;
            } catch {
              return m;
            }
          })
        );
      }
    }
  };

  const serialize = (el: Element) => new XMLSerializer().serializeToString(el);

  const visibleKids = Array.from(ab.children).filter((c) => {
    const s = getComputedStyle(c);
    return s.display !== "none";
  });
  const loneSvg =
    visibleKids.length === 1 && visibleKids[0].tagName.toLowerCase() === "svg" ? visibleKids[0] : null;
  const hasOwnText = Array.from(ab.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
  const borders = ["Top", "Right", "Bottom", "Left"].some(
    (side) => parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0
  );

  let blocker: string | null = null;
  if (!loneSvg) blocker = "the artboard contains more than a single inline <svg>";
  else if (hasOwnText) blocker = "the artboard has text outside the <svg>";
  else if (cs.backgroundImage !== "none") blocker = "the artboard has a CSS background image/gradient";
  else if (borders) blocker = "the artboard has a border";
  else if (parseFloat(cs.borderTopLeftRadius) > 0) blocker = "the artboard has rounded corners";

  const bg = cs.backgroundColor;
  const hasBg = bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
  const bodyCs = getComputedStyle(document.body);
  const inherited = [
    `font-family:${bodyCs.fontFamily}`,
    `font-size:${bodyCs.fontSize}`,
    `font-weight:${bodyCs.fontWeight}`,
    `line-height:${bodyCs.lineHeight}`,
    `color:${bodyCs.color}`,
    `letter-spacing:${bodyCs.letterSpacing}`,
  ].join(";");

  if (loneSvg && !blocker) {
    const clone = loneSvg.cloneNode(true) as Element;
    absolutize(clone);
    const r = loneSvg.getBoundingClientRect();
    const box = { x: r.left - abRect.left, y: r.top - abRect.top, width: r.width, height: r.height };
    if (!clone.getAttribute("viewBox")) {
      const w = parseFloat(clone.getAttribute("width") ?? "") || r.width;
      const h = parseFloat(clone.getAttribute("height") ?? "") || r.height;
      clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
    if (!clone.getAttribute("xmlns")) clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.removeAttribute("class");
    return {
      mode: "native",
      xml: serialize(clone),
      width: abRect.width,
      height: abRect.height,
      background: hasBg ? bg : null,
      box,
      hasText: clone.querySelector("text") !== null,
      inherited,
      nativeBlocker: null,
    };
  }

  const clone = ab.cloneNode(true) as Element;
  absolutize(clone);
  return {
    mode: "foreignobject",
    xml: serialize(clone),
    width: abRect.width,
    height: abRect.height,
    background: null,
    box: null,
    hasText: true,
    inherited,
    nativeBlocker: blocker,
  };
}

function embedAbsoluteAssets(xml: string, projectDir: string, warn: (m: string) => void): string {
  const rootUrl = pathToFileURL(projectDir).href;
  const seen = new Set<string>();
  // Stop at real or XML-escaped quotes (style="…url(&quot;file://…&quot;)…").
  return xml.replace(/file:\/\/(?:(?!&quot;|&apos;|&#39;)[^"')\s<])+/g, (m) => {
    if (!m.startsWith(rootUrl)) return m;
    const clean = m.replace(/&amp;/g, "&").split(/[?#]/)[0];
    const file = decodeURI(clean.replace(/^file:\/\//, ""));
    const uri = toDataUri(file);
    if (!uri) {
      if (!seen.has(file)) warn(`Could not embed asset: ${path.relative(projectDir, file)}`);
      seen.add(file);
      return m;
    }
    return uri;
  });
}

const round = (n: number) => String(Number(n.toFixed(3)));

export async function exportSvg(opts: SvgExportOptions): Promise<SvgExportFile[]> {
  const config = loadProjectConfig(opts.projectDir);
  const entryPath = path.join(opts.projectDir, config.entry);
  if (!fs.existsSync(entryPath)) throw new Error(`Entry file not found: ${entryPath}`);
  const warn = opts.onWarning ?? (() => {});
  const html = fs.readFileSync(entryPath, "utf-8");
  const artboards = parseArtboardsFromHtml(html);
  const targets: ArtboardInfo[] = opts.artboardId ? artboards.filter((a) => a.id === opts.artboardId) : artboards;
  if (targets.length === 0) {
    throw new Error(opts.artboardId ? `Artboard "${opts.artboardId}" not found.` : `No .artboard elements found in ${config.entry}.`);
  }
  const mode = opts.mode ?? "auto";
  if (!["auto", "native", "foreignobject"].includes(mode)) throw new Error(`Invalid SVG mode: ${mode}`);

  const resolvedOut = path.resolve(opts.outPath);
  const outDir = opts.all || targets.length > 1 ? (opts.all ? resolvedOut : path.dirname(resolvedOut)) : path.dirname(resolvedOut);
  fs.mkdirSync(outDir, { recursive: true });

  const css = collectCss(stripHtmlComments(html), opts.projectDir, warn);
  const browser = await chromium.launch({ headless: true });
  const files: SvgExportFile[] = [];
  try {
    const context = await browser.newContext({
      viewport: { ...DEFAULT_VIEWPORT },
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);

    for (const ab of targets) {
      const index = artboards.indexOf(ab);
      const ex = (await page.evaluate(extractArtboard, { index, id: ab.id })) as PageExtract;
      let useMode: "native" | "foreignobject" = ex.mode;
      if (mode === "native" && ex.mode !== "native") {
        throw new Error(`Artboard "${ab.id}" cannot be exported as native SVG: ${ex.nativeBlocker}. Use the foreignobject mode instead, or build the artboard as a single inline <svg>.`);
      }
      if (mode === "foreignobject") useMode = "foreignobject";
      const w = round(ex.width);
      const h = round(ex.height);

      let svg: string;
      if (useMode === "native" && ex.mode === "native" && ex.box) {
        const needsFonts = ex.hasText;
        const styleCss = retargetRootSelectors(needsFonts ? css : stripFontFaces(css));
        const sameBox =
          Math.abs(ex.box.x) < 0.5 && Math.abs(ex.box.y) < 0.5 &&
          Math.abs(ex.box.width - ex.width) < 0.5 && Math.abs(ex.box.height - ex.height) < 0.5;
        let inner = ex.xml;
        if (sameBox && !ex.background) {
          inner = inner
            .replace(/^<svg\b([^>]*)>/, (_m, attrs: string) => {
              const cleaned = attrs.replace(/\s(?:width|height|style)\s*=\s*("[^"]*"|'[^']*')/g, "");
              return `<svg${cleaned} width="${w}" height="${h}">`;
            })
            .replace(/^(<svg\b[^>]*>)/, `$1<style>${styleCss}</style>`);
          svg = inner;
        } else {
          const nested = inner.replace(/^<svg\b([^>]*)>/, (_m, attrs: string) => {
            const cleaned = attrs.replace(/\s(?:x|y|width|height|style)\s*=\s*("[^"]*"|'[^']*')/g, "");
            return `<svg${cleaned} x="${round(ex.box!.x)}" y="${round(ex.box!.y)}" width="${round(ex.box!.width)}" height="${round(ex.box!.height)}">`;
          });
          svg =
            `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
            `<style>${styleCss}</style>` +
            (ex.background ? `<rect width="${w}" height="${h}" fill="${ex.background}"/>` : "") +
            nested +
            `</svg>`;
        }
        svg = embedAbsoluteAssets(svg, opts.projectDir, warn);
        if (opts.optimize !== false) {
          try {
            svg = optimizeSvgString(svg, { precision: 3 });
          } catch {
            /* keep unoptimized */
          }
        }
      } else {
        warn(
          `Artboard "${ab.id}" exported with <foreignObject>: it renders in browsers but is not editable in Inkscape/Illustrator` +
            (ex.nativeBlocker ? ` (${ex.nativeBlocker})` : "") +
            `. Use \`outline-text\` and inline <svg> shapes for a fully vector artboard.`
        );
        const styleCss = retargetRootSelectors(css);
        const body =
          `<div xmlns="http://www.w3.org/1999/xhtml" class="hc-export" style="width:${w}px;height:${h}px;margin:0;padding:0;overflow:hidden;position:relative;${ex.inherited}">` +
          `<style>.hc-export > .artboard{margin:0 !important;}</style>` +
          ex.xml +
          `</div>`;
        svg =
          `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
          `<style>${styleCss}</style>` +
          `<foreignObject x="0" y="0" width="${w}" height="${h}">${body}</foreignObject></svg>`;
        svg = embedAbsoluteAssets(svg, opts.projectDir, warn);
        useMode = "foreignobject";
      }

      const safe = config.name.replace(/[^A-Za-z0-9._-]+/g, "-");
      const file = opts.all
        ? path.join(outDir, `${safe}-${ab.id}.svg`)
        : targets.length === 1
          ? resolvedOut
          : path.join(outDir, `${path.basename(resolvedOut, path.extname(resolvedOut))}-${ab.id}.svg`);
      const text = (svg.startsWith("<?xml") ? svg : svg) + "\n";
      fs.writeFileSync(file, text);
      files.push({ artboard: ab.id, file, mode: useMode, bytes: Buffer.byteLength(text) });
    }
  } finally {
    await browser.close();
  }
  return files;
}
