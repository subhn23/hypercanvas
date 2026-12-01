import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { loadProjectConfig, parseArtboardsFromHtml } from "./project.js";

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

  const outDir = path.dirname(path.resolve(opts.outPath));
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const outputs: string[] = [];

  try {
    const context = await browser.newContext({
      deviceScaleFactor: scale,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });

    if (format === "pdf") {
      const first = targets[0];
      await page.pdf({
        path: path.resolve(opts.outPath),
        width: `${first.width}px`,
        height: `${first.height}px`,
        printBackground: true,
      });
      outputs.push(path.resolve(opts.outPath));
    } else {
      for (const ab of targets) {
        const locator = page
          .locator(`[data-artboard="${ab.id}"], #${ab.id}`)
          .first();
        const filePath =
          targets.length === 1
            ? path.resolve(opts.outPath)
            : path.join(
                outDir,
                `${path.basename(opts.outPath, path.extname(opts.outPath))}-${ab.id}.${format}`
              );

        await locator.screenshot({
          path: filePath,
          type: format === "webp" ? "png" : format,
        });
        outputs.push(filePath);
      }
    }
  } finally {
    await browser.close();
  }

  return outputs;
}

function inferFormat(outPath: string): "png" | "jpeg" | "webp" | "pdf" {
  const ext = path.extname(outPath).toLowerCase().replace(".", "");
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  if (ext === "pdf") return "pdf";
  return "png";
}
