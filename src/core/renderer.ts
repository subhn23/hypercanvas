import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Locator, type Page } from "playwright";
import { type ArtboardInfo, loadProjectConfig, parseArtboardsFromHtml } from "./project.js";

export interface RenderOptions {
  projectDir: string;
  outPath: string;
  artboardId?: string;
  format?: "png" | "jpeg" | "webp" | "pdf";
  scale?: number;
}

export async function renderProject(opts: RenderOptions): Promise<string[]> {
  const config = loadProjectConfig(opts.projectDir);
  const entryPath = path.join(opts.projectDir, config.entry);
  if (!fs.existsSync(entryPath)) {
    throw new Error(`Entry file not found: ${entryPath}`);
  }

  const html = fs.readFileSync(entryPath, "utf-8");
  const artboards = parseArtboardsFromHtml(html);
  const scale = opts.scale ?? config.defaultScale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Invalid scale factor: ${scale}`);
  }

  const format = opts.format ?? inferFormat(opts.outPath);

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

  const resolvedOut = path.resolve(opts.outPath);
  const outDir = path.dirname(resolvedOut);
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const outputs: string[] = [];

  try {
    const context = await browser.newContext({
      deviceScaleFactor: scale,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);

    if (format === "pdf") {
      for (const ab of targets) {
        const abIndex = artboards.indexOf(ab);
        const filePath = buildOutputPath(resolvedOut, outDir, ab, targets.length, "pdf");

        await isolateArtboardForPdf(page, ab, abIndex);
        await page.pdf({
          path: filePath,
          width: `${ab.width}px`,
          height: `${ab.height}px`,
          printBackground: true,
          pageRanges: "1",
        });
        outputs.push(filePath);
      }
    } else if (format === "webp") {
      const cdp = await context.newCDPSession(page);
      for (const ab of targets) {
        const abIndex = artboards.indexOf(ab);
        const locator = await locateArtboard(page, ab, abIndex);
        const box = await locator.boundingBox();
        if (!box || box.width <= 0 || box.height <= 0) {
          throw new Error(`Artboard "${ab.id}" has zero bounding box and cannot be rendered.`);
        }

        const filePath = buildOutputPath(resolvedOut, outDir, ab, targets.length, "webp");
        const { data } = await cdp.send("Page.captureScreenshot", {
          format: "webp",
          quality: 92,
          fromSurface: true,
          captureBeyondViewport: true,
          clip: {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            scale,
          },
        });
        fs.writeFileSync(filePath, Buffer.from(data, "base64"));
        outputs.push(filePath);
      }
    } else {
      for (const ab of targets) {
        const abIndex = artboards.indexOf(ab);
        const locator = await locateArtboard(page, ab, abIndex);
        const filePath = buildOutputPath(resolvedOut, outDir, ab, targets.length, format);

        await locator.screenshot({
          path: filePath,
          type: format,
        });
        outputs.push(filePath);
      }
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
      let target: Element | null = null;
      for (const el of all) {
        el.removeAttribute("data-hc-active");
        if (
          !target &&
          (el.getAttribute("data-artboard") === id || el.getAttribute("id") === id)
        ) {
          target = el;
        }
      }
      if (!target && index >= 0 && index < all.length) {
        target = all[index];
      }
      if (!target) {
        throw new Error(`Artboard "${id}" not found in DOM.`);
      }
      target.setAttribute("data-hc-active", "true");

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
          background: transparent !important;
          width: ${width}px !important;
          height: ${height}px !important;
          overflow: hidden !important;
          display: block !important;
        }
        .artboard:not([data-hc-active="true"]) {
          display: none !important;
        }
        .artboard[data-hc-active="true"] {
          position: fixed !important;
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

function buildOutputPath(
  resolvedOut: string,
  outDir: string,
  ab: ArtboardInfo,
  totalTargets: number,
  format: string
): string {
  if (totalTargets === 1) {
    return resolvedOut;
  }
  const baseName = path.basename(resolvedOut, path.extname(resolvedOut));
  return path.join(outDir, `${baseName}-${ab.id}.${format}`);
}

function inferFormat(outPath: string): "png" | "jpeg" | "webp" | "pdf" {
  const ext = path.extname(outPath).toLowerCase().replace(".", "");
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  if (ext === "pdf") return "pdf";
  return "png";
}
