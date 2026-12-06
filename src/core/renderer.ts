import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserContext, type CDPSession, chromium, type Locator, type Page } from "playwright";
import { type OutputFormat, resolvePreset } from "./presets.js";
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
  onWarning?: (message: string) => void;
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

  const browser = await chromium.launch({ headless: true });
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
        await isolateArtboardForPdf(page, ab, abIndex);
        await page.pdf({
          path: filePath,
          width: `${ab.width}px`,
          height: `${ab.height}px`,
          printBackground: true,
          pageRanges: "1",
        });
      } else if (format === "webp") {
        const cdp = handle.cdp ?? (handle.cdp = await handle.context.newCDPSession(page));
        const locator = await locateArtboard(page, ab, abIndex);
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
        await locator.screenshot({
          path: filePath,
          type: format,
          ...(format === "jpeg" && quality !== undefined ? { quality } : {}),
          ...(format === "png" && transparent ? { omitBackground: true } : {}),
        });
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

async function isolateArtboardForPdf(
  page: Page,
  ab: ArtboardInfo,
  fallbackIndex: number
): Promise<void> {
  await page.evaluate(
    ({ id, index, width, height }) => {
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
        @page { size: ${width}px ${height}px; margin: 0; }
        html, body {
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          background: transparent !important;
          width: ${width}px !important;
          height: ${height}px !important;
          overflow: hidden !important;
          display: block !important;
          transform: none !important;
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
          margin: 0 !important;
          width: ${width}px !important;
          height: ${height}px !important;
        }
      `;
    },
    { id: ab.id, index: fallbackIndex, width: ab.width, height: ab.height }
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
