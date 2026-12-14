import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserContext, type CDPSession, type Locator, type Page } from "playwright";
import { launchBrowser, MAX_GPU_SIDE } from "./browser.js";
import { DEFAULT_DPI, setDpi } from "./dpi.js";
import { screenshotInTiles } from "./tiles.js";
import { type OutputFormat, resolvePreset } from "./presets.js";
import { type GridConfig, gridOverlayCss, validateGrid } from "./grid.js";
import { type SvgExportMode, exportSvg } from "./svg-export.js";
import { type ArtboardInfo, DEFAULT_VIEWPORT, loadProjectConfig, parseArtboardsFromHtml } from "./project.js";

export interface RenderOptions {
  projectDir: string;
  /** Output file. With `all`, this is an output directory. */
  outPath: string;
  artboardId?: string;
  format?: OutputFormat;
  /** Output scale. Overrides the preset and project default. */
  scale?: number;
  /** JPEG/WebP quality, 1-100. */
  quality?: number;
  /** Transparent background (PNG/WebP/PDF; not supported for JPEG). */
  transparent?: boolean;
  /** Named preset (built-in or from hypercanvas.json). */
  preset?: string;
  /** Render every artboard into the directory `outPath` as `<project>-<id>.<ext>`. */
  all?: boolean;
  /** SVG output only: native (inline <svg>), foreignobject (HTML wrapper) or auto. */
  svgMode?: SvgExportMode;
  /** PDF only: extend the page by this many CSS px on every side for print bleed. */
  bleed?: number;
  /** PDF only: draw crop marks outside the bleed (adds a slug around the page). */
  cropMarks?: boolean;
  /** PDF only: extend a solid artboard background into the bleed (default true). Images/gradients must overflow the artboard themselves. */
  bleedFill?: boolean;
  /** PDF/PNG/JPEG/WebP: draw a dashed safe-area guide this many px inside the artboard edge (for review proofs; do not use for final output). */
  safeGuide?: number;
  /** Draw a column/baseline grid overlay (proofs only). */
  grid?: GridConfig;
  /** HTML injected at the end of each artboard just before rendering (master pages, page numbers). Receives the artboard id, its 1-based position among the rendered artboards, and the total. */
  overlay?: (info: { id: string; index: number; total: number }) => string;
  onWarning?: (message: string) => void;
}

/** CSS px per mm / pt / in at 96 dpi. */
export function parseLength(value: string | number): number {
  if (typeof value === "number") return value;
  const m = value.trim().match(/^(\d*\.?\d+)\s*(px|mm|cm|in|pt)?$/i);
  if (!m) throw new Error(`Invalid length "${value}" (use e.g. 3mm, 0.125in, 9pt or 12px).`);
  const n = Number(m[1]);
  const unit = (m[2] ?? "px").toLowerCase();
  const factor = { px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72 }[unit] as number;
  return n * factor;
}

const TRANSPARENT_CSS = "html, body { background: transparent !important; }";

interface PageHandle {
  context: BrowserContext;
  page: Page;
  cdp?: CDPSession;
}

export async function renderProject(opts: RenderOptions): Promise<string[]> {
  const config = loadProjectConfig(opts.projectDir);
  const entryPath = path.join(opts.projectDir, config.entry);
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Entry file not found: ${entryPath}`);
  }

  const warn = opts.onWarning ?? (() => {});
  const html = fs.readFileSync(entryPath, "utf-8");
  const artboards = parseArtboardsFromHtml(html);
  const preset = opts.preset ? resolvePreset(config, opts.preset) : undefined;

  // Precedence: explicit option > file extension > preset > png
  const format: OutputFormat =
    opts.format ?? inferFormat(opts.outPath) ?? preset?.format ?? "png";

  if (format === "svg") {
    if (opts.quality !== undefined || opts.transparent || opts.scale !== undefined) {
      warn("quality, transparent and scale are ignored for SVG output (it is resolution-independent).");
    }
    const exported = await exportSvg({
      projectDir: opts.projectDir,
      outPath: opts.outPath,
      artboardId: opts.artboardId,
      all: opts.all,
      mode: opts.svgMode,
      onWarning: warn,
    });
    return exported.map((f) => f.file);
  }

  const quality = opts.quality ?? preset?.quality;
  if (quality !== undefined) {
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
      throw new Error(`Invalid quality: ${quality} (must be an integer from 1 to 100)`);
    }
    if (format === "png" || format === "pdf") {
      warn(`quality is ignored for ${format} output.`);
    }
  }

  const bleed = opts.bleed ?? 0;
  if (!Number.isFinite(bleed) || bleed < 0 || bleed > 200) throw new Error(`Invalid bleed: ${bleed} (use 0-200 CSS px).`);
  if ((bleed > 0 || opts.cropMarks) && format !== "pdf") {
    throw new Error("--bleed and --crop-marks are only supported for PDF output.");
  }
  if (opts.cropMarks && bleed <= 0) throw new Error("--crop-marks needs a --bleed (e.g. --bleed 3mm).");
  if (opts.safeGuide !== undefined && (!Number.isFinite(opts.safeGuide) || opts.safeGuide <= 0)) {
    throw new Error(`Invalid safe guide: ${opts.safeGuide}.`);
  }
  if (opts.grid) validateGrid(opts.grid);
  const slug = opts.cropMarks ? bleed + MARK_LENGTH + MARK_GAP : bleed;

  const transparent = opts.transparent ?? preset?.transparent ?? false;
  if (transparent && format === "jpeg") {
    throw new Error("JPEG does not support transparency; use PNG, WebP or PDF.");
  }

  const targets = opts.artboardId
    ? artboards.filter((a) => a.id === opts.artboardId)
    : artboards;

  if (targets.length === 0) {
    throw new Error(
      opts.artboardId
        ? `Artboard "${opts.artboardId}" not found.`
        : `No .artboard elements found in ${config.entry}.`
    );
  }

  const scaleFor = (ab: ArtboardInfo): number => {
    const scale =
      opts.scale ??
      (preset?.width ? preset.width / ab.width : undefined) ??
      preset?.scale ??
      config.defaultScale ??
      1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error(`Invalid scale factor: ${scale}`);
    }
    return scale;
  };

  if (preset?.width && preset.height && format !== "pdf") {
    for (const ab of targets) {
      const expectedHeight = ab.height * scaleFor(ab);
      if (Math.abs(expectedHeight - preset.height) > 1) {
        warn(
          `Artboard "${ab.id}" (${ab.width}×${ab.height}) does not match the aspect ratio of preset "${opts.preset}" ` +
            `(${preset.width}×${preset.height}); output will be ${preset.width}×${Math.round(expectedHeight)}.`
        );
      }
    }
  }

  const resolvedOut = path.resolve(opts.outPath);
  const outDir = opts.all ? resolvedOut : path.dirname(resolvedOut);
  fs.mkdirSync(outDir, { recursive: true });

  // PNG and JPEG past the GPU limit are tiled; WebP has no tiled path, so it stays on the CPU.
  const oversized = (ab: ArtboardInfo) => Math.max(ab.width, ab.height) * scaleFor(ab) > MAX_GPU_SIDE;
  const gpu = format !== "pdf" && (format !== "webp" || !targets.some(oversized));
  const browser = await launchBrowser({ gpu });
  const outputs: string[] = [];
  const handles = new Map<number, PageHandle>();

  const pageFor = async (scale: number): Promise<PageHandle> => {
    const key = format === "pdf" ? 1 : scale;
    const existing = handles.get(key);
    if (existing) return existing;
    const context = await browser.newContext({ deviceScaleFactor: key, viewport: { ...DEFAULT_VIEWPORT } });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    if (transparent) await page.addStyleTag({ content: TRANSPARENT_CSS });
    const handle: PageHandle = { context, page };
    handles.set(key, handle);
    return handle;
  };

  try {
    for (const ab of targets) {
      const abIndex = artboards.indexOf(ab);
      const scale = scaleFor(ab);
      const handle = await pageFor(scale);
      const { page } = handle;
      const filePath = buildOutputPath({
        resolvedOut,
        outDir,
        ab,
        totalTargets: targets.length,
        format,
        all: opts.all ?? false,
        projectName: config.name,
      });

      if (format === "pdf") {
        await isolateArtboardForPdf(page, ab, abIndex, { bleed, slug, cropMarks: Boolean(opts.cropMarks), bleedFill: opts.bleedFill ?? true, safeGuide: opts.safeGuide, gridCss: opts.grid ? gridOverlayCss(ab.width, opts.grid) : undefined, overlayHtml: opts.overlay?.({ id: ab.id, index: targets.indexOf(ab) + 1, total: targets.length }) });
        await page.pdf({
          path: filePath,
          width: `${ab.width + 2 * slug}px`,
          height: `${ab.height + 2 * slug}px`,
          printBackground: true,
          pageRanges: "1",
        });
      } else if (format === "webp") {
        const cdp = handle.cdp ?? (handle.cdp = await handle.context.newCDPSession(page));
        const locator = await locateArtboard(page, ab, abIndex);
        if (opts.safeGuide) await addSafeGuide(page, locator, opts.safeGuide);
        if (opts.grid) await addGridOverlay(page, locator, gridOverlayCss(ab.width, opts.grid));
        if (opts.overlay) await addOverlayHtml(locator, opts.overlay({ id: ab.id, index: targets.indexOf(ab) + 1, total: targets.length }));
        const box = await locator.boundingBox();
        if (!box || box.width <= 0 || box.height <= 0) {
          throw new Error(`Artboard "${ab.id}" has zero bounding box and cannot be rendered.`);
        }
        if (transparent) {
          await cdp.send("Emulation.setDefaultBackgroundColorOverride", {
            color: { r: 0, g: 0, b: 0, a: 0 },
          });
        }
        const { data } = await cdp.send("Page.captureScreenshot", {
          format: "webp",
          quality: quality ?? 92,
          fromSurface: true,
          captureBeyondViewport: true,
          clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale },
        });
        fs.writeFileSync(filePath, Buffer.from(data, "base64"));
      } else {
        const locator = await locateArtboard(page, ab, abIndex);
        if (opts.safeGuide) await addSafeGuide(page, locator, opts.safeGuide);
        if (opts.grid) await addGridOverlay(page, locator, gridOverlayCss(ab.width, opts.grid));
        if (opts.overlay) await addOverlayHtml(locator, opts.overlay({ id: ab.id, index: targets.indexOf(ab) + 1, total: targets.length }));
        if (oversized(ab)) {
          await screenshotInTiles(page, locator, { path: filePath, type: format, width: ab.width, height: ab.height, scale, quality, transparent });
        } else {
          await locator.screenshot({
            path: filePath,
            type: format,
            ...(format === "jpeg" && quality !== undefined ? { quality } : {}),
            ...(format === "png" && transparent ? { omitBackground: true } : {}),
          });
        }
        setDpi(filePath, format, preset?.dpi ?? DEFAULT_DPI);
      }
      outputs.push(filePath);
    }
  } finally {
    await browser.close();
  }

  return outputs;
}

async function locateArtboard(
  page: Page,
  ab: ArtboardInfo,
  fallbackIndex: number
): Promise<Locator> {
  const escaped = ab.id.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const byId = page.locator(`[data-artboard="${escaped}"], [id="${escaped}"]`).first();
  if ((await byId.count()) > 0) {
    return byId;
  }
  return page.locator(".artboard").nth(fallbackIndex);
}

const MARK_LENGTH = 14;
const MARK_GAP = 4;

const GRID_STYLE = (css: string) =>
  `position:absolute;inset:0;pointer-events:none;z-index:2147483646;background:${css};background-repeat:no-repeat`;

async function addGridOverlay(page: Page, locator: Locator, css: string): Promise<void> {
  await locator.evaluate((el, [style]) => {
    el.querySelector("[data-hc-grid]")?.remove();
    const g = document.createElement("div");
    g.setAttribute("data-hc-grid", "true");
    g.style.cssText = style;
    if (getComputedStyle(el).position === "static") (el as HTMLElement).style.position = "relative";
    el.appendChild(g);
  }, [GRID_STYLE(css)]);
}

async function addOverlayHtml(locator: Locator, html: string): Promise<void> {
  await locator.evaluate((el, h) => {
    el.querySelectorAll("[data-hc-overlay]").forEach((n) => n.remove());
    const wrap = document.createElement("div");
    wrap.setAttribute("data-hc-overlay", "true");
    wrap.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:2147483645";
    wrap.innerHTML = h;
    if (getComputedStyle(el).position === "static") (el as HTMLElement).style.position = "relative";
    el.appendChild(wrap);
  }, html);
}

async function addSafeGuide(page: Page, locator: Locator, inset: number): Promise<void> {
  await locator.evaluate((el, d) => {
    el.querySelector("[data-hc-guide]")?.remove();
    const g = document.createElement("div");
    g.setAttribute("data-hc-guide", "true");
    g.style.cssText = `position:absolute;left:${d}px;top:${d}px;right:${d}px;bottom:${d}px;border:1px dashed #ff00aa;pointer-events:none;z-index:2147483647;box-sizing:border-box`;
    if (getComputedStyle(el).position === "static") (el as HTMLElement).style.position = "relative";
    el.appendChild(g);
  }, inset);
}

async function isolateArtboardForPdf(
  page: Page,
  ab: ArtboardInfo,
  fallbackIndex: number,
  print: { bleed: number; slug: number; cropMarks: boolean; bleedFill: boolean; safeGuide?: number; gridCss?: string; overlayHtml?: string }
): Promise<void> {
  await page.evaluate(
    ({ id, index, width, height, print, markLength, markGap }) => {
      const all = Array.from(document.querySelectorAll(".artboard"));
      document
        .querySelectorAll("[data-hc-active], [data-hc-ancestor], [data-hc-hide]")
        .forEach((el) => {
          el.removeAttribute("data-hc-active");
          el.removeAttribute("data-hc-ancestor");
          el.removeAttribute("data-hc-hide");
        });

      let target: Element | null =
        all.find(
          (el) => el.getAttribute("data-artboard") === id || el.getAttribute("id") === id
        ) ?? null;
      if (!target && index >= 0 && index < all.length) {
        target = all[index];
      }
      if (!target) {
        throw new Error(`Artboard "${id}" not found in DOM.`);
      }
      target.setAttribute("data-hc-active", "true");
      document.querySelectorAll("[data-hc-guide], [data-hc-mark]").forEach((n) => n.remove());
      if (print.bleed > 0 && print.bleedFill) {
        const bg = getComputedStyle(target).backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
          (target as HTMLElement).style.boxShadow = `0 0 0 ${print.bleed}px ${bg}`;
        }
      }
      if (print.overlayHtml) {
        const ov = document.createElement("div");
        ov.setAttribute("data-hc-guide", "true");
        ov.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:2147483645";
        ov.innerHTML = print.overlayHtml;
        if (getComputedStyle(target).position === "static") (target as HTMLElement).style.position = "relative";
        target.appendChild(ov);
      }
      if (print.gridCss) {
        const gd = document.createElement("div");
        gd.setAttribute("data-hc-guide", "true");
        gd.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:2147483646;background:${print.gridCss};background-repeat:no-repeat`;
        if (getComputedStyle(target).position === "static") (target as HTMLElement).style.position = "relative";
        target.appendChild(gd);
      }
      if (print.safeGuide) {
        const g = document.createElement("div");
        g.setAttribute("data-hc-guide", "true");
        g.style.cssText = `position:absolute;left:${print.safeGuide}px;top:${print.safeGuide}px;right:${print.safeGuide}px;bottom:${print.safeGuide}px;border:1px dashed #ff00aa;pointer-events:none;z-index:2147483647;box-sizing:border-box`;
        if (getComputedStyle(target).position === "static") (target as HTMLElement).style.position = "relative";
        target.appendChild(g);
      }

      // Walk up to <body>: hide every sibling at each level (other artboards,
      // headers, overlays) and flag ancestors so their layout effects (margin,
      // padding, transform, ...) can be neutralized. Descendants of the target,
      // including nested artboards, are left untouched.
      let node: Element = target;
      while (node.parentElement && node !== document.body) {
        const parent: Element = node.parentElement;
        // Bare text nodes can't carry an attribute: wrap them so they can be hidden.
        for (const child of Array.from(parent.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
            const span = document.createElement("span");
            parent.insertBefore(span, child);
            span.appendChild(child);
          }
        }
        for (const sibling of Array.from(parent.children)) {
          if (sibling !== node) sibling.setAttribute("data-hc-hide", "true");
        }
        if (parent !== document.body && parent !== document.documentElement) {
          parent.setAttribute("data-hc-ancestor", "true");
        }
        node = parent;
      }

      let styleEl = document.getElementById("hc-pdf-style");
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "hc-pdf-style";
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = `
        @page { size: ${width + 2 * print.slug}px ${height + 2 * print.slug}px; margin: 0; }
        html, body {
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          background: transparent !important;
          width: ${width + 2 * print.slug}px !important;
          height: ${height + 2 * print.slug}px !important;
          overflow: hidden !important;
          display: block !important;
          transform: none !important;
          position: relative !important;
        }
        [data-hc-hide] {
          display: none !important;
        }
        [data-hc-ancestor] {
          display: block !important;
          position: static !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          width: auto !important;
          height: auto !important;
          min-width: 0 !important;
          min-height: 0 !important;
          max-width: none !important;
          max-height: none !important;
          overflow: visible !important;
          transform: none !important;
          filter: none !important;
          perspective: none !important;
          contain: none !important;
          gap: 0 !important;
        }
        [data-hc-active="true"] {
          display: block !important;
          position: relative !important;
          left: 0 !important;
          top: 0 !important;
          margin: ${print.slug}px !important;
          width: ${width}px !important;
          height: ${height}px !important;
          ${print.bleed > 0 ? `overflow: visible !important; clip-path: inset(${-print.bleed}px);` : ""}
        }
      `;
      if (print.cropMarks) {
        // Marks sit outside the bleed, centered on the trim edges, never inside the bleed area.
        const s = print.slug;
        const b = print.bleed;
        const len = markLength;
        const gap = markGap;
        const mk = (x: number, y: number, w: number, h: number) => {
          const d = document.createElement("div");
          d.setAttribute("data-hc-mark", "true");
          d.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#000;z-index:2147483647`;
          document.body.appendChild(d);
        };
        const t = 0.75; // line thickness
        const L = s; // trim left x
        const T = s;
        const R = s + width;
        const B = s + height;
        const off = b + gap; // distance from trim edge to the start of a mark
        for (const x of [L, R]) {
          mk(x - t / 2, T - off - len, t, len); // top
          mk(x - t / 2, B + off, t, len); // bottom
        }
        for (const y of [T, B]) {
          mk(L - off - len, y - t / 2, len, t); // left
          mk(R + off, y - t / 2, len, t); // right
        }
      }
    },
    { id: ab.id, index: fallbackIndex, width: ab.width, height: ab.height, print, markLength: MARK_LENGTH, markGap: MARK_GAP }
  );
}

function buildOutputPath(o: {
  resolvedOut: string;
  outDir: string;
  ab: ArtboardInfo;
  totalTargets: number;
  format: OutputFormat;
  all: boolean;
  projectName: string;
}): string {
  const ext = o.format === "jpeg" ? "jpg" : o.format;
  if (o.all) {
    const safeName = o.projectName.replace(/[^A-Za-z0-9._-]+/g, "-");
    return path.join(o.outDir, `${safeName}-${o.ab.id}.${ext}`);
  }
  if (o.totalTargets === 1) {
    return o.resolvedOut;
  }
  const baseName = path.basename(o.resolvedOut, path.extname(o.resolvedOut));
  return path.join(o.outDir, `${baseName}-${o.ab.id}.${ext}`);
}

function inferFormat(outPath: string): OutputFormat | undefined {
  const ext = path.extname(outPath).toLowerCase().replace(".", "");
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  if (ext === "pdf") return "pdf";
  if (ext === "png") return "png";
  if (ext === "svg") return "svg";
  return undefined;
}
