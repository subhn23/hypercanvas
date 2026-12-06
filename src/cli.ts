#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { alignElements, distributeElements, type LayoutResult } from "./core/align.js";
import { cropImage, flipImage, parseFocus, rotateImage } from "./core/image.js";
import { gradeImage } from "./core/grade.js";
import { resizeAll } from "./core/resize.js";
import { cutoutImage } from "./core/cutout.js";
import { detectFaces, focusOnFaces } from "./core/faces.js";
import { FILTER_TYPES, formatSnippet, generateFilter, type FilterType } from "./core/filters.js";
import { upscaleImage } from "./core/upscale.js";
import { BARCODE_TYPES, barcodeSvg, qrSvg, writeCode, type BarcodeType, type QrLevel } from "./core/codes.js";
import { runBatch } from "./core/batch.js";
import { BRAND_FILE, checkSwatches, loadBrand, resolveSwatches, swatchCss, swatchSheetHtml } from "./core/swatches.js";
import { STYLES_FILE, checkTextStyles, loadStyles, stylesCss } from "./core/textstyles.js";
import { checkGrid, configuredGrid, type GridConfig } from "./core/grid.js";
import { addBlock, listBlocks } from "./core/registry.js";
import { buildDocument, type NumberPosition } from "./core/document.js";
import { convertToCmyk, inspectPdfColor, type PdfxLevel } from "./core/cmyk.js";
import { diffImages } from "./core/diff.js";
import { listFonts, removeFont, subsetFonts } from "./core/fontmgmt.js";
import { compressImages } from "./core/compress.js";
import { measurePath, pathToSvg, runPathOperation, type PathOperation } from "./core/pathops.js";
import { SHAPE_TYPES, generateShape, type ShapeType } from "./core/shapes.js";
import { optimizeSvgFiles } from "./core/svgopt.js";
import { traceImage } from "./core/trace.js";
import { textToOutlines } from "./core/text-outline.js";
import { addGoogleFont } from "./core/fonts.js";
import { listPresets } from "./core/presets.js";
import { runPreflight } from "./core/preflight.js";
import { checkProject, loadProjectConfig, resolveProjectDir } from "./core/project.js";
import { type OutputFormat } from "./core/presets.js";
import { parseLength, renderProject } from "./core/renderer.js";
import { startMcpServer } from "./mcp/server.js";
import { startPreviewServer } from "./studio/server.js";

const program = new Command();

program
  .name("hypercanvas")
  .description("Code-first static, vector, and print design studio for AI agents and humans")
  .version("0.1.0");

program
  .command("init [dir]")
  .description("Scaffold a new Hypercanvas project")
  .action((dir) => {
    const targetDir = resolveProjectDir(dir);
    fs.mkdirSync(path.join(targetDir, "assets"), { recursive: true });

    const config = {
      name: path.basename(targetDir),
      version: "1.0.0",
      entry: "index.html",
      defaultScale: 1,
    };
    fs.writeFileSync(
      path.join(targetDir, "hypercanvas.json"),
      JSON.stringify(config, null, 2)
    );

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${config.name}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <section class="artboard" data-artboard="main" data-width="1080" data-height="1080">
    <div class="card">
      <span class="tag">HYPERCANVAS</span>
      <h1>Design in Code.<br />Render Anywhere.</h1>
      <p>Edit index.html and styles.css — preview live or export to PNG/PDF.</p>
    </div>
  </section>
</body>
</html>
`;
    fs.writeFileSync(path.join(targetDir, "index.html"), html);

    const css = `* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: #1a1d24;
  display: flex;
  flex-wrap: wrap;
  gap: 32px;
  padding: 32px;
  font-family: system-ui, -apple-system, sans-serif;
}
.artboard {
  width: 1080px;
  height: 1080px;
  background: linear-gradient(135deg, #254065 0%, #0a7690 100%);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 80px;
  overflow: hidden;
  position: relative;
}
.card { max-width: 820px; }
.tag {
  display: inline-block;
  background: rgba(255,255,255,0.16);
  padding: 8px 18px;
  border-radius: 999px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.08em;
  margin-bottom: 28px;
}
h1 { font-size: 76px; line-height: 1.08; margin-bottom: 24px; }
p { font-size: 32px; line-height: 1.4; opacity: 0.9; }
`;
    fs.writeFileSync(path.join(targetDir, "styles.css"), css);
    console.log(`Initialized Hypercanvas project in ${targetDir}`);
  });

program
  .command("check [dir]")
  .description("Validate artboards and local asset references")
  .action((dir) => {
    const targetDir = resolveProjectDir(dir);
    const result = checkProject(targetDir);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(1);
  });

program
  .command("preflight [dir]")
  .description("Run quality checks in a real browser: image DPI, fonts, Devanagari, contrast, overflow, safe area")
  .option("--scale <number>", "Output scale to check image resolution against")
  .option("--json", "Print the full report as JSON")
  .option("--strict", "Exit with an error on warnings too")
  .action(async (dir, opts) => {
    const targetDir = resolveProjectDir(dir);
    const scale = opts.scale === undefined ? undefined : Number(opts.scale);
    if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0)) {
      console.error(`Invalid --scale value: ${opts.scale}`);
      process.exit(1);
    }
    const report = await runPreflight({ projectDir: targetDir, scale });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const { errors, warnings } = report.summary;
      for (const ab of ["(project)", ...report.artboards.map((a) => a.id)]) {
        const items = report.issues.filter((i) => i.artboard === ab);
        if (items.length === 0) continue;
        console.log(`\n${ab}`);
        for (const i of items) {
          const tag = i.level === "error" ? "ERROR" : "warn ";
          console.log(`  ${tag} [${i.rule}] ${i.message}${i.selector ? `\n         at ${i.selector}` : ""}`);
        }
      }
      if (report.images.length > 0) {
        console.log("\nImages");
        for (const im of report.images) {
          console.log(
            `  ${im.artboard}: ${im.src} ${im.naturalWidth}x${im.naturalHeight}px -> ${im.renderedWidth}x${im.renderedHeight} CSS px (${im.effectiveDpi} DPI)`
          );
        }
      }
      console.log(`\nPreflight: ${errors} error(s), ${warnings} warning(s)`);
    }
    if (!report.ok || (opts.strict && report.issues.length > 0)) process.exit(1);
  });

program
  .command("snapshot [dir]")
  .description("Render PNG snapshot(s) for visual inspection")
  .option("--at <artboard>", "Specific artboard ID")
  .option("-o, --out <path>", "Output PNG path", ".hypercanvas/snapshot.png")
  .action(async (dir, opts) => {
    const targetDir = resolveProjectDir(dir);
    const files = await renderProject({
      projectDir: targetDir,
      outPath: path.resolve(targetDir, opts.out),
      artboardId: opts.at,
      format: "png",
      scale: 1,
    });
    console.log("Snapshots:", files);
  });

program
  .command("render [dir]")
  .description("Render artboard(s) to PNG, JPEG, WebP, PDF, or SVG")
  .requiredOption("-o, --out <path>", "Output file path (a directory with --all)")
  .option("--at <artboard>", "Specific artboard ID")
  .option("--all", "Render every artboard into the --out directory as <project>-<id>.<ext>")
  .option("--format <format>", "png | jpeg | webp | pdf | svg (default: from file extension or preset)")
  .option("--bleed <length>", "PDF: extend the page for print bleed (e.g. 3mm, 0.125in, 12px)")
  .option("--crop-marks", "PDF: draw crop marks outside the bleed (needs --bleed)")
  .option("--no-bleed-fill", "PDF: do not extend a solid artboard background into the bleed")
  .option("--safe-guide <length>", "Draw a dashed safe-area guide this far inside the artboard (proofs only)")
  .option("--grid", "Overlay the project's grid (hypercanvas.json \"grid\") for proofs")
  .option("--svg-mode <mode>", "SVG output: auto | native | foreignobject (default auto)")
  .option("--preset <name>", "Named preset (see `hypercanvas presets`)")
  .option("--scale <number>", "Device scale factor (overrides the preset)")
  .option("--quality <1-100>", "JPEG/WebP quality")
  .option("--transparent", "Transparent background (PNG, WebP, PDF)")
  .action(async (dir, opts) => {
    const targetDir = resolveProjectDir(dir);
    const fail = (msg: string): never => {
      console.error(msg);
      process.exit(1);
    };
    const scale = opts.scale === undefined ? undefined : Number(opts.scale);
    if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0)) {
      fail(`Invalid --scale value: ${opts.scale}`);
    }
    const quality = opts.quality === undefined ? undefined : Number(opts.quality);
    if (quality !== undefined && (!Number.isInteger(quality) || quality < 1 || quality > 100)) {
      fail(`Invalid --quality value: ${opts.quality} (use an integer from 1 to 100)`);
    }
    let format: OutputFormat | undefined;
    if (opts.format !== undefined) {
      const f = String(opts.format).toLowerCase() === "jpg" ? "jpeg" : String(opts.format).toLowerCase();
      if (!["png", "jpeg", "webp", "pdf", "svg"].includes(f)) {
        fail(`Invalid --format value: ${opts.format} (use png, jpeg, webp, pdf or svg)`);
      }
      format = f as OutputFormat;
    }
    try {
      const files = await renderProject({
        projectDir: targetDir,
        outPath: path.resolve(targetDir, opts.out),
        artboardId: opts.at,
        all: Boolean(opts.all),
        format,
        svgMode: opts.svgMode,
        bleed: opts.bleed === undefined ? undefined : parseLength(opts.bleed),
        cropMarks: opts.cropMarks ? true : undefined,
        bleedFill: opts.bleedFill,
        grid: opts.grid ? (configuredGrid(resolveProjectDir(dir)) ?? fail('--grid needs a "grid" in hypercanvas.json')) : undefined,
        safeGuide: opts.safeGuide === undefined ? undefined : parseLength(opts.safeGuide),
        preset: opts.preset,
        scale,
        quality,
        transparent: opts.transparent ? true : undefined,
        onWarning: (m) => console.warn(`Warning: ${m}`),
      });
      console.log("Rendered:", files);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  });

program
  .command("presets [dir]")
  .description("List built-in and project render presets")
  .action((dir) => {
    const config = loadProjectConfig(resolveProjectDir(dir));
    for (const [name, p] of Object.entries(listPresets(config))) {
      const parts = [
        p.format,
        p.width && p.height ? `${p.width}×${p.height}` : p.width ? `${p.width}px wide` : undefined,
        p.scale ? `${p.scale}x` : undefined,
        p.quality ? `q${p.quality}` : undefined,
        p.transparent ? "transparent" : undefined,
      ].filter(Boolean);
      console.log(`${name.padEnd(18)} ${p.description ?? parts.join(" ")}`);
    }
  });

const readPathArg = (arg: string | undefined): string | undefined => {
  if (arg === undefined) return undefined;
  if (arg.startsWith("@")) {
    const file = path.resolve(arg.slice(1));
    if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
    return fs.readFileSync(file, "utf-8");
  }
  return arg;
};

const emitPath = async (
  d: string,
  bounds: { x: number; y: number; width: number; height: number },
  opts: { out?: string; fill?: string; padding?: string; json?: boolean },
  extra: Record<string, unknown> = {}
): Promise<void> => {
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(
      path.resolve(opts.out),
      pathToSvg(d, bounds, { fill: opts.fill, padding: Number(opts.padding ?? 0) })
    );
    console.error(`Wrote ${opts.out} (${bounds.width}×${bounds.height})`);
  } else if (opts.json) {
    console.log(JSON.stringify({ d, bounds, ...extra }, null, 2));
  } else {
    console.log(d);
  }
};

program
  .command("path <op> <a> [b]")
  .description(
    "Path operations: union | subtract | intersect | exclude (need <a> and <b>), simplify | offset | stroke | dash. " +
      "<a>/<b> are path data, an SVG string, or @file.svg"
  )
  .option("--distance <px>", "offset: grow (+) or shrink (-)")
  .option("--width <px>", "stroke: stroke width")
  .option("--join <join>", "miter | round | bevel (offset/stroke)")
  .option("--cap <cap>", "butt | round | square (stroke)")
  .option("--miter-limit <n>", "Miter limit (offset/stroke)")
  .option("--on <px>", "dash: dash length")
  .option("--off <px>", "dash: gap length (default: same as --on)")
  .option("--phase <px>", "dash: start offset", "0")
  .option("--fill-rule <rule>", "nonzero | evenodd (how the INPUT is interpreted)")
  .option("--precision <n>", "Decimal places", "3")
  .option("-o, --out <file>", "Write a standalone SVG instead of printing path data")
  .option("--fill <color>", "Fill color for --out", "#000")
  .option("--padding <px>", "Padding around the shape for --out", "0")
  .option("--json", "Print {d, bounds} as JSON")
  .action(async (op, a, b, opts) => {
    try {
      const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      const r = await runPathOperation({
        op: op as PathOperation,
        a: readPathArg(a)!,
        b: readPathArg(b),
        distance: num(opts.distance),
        width: num(opts.width),
        join: opts.join,
        cap: opts.cap,
        miterLimit: num(opts.miterLimit),
        on: num(opts.on),
        off: num(opts.off),
        phase: num(opts.phase),
        fillRule: opts.fillRule,
        precision: Number(opts.precision),
      });
      await emitPath(r.d, r.bounds, opts, r.segments !== undefined ? { segments: r.segments } : {});
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("shape <type>")
  .description(`Generate shape path data: ${SHAPE_TYPES.join(" | ")}`)
  .option("--cx <px>", "Center x", "0")
  .option("--cy <px>", "Center y", "0")
  .option("--points <n>", "star: number of points")
  .option("--outer <px>", "star: outer radius; polygon/circle: radius")
  .option("--inner <px>", "star: inner radius")
  .option("--sides <n>", "polygon: number of sides")
  .option("--angle <deg>", "Rotation in degrees (star, polygon, arrow)")
  .option("--width <px>", "rounded-rect / chamfer-rect / ellipse width")
  .option("--height <px>", "rounded-rect / chamfer-rect / ellipse height")
  .option("--rx <px>", "rounded-rect corner radius")
  .option("--ry <px>", "rounded-rect vertical corner radius")
  .option("--chamfer <px>", "chamfer-rect corner cut")
  .option("--length <px>", "arrow: total length")
  .option("--head-length <px>", "arrow: head length")
  .option("--head-width <px>", "arrow: head width")
  .option("--shaft-width <px>", "arrow: shaft width")
  .option("--precision <n>", "Decimal places", "3")
  .option("-o, --out <file>", "Write a standalone SVG instead of printing path data")
  .option("--fill <color>", "Fill color for --out", "#000")
  .option("--padding <px>", "Padding around the shape for --out", "0")
  .option("--json", "Print {d, bounds} as JSON")
  .action(async (type, opts) => {
    try {
      if (!SHAPE_TYPES.includes(type as ShapeType)) {
        throw new Error(`Unknown shape "${type}". Available: ${SHAPE_TYPES.join(", ")}.`);
      }
      const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      const d = generateShape({
        type: type as ShapeType,
        cx: num(opts.cx),
        cy: num(opts.cy),
        points: num(opts.points),
        outer: num(opts.outer),
        inner: num(opts.inner),
        sides: num(opts.sides),
        angle: num(opts.angle),
        width: num(opts.width),
        height: num(opts.height),
        rx: num(opts.rx),
        ry: num(opts.ry),
        chamfer: num(opts.chamfer),
        length: num(opts.length),
        headLength: num(opts.headLength),
        headWidth: num(opts.headWidth),
        shaftWidth: num(opts.shaftWidth),
        precision: Number(opts.precision),
      });
      await emitPath(d, await measurePath(d, Number(opts.precision)), opts);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

const printLayout = (r: LayoutResult, opts: { dryRun?: boolean; json?: boolean }): void => {
  if (opts.json) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  if (r.changes.length === 0) {
    console.log("Nothing to move: the elements are already in place.");
    return;
  }
  for (const c of r.changes) {
    const moved = [c.dx ? `x ${c.dx > 0 ? "+" : ""}${c.dx}px` : "", c.dy ? `y ${c.dy > 0 ? "+" : ""}${c.dy}px` : ""].filter(Boolean).join(", ");
    const style = Object.entries(c.style).map(([k, v]) => `${k}:${v}`).join("; ");
    console.log(`${c.element}  (${moved})  ->  ${style}`);
  }
  const relFile = path.relative(process.cwd(), r.file);
  console.log(opts.dryRun ? "\nDry run: no files changed." : `\nUpdated ${relFile && !relFile.startsWith("..") ? relFile : r.file}`);
};

program
  .command("align <selectors...>")
  .description("Align elements by rewriting their inline left/top in the HTML. Selectors are CSS selectors")
  .option("-d, --dir <dir>", "Project directory (default: current)")
  .option("--to <target>", "artboard | selection | first", "artboard")
  .option("--h <align>", "Horizontal: left | center | right")
  .option("--v <align>", "Vertical: top | middle | bottom")
  .option("--force", "Make static elements position:relative instead of failing")
  .option("--dry-run", "Show what would change without writing")
  .option("--json", "Print the result as JSON")
  .action(async (selectors: string[], opts) => {
    try {
      const r = await alignElements({
        projectDir: resolveProjectDir(opts.dir),
        selectors,
        to: opts.to,
        horizontal: opts.h,
        vertical: opts.v,
        force: Boolean(opts.force),
        dryRun: Boolean(opts.dryRun),
      });
      printLayout(r, opts);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("distribute <selectors...>")
  .description("Space elements evenly along an axis by rewriting their inline left/top in the HTML")
  .requiredOption("--axis <axis>", "x (horizontal) or y (vertical)")
  .option("-d, --dir <dir>", "Project directory (default: current)")
  .option("--gap <px>", "Fixed gap between elements (default: equal gaps between the outermost ones)")
  .option("--force", "Make static elements position:relative instead of failing")
  .option("--dry-run", "Show what would change without writing")
  .option("--json", "Print the result as JSON")
  .action(async (selectors: string[], opts) => {
    try {
      const r = await distributeElements({
        projectDir: resolveProjectDir(opts.dir),
        selectors,
        axis: opts.axis,
        gap: opts.gap === undefined ? undefined : Number(opts.gap),
        force: Boolean(opts.force),
        dryRun: Boolean(opts.dryRun),
      });
      printLayout(r, opts);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("trace <image>")
  .description("Trace a bitmap (PNG/JPEG/WebP/...) into a vector SVG using Potrace")
  .requiredOption("-o, --out <file>", "Output SVG file")
  .option("--threshold <0-255>", "Brightness cutoff (default: automatic)")
  .option("--invert", "Trace light areas instead of dark ones")
  .option("--despeckle <px>", "Ignore blobs up to this many px² (default 2)")
  .option("--corner <0-1.334>", "Corner smoothness (default 1)")
  .option("--tolerance <n>", "Curve optimization tolerance (default 0.2)")
  .option("--color <color>", "Fill color", "#000")
  .option("--background <color>", "Background color (default: transparent)")
  .option("--posterize <2-8>", "Multi-level trace with this many gray levels")
  .option("--alpha", "Trace the alpha channel (logos on transparent backgrounds)")
  .option("--max-size <px>", "Downscale larger inputs first (default 2048)")
  .option("--no-optimize", "Skip SVGO optimization")
  .action(async (image, opts) => {
    try {
      const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      const r = await traceImage({
        input: image,
        threshold: num(opts.threshold),
        invert: Boolean(opts.invert),
        despeckle: num(opts.despeckle),
        cornerThreshold: num(opts.corner),
        curveTolerance: num(opts.tolerance),
        color: opts.color,
        background: opts.background,
        posterize: num(opts.posterize),
        alpha: Boolean(opts.alpha),
        maxSize: num(opts.maxSize),
        optimize: opts.optimize,
      });
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(path.resolve(opts.out), r.svg);
      console.log(
        `Wrote ${opts.out} (${r.width}×${r.height}, ${r.paths} path(s), ${(Buffer.byteLength(r.svg) / 1024).toFixed(1)} KB)` +
          (r.downscaledFrom ? ` — downscaled from ${r.downscaledFrom.width}×${r.downscaledFrom.height}` : "")
      );
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("svg-optimize <path>")
  .description("Optimize SVG files with SVGO (keeps viewBox and IDs; in place only when smaller)")
  .option("-o, --out-dir <dir>", "Write results here instead of replacing files")
  .option("-r, --recursive", "Include subdirectories")
  .option("--minify-ids", "Allow SVGO to shorten/remove IDs (may break external references)")
  .option("--precision <n>", "Decimal places for numbers and paths", "3")
  .option("--dry-run", "Show the savings without writing anything")
  .option("--json", "Print the report as JSON")
  .action((target, opts) => {
    try {
      const report = optimizeSvgFiles({
        input: target,
        outDir: opts.outDir,
        recursive: Boolean(opts.recursive),
        dryRun: Boolean(opts.dryRun),
        minifyIds: Boolean(opts.minifyIds),
        precision: Number(opts.precision),
      });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
      const pct = (b: number, a: number) => (b === 0 ? "0%" : `${(((a - b) / b) * 100).toFixed(1)}%`);
      for (const r of report.results) {
        const rel = path.relative(process.cwd(), r.file);
        const name = rel && !rel.startsWith("..") ? rel : r.file;
        console.log(`${name}  ${kb(r.before)} -> ${kb(r.after)} (${pct(r.before, r.after)})${r.note ? `  [${r.note}]` : ""}`);
      }
      console.log(
        `\n${opts.dryRun ? "Would save" : "Saved"} ${kb(report.totalSaved)} of ${kb(report.totalBefore)} (${pct(report.totalBefore, report.totalAfter)}) across ${report.results.length} file(s)`
      );
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("outline-text <text> [dir]")
  .description("Convert text to SVG outlines (print-safe, no font dependency). Shapes Hindi/Devanagari correctly")
  .option("--font <file>", "Font file (TTF/OTF/WOFF/WOFF2/TTC)")
  .option("--family <name>", "Font family bundled in the project (see `fonts add`)")
  .option("--weight <n>", "Font weight when using --family", "400")
  .option("--italic", "Use the italic style when using --family")
  .option("--size <px>", "Font size in px", "64")
  .option("--fill <color>", "Fill color", "#000")
  .option("--letter-spacing <px>", "Extra spacing after each glyph", "0")
  .option("--x <px>", "Baseline origin x")
  .option("--y <px>", "Baseline origin y")
  .option("-o, --out <file>", "Write the SVG to a file instead of printing it")
  .option("--path", "Print only the path data (d attribute)")
  .option("--json", "Print the full result as JSON")
  .action((text, dir, opts) => {
    try {
      const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      const result = textToOutlines({
        text,
        fontFile: opts.font,
        family: opts.family,
        weight: Number(opts.weight),
        italic: Boolean(opts.italic),
        projectDir: resolveProjectDir(dir),
        size: Number(opts.size),
        fill: opts.fill,
        letterSpacing: Number(opts.letterSpacing),
        x: num(opts.x),
        y: num(opts.y),
      });
      for (const ch of result.missing) console.warn(`Warning: no glyph for "${ch}" (U+${ch.codePointAt(0)!.toString(16).toUpperCase()}); skipped.`);
      if (opts.out) {
        fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
        fs.writeFileSync(path.resolve(opts.out), result.svg);
        console.error(`Wrote ${opts.out} (${Math.round(result.width)}×${Math.round(result.height)}px, ${result.glyphCount} glyphs)`);
      } else if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (opts.path) {
        console.log(result.d);
      } else {
        process.stdout.write(result.svg);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

program
  .command("compress <path>")
  .description("Optimize PNG/JPEG/WebP files (in place, only when smaller) and report the savings")
  .option("-o, --out-dir <dir>", "Write results here instead of replacing files")
  .option("-q, --quality <1-100>", "JPEG/WebP quality (default JPEG 82, WebP 85)")
  .option("--lossy", "Lossy PNG (palette quantization) for much smaller files")
  .option("-r, --recursive", "Include subdirectories")
  .option("--dry-run", "Show the savings without writing anything")
  .option("--json", "Print the report as JSON")
  .action(async (target, opts) => {
    const quality = opts.quality === undefined ? undefined : Number(opts.quality);
    try {
      const report = await compressImages({
        input: target,
        outDir: opts.outDir,
        quality,
        lossy: Boolean(opts.lossy),
        recursive: Boolean(opts.recursive),
        dryRun: Boolean(opts.dryRun),
      });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
      const pct = (before: number, after: number) =>
        before === 0 ? "0%" : `${(((after - before) / before) * 100).toFixed(1)}%`;
      for (const r of report.results) {
        const rel = path.relative(process.cwd(), r.file);
        const name = rel && !rel.startsWith("..") ? rel : r.file;
        console.log(
          `${name}  ${kb(r.before)} -> ${kb(r.after)} (${pct(r.before, r.after)})${r.note ? `  [${r.note}]` : ""}`
        );
      }
      console.log(
        `\n${opts.dryRun ? "Would save" : "Saved"} ${kb(report.totalSaved)} of ${kb(report.totalBefore)} (${pct(report.totalBefore, report.totalAfter)}) across ${report.results.length} file(s)`
      );
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });

const fontsCmd = program.command("fonts").description("Manage local project fonts");

fontsCmd
  .command("add <family> [dir]")
  .description('Download a Google Font into the project (e.g. fonts add "Mukta" --weights 400,700)')
  .option("-w, --weights <list>", "Comma-separated weights", "400,700")
  .option("--italic", "Also download italic styles")
  .action(async (family, dir, opts) => {
    const targetDir = resolveProjectDir(dir);
    const weights = String(opts.weights)
      .split(",")
      .map((w) => Number(w.trim()))
    try {
      const result = await addGoogleFont({
        projectDir: targetDir,
        family,
        weights,
        italic: Boolean(opts.italic),
      });
      console.log(`Added "${result.family}":`);
      for (const f of result.files) console.log(`  ${f}`);
      for (const w of result.warnings) console.warn(`Warning: ${w}`);
      console.log(`Wrote ${result.cssFile}${result.linkedInEntry ? " (linked in entry HTML)" : ""}`);
      if (!result.linkedInEntry) {
        console.log(`Add <link rel="stylesheet" href="${result.cssFile}"> to your HTML <head>.`);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });


const fail = (err: unknown): never => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
};
const num = (v: unknown): number | undefined => (v === undefined ? undefined : Number(v));

program
  .command("crop <image>")
  .description("Crop by rectangle (--rect x,y,w,h), aspect ratio (--aspect 4:5) or size (--size WxH); aim with --focus x,y or --focus faces")
  .option("--rect <x,y,w,h>", "Pixel rectangle")
  .option("--aspect <w:h>", "Largest crop with this aspect ratio")
  .option("--size <WxH>", "Exact pixel size")
  .option("--focus <x,y|faces>", "Focal point as fractions, or 'faces' (macOS Vision)")
  .option("-o, --out <file>", "Output file")
  .option("-q, --quality <1-100>", "JPEG/WebP quality")
  .action(async (image, o) => {
    try {
      let focus;
      if (o.focus === "faces") focus = (await focusOnFaces(image, (m) => console.error(m))).focus;
      else if (o.focus) focus = parseFocus(o.focus);
      let spec;
      if (o.rect) {
        const [x, y, width, height] = o.rect.split(",").map(Number);
        spec = { rect: { x, y, width, height } };
      } else if (o.size) {
        const [width, height] = o.size.toLowerCase().split("x").map(Number);
        spec = { size: { width, height }, focus };
      } else if (o.aspect) spec = { aspect: o.aspect, focus };
      else throw new Error("Choose one of --rect, --aspect or --size.");
      const r = await cropImage(image, spec, o.out, { quality: num(o.quality) });
      console.log(`${r.output}  ${r.width}×${r.height}  (from ${r.rect.x},${r.rect.y})`);
    } catch (err) { fail(err); }
  });

program
  .command("rotate <image> <degrees>")
  .description("Rotate by any angle (clockwise)")
  .option("--background <color>", "Fill for exposed corners (default transparent; white for JPEG)")
  .option("-o, --out <file>", "Output file")
  .action(async (image, degrees, o) => {
    try {
      const r = await rotateImage(image, Number(degrees), o.out, { background: o.background });
      console.log(`${r.output}  ${r.width}×${r.height}`);
    } catch (err) { fail(err); }
  });

program
  .command("flip <image>")
  .description("Mirror horizontally and/or vertically")
  .option("--horizontal", "Left-right")
  .option("--vertical", "Top-bottom")
  .option("-o, --out <file>", "Output file")
  .action(async (image, o) => {
    try {
      const r = await flipImage(image, { horizontal: o.horizontal, vertical: o.vertical }, o.out);
      console.log(`${r.output}  ${r.width}×${r.height}`);
    } catch (err) { fail(err); }
  });

program
  .command("grade <image>")
  .description("Color grade: exposure, contrast, saturation, temperature, tint, sharpen, .cube LUT, or --preset (warm|cool|vivid|cinematic|faded|bw)")
  .option("--preset <name>")
  .option("--exposure <stops>", "-5..5")
  .option("--contrast <n>", "-100..100")
  .option("--saturation <n>", "-100..100")
  .option("--temperature <n>", "-100 cool .. 100 warm")
  .option("--tint <n>", "-100 green .. 100 magenta")
  .option("--sharpen <n>", "0..100")
  .option("--lut <file.cube>")
  .option("--lut-strength <0-1>")
  .option("-o, --out <file>", "Output file")
  .option("-q, --quality <1-100>")
  .action(async (image, o) => {
    try {
      const r = await gradeImage(
        image,
        { preset: o.preset, exposure: num(o.exposure), contrast: num(o.contrast), saturation: num(o.saturation), temperature: num(o.temperature), tint: num(o.tint), sharpen: num(o.sharpen), lut: o.lut, lutStrength: num(o.lutStrength) },
        o.out,
        { quality: num(o.quality) }
      );
      console.log(`${r.output}  ${r.width}×${r.height}`);
    } catch (err) { fail(err); }
  });

program
  .command("resize-all <image>")
  .description("One master image -> every social ratio (default 1:1, 4:5, 9:16, 16:9)")
  .option("--ratios <list>", "Comma-separated, e.g. 1:1,4:5,9:16")
  .option("--size <px>", "Shorter side in px (default 1080)")
  .option("--strategy <s>", "attention|entropy|center|focus|blur|contain")
  .option("--focus <x,y|faces>", "Focal point or 'faces'")
  .option("--background <color>", "Padding color for contain")
  .option("--format <png|jpg|webp>")
  .option("-q, --quality <1-100>")
  .option("-d, --out-dir <dir>", "Output directory (default: next to the image)")
  .action(async (image, o) => {
    try {
      const results = await resizeAll({
        input: image,
        outDir: o.outDir ?? path.dirname(path.resolve(image)),
        ratios: o.ratios?.split(",").map((x: string) => x.trim()),
        size: num(o.size),
        strategy: o.strategy,
        focus: o.focus === "faces" ? "faces" : o.focus ? parseFocus(o.focus) : undefined,
        background: o.background,
        format: o.format,
        quality: num(o.quality),
        onWarning: (m) => console.error(`warning: ${m}`),
        onStatus: (m) => console.error(m),
      });
      for (const r of results) console.log(`${r.ratio.padEnd(5)} ${r.width}×${r.height}  ${r.output}`);
    } catch (err) { fail(err); }
  });

program
  .command("cutout <image>")
  .description("Remove the background locally (offline AI model via the hyperframes CLI) -> transparent PNG")
  .option("-o, --out <file.png>", "Output file")
  .action(async (image, o) => {
    try {
      const r = await cutoutImage(image, o.out);
      console.log(`${r.output}  ${r.width}×${r.height}`);
    } catch (err) { fail(err); }
  });

program
  .command("faces <image>")
  .description("Detect faces (macOS Vision, offline) and print their boxes as fractions of the image")
  .action(async (image) => {
    try {
      console.log(JSON.stringify(await detectFaces(image, (m) => console.error(m)), null, 2));
    } catch (err) { fail(err); }
  });

program
  .command("filter <type>")
  .description(`Print a CSS/SVG filter snippet to paste into your project (${FILTER_TYPES.join(", ")})`)
  .option("--id <id>", "Class/SVG id (default hc-<type>)")
  .option("--shadow <color>", "duotone shadow color")
  .option("--highlight <color>", "duotone highlight color")
  .option("--amount <n>", "strength / radius")
  .option("--size <n>", "noise grain size")
  .option("--seed <n>", "noise seed")
  .option("--json", "Print as JSON")
  .action((type, o) => {
    try {
      const snip = generateFilter(type as FilterType, { id: o.id, shadow: o.shadow, highlight: o.highlight, amount: num(o.amount), size: num(o.size), seed: num(o.seed) });
      console.log(o.json ? JSON.stringify(snip, null, 2) : formatSnippet(snip));
    } catch (err) { fail(err); }
  });

program
  .command("upscale <image>")
  .description("Upscale with a local AI model (Swin2SR x2, offline after a one-time 54 MB download)")
  .option("--scale <n>", "2 (default), 4, or any 1-8", "2")
  .option("--no-model", "Plain Lanczos resize, no download")
  .option("-o, --out <file>", "Output file")
  .option("-q, --quality <1-100>")
  .action(async (image, o) => {
    try {
      const r = await upscaleImage(image, { scale: Number(o.scale), model: o.model, onStatus: (m) => console.error(m) }, o.out, { quality: num(o.quality) });
      console.log(`${r.output}  ${r.sourceWidth}×${r.sourceHeight} -> ${r.width}×${r.height}  (${r.method})`);
    } catch (err) { fail(err); }
  });

program
  .command("qr <text>")
  .description("Generate a QR code as clean vector SVG (one <path>); prints the SVG unless -o is given")
  .option("--level <L|M|Q|H>", "Error correction (default M)")
  .option("--margin <modules>", "Quiet zone in modules (default 4)")
  .option("--fg <color>", "Foreground (default #000000)")
  .option("--bg <color>", "Background or transparent (default #ffffff)")
  .option("--size <px>", "Width/height in px")
  .option("-o, --out <file.svg>")
  .action((text, o) => {
    try {
      const r = qrSvg(text, { level: o.level as QrLevel, margin: num(o.margin), fg: o.fg, bg: o.bg, size: num(o.size) });
      for (const w of r.warnings) console.error(`warning: ${w}`);
      if (o.out) console.log(`${writeCode(r.svg, o.out)}  (${r.modules}×${r.modules} modules)`);
      else console.log(r.svg);
    } catch (err) { fail(err); }
  });

program
  .command("barcode <value>")
  .description(`Generate a barcode as SVG (${BARCODE_TYPES.join(", ")})`)
  .option("--type <type>", "Barcode type (default code128)")
  .option("--no-text", "Hide the human-readable text")
  .option("--fg <color>")
  .option("--bg <color>")
  .option("--height <mm>", "Bar height (default 10)")
  .option("--width <px>", "Output width in px")
  .option("-o, --out <file.svg>")
  .action((value, o) => {
    try {
      const r = barcodeSvg(value, { type: o.type as BarcodeType, text: o.text, fg: o.fg, bg: o.bg, height: num(o.height), width: num(o.width) });
      if (o.out) console.log(writeCode(r.svg, o.out));
      else console.log(r.svg);
    } catch (err) { fail(err); }
  });

program
  .command("batch")
  .description("Render one output per data row: fills {{field}} placeholders in a template project from a CSV/JSON file")
  .requiredOption("--data <file>", "CSV (header row) or JSON array of objects")
  .requiredOption("--template <dir>", "Template project containing {{field}} placeholders")
  .requiredOption("-d, --out-dir <dir>", "Output directory")
  .option("--name <pattern>", 'File name pattern, e.g. "{{id}}-{{name}}" (default: row number)')
  .option("--at <artboard>", "Only this artboard (default: every artboard)")
  .option("--format <fmt>", "png | jpeg | webp | pdf | svg")
  .option("--preset <name>")
  .option("--scale <n>")
  .option("-q, --quality <1-100>")
  .option("--transparent")
  .option("--fail-fast", "Stop at the first failing row")
  .action(async (o) => {
    try {
      const r = await runBatch({
        template: o.template, data: o.data, outDir: o.outDir, name: o.name, artboardId: o.at, format: o.format as OutputFormat | undefined,
        preset: o.preset, scale: num(o.scale), quality: num(o.quality), transparent: o.transparent, failFast: o.failFast,
        onProgress: (m) => console.error(m),
      });
      for (const f of r.files) console.log(f.file);
      console.error(`\n${r.files.length} file(s) from ${r.rows} row(s), ${r.errors.length} failed`);
      if (r.errors.length) process.exit(1);
    } catch (err) { fail(err); }
  });

const swatchesCmd = program.command("swatches").description("Brand colors from brand.json: CSS variables, swatch sheet and off-palette checks");
swatchesCmd
  .command("list [dir]")
  .description("List swatches with RGB / CMYK / Pantone")
  .option("--json")
  .action((dir, o) => {
    try {
      const sw = resolveSwatches(loadBrand(resolveProjectDir(dir)).brand);
      if (o.json) return console.log(JSON.stringify(sw, null, 2));
      for (const s of sw) console.log(`${s.name.padEnd(14)} ${s.hex}  RGB ${s.rgb.join(",").padEnd(11)} CMYK ${s.cmyk.join(",")}${s.cmykExplicit ? "" : "*"}${s.pantone ? `  ${s.pantone}` : ""}`);
      if (sw.some((s) => !s.cmykExplicit)) console.log("\n* CMYK derived from the hex; set \"cmyk\" in brand.json for print-accurate values.");
    } catch (err) { fail(err); }
  });
swatchesCmd
  .command("sync [dir]")
  .description(`Write swatches.css (CSS variables) from ${BRAND_FILE}`)
  .option("--prefix <p>", "Variable prefix (default color -> --color-navy)", "color")
  .option("-o, --out <file>", "Output file (default <dir>/swatches.css)")
  .action((dir, o) => {
    try {
      const d = resolveProjectDir(dir);
      const out = path.resolve(o.out ?? path.join(d, "swatches.css"));
      fs.writeFileSync(out, swatchCss(resolveSwatches(loadBrand(d).brand), o.prefix));
      console.log(out);
    } catch (err) { fail(err); }
  });
swatchesCmd
  .command("sheet [dir]")
  .description("Write a swatch-sheet project (HTML with one artboard) you can render or preview")
  .option("-o, --out <dir>", "Output project directory (default <dir>/swatch-sheet)")
  .action((dir, o) => {
    try {
      const d = resolveProjectDir(dir);
      const out = path.resolve(o.out ?? path.join(d, "swatch-sheet"));
      fs.mkdirSync(out, { recursive: true });
      const { brand } = loadBrand(d);
      fs.writeFileSync(path.join(out, "index.html"), swatchSheetHtml(resolveSwatches(brand), brand.name ?? "Brand colors"));
      fs.writeFileSync(path.join(out, "hypercanvas.json"), JSON.stringify({ name: "swatch-sheet", version: "1.0.0", entry: "index.html", defaultScale: 2 }, null, 2) + "\n");
      console.log(out);
    } catch (err) { fail(err); }
  });
swatchesCmd
  .command("check [dir]")
  .description("Warn about hard-coded colors that are not in the palette")
  .option("--tolerance <n>", "Forgive colors within this RGB distance of a swatch", "0")
  .option("--json")
  .action((dir, o) => {
    try {
      const r = checkSwatches(resolveProjectDir(dir), Number(o.tolerance));
      if (o.json) return console.log(JSON.stringify(r, null, 2));
      for (const i of r.issues) console.log(`${i.level === "warning" ? "warning" : "info   "}: ${i.message}`);
      console.log(`\n${r.used.length} color(s) used, ${r.offPalette.length} off-palette${r.unusedSwatches.length ? `; unused swatches: ${r.unusedSwatches.join(", ")}` : ""}`);
      if (r.offPalette.length) process.exit(1);
    } catch (err) { fail(err); }
  });

const stylesCmd = program.command("styles").description(`Named text styles from ${STYLES_FILE}: CSS classes and usage checks`);
stylesCmd
  .command("sync [dir]")
  .description("Write text-styles.css (.ts-<name> classes) from styles.json")
  .option("-o, --out <file>", "Output file (default <dir>/text-styles.css)")
  .action((dir, o) => {
    try {
      const d = resolveProjectDir(dir);
      const out = path.resolve(o.out ?? path.join(d, "text-styles.css"));
      fs.writeFileSync(out, stylesCss(loadStyles(d)));
      console.log(out);
    } catch (err) { fail(err); }
  });
stylesCmd
  .command("check [dir]")
  .description("Report text that does not use a text style (real browser)")
  .option("--json")
  .action(async (dir, o) => {
    try {
      const r = await checkTextStyles(resolveProjectDir(dir));
      if (o.json) return console.log(JSON.stringify(r, null, 2));
      for (const u of r.unstyled) console.log(`warning: [${u.artboard}] ${u.selector}: "${u.text}" has no text style`);
      console.log(`\n${Object.entries(r.usage).map(([k, v]) => `${k}: ${v}`).join(", ") || "no styled text"}; ${r.unstyled.length} unstyled`);
      if (r.unstyled.length) process.exit(1);
    } catch (err) { fail(err); }
  });

program
  .command("grid-check [dir]")
  .description("Check text against the grid: baseline alignment and column starts (grid from hypercanvas.json or flags)")
  .option("--columns <n>").option("--gutter <px>").option("--margin <px>").option("--baseline <px>").option("--baseline-offset <px>")
  .option("--tolerance <px>", "Allowed deviation in px", "1")
  .option("--json")
  .action(async (dir, o) => {
    try {
      const d = resolveProjectDir(dir);
      const flags: GridConfig = { columns: num(o.columns), gutter: num(o.gutter), margin: num(o.margin), baseline: num(o.baseline), baselineOffset: num(o.baselineOffset) };
      const grid = Object.values(flags).some((v) => v !== undefined) ? flags : configuredGrid(d);
      if (!grid) throw new Error('No grid: add "grid" to hypercanvas.json or pass --columns / --baseline.');
      const r = await checkGrid(d, grid, Number(o.tolerance));
      if (o.json) return console.log(JSON.stringify(r, null, 2));
      for (const i of r.issues) console.log(`warning: [${i.artboard}] ${i.selector} "${i.text}": ${i.detail}`);
      console.log(`\n${r.checked} text element(s) checked, ${r.issues.length} off-grid`);
      if (r.issues.length) process.exit(1);
    } catch (err) { fail(err); }
  });

program
  .command("catalog")
  .description("List the built-in templates and components")
  .option("--json")
  .action((o) => {
    const blocks = listBlocks().map(({ dir, ...b }) => b);
    if (o.json) return console.log(JSON.stringify(blocks, null, 2));
    for (const b of blocks) console.log(`${b.name.padEnd(18)} ${b.kind.padEnd(10)} ${b.description}`);
  });

program
  .command("add <block> [dir]")
  .description("Add a template (creates a project) or component (copies CSS; --insert puts it into an artboard)")
  .option("--insert <artboard>", "Component: insert into this artboard and link its stylesheet")
  .option("--force", "Overwrite existing files")
  .action((block, dir, o) => {
    try {
      const r = addBlock(block, resolveProjectDir(dir), { insertInto: o.insert, force: o.force });
      for (const f of r.written) console.log(`wrote ${f}`);
      if (r.inserted) console.log(`inserted into artboard "${r.inserted.artboard}" of ${r.inserted.entry}`);
      else if (r.snippet) console.log(`\nAdd to <head>:  <link rel="stylesheet" href="blocks/${block}.css" />\nAdd to an artboard:\n${r.snippet}`);
    } catch (err) { fail(err); }
  });

program
  .command("document [dir]")
  .description("Combine artboards into one multi-page PDF with optional master page and page numbers")
  .requiredOption("-o, --out <file.pdf>")
  .option("--pages <ids>", "Comma-separated artboard ids in page order (default: all)")
  .option("--numbers <template>", 'Page numbers, e.g. "Page {n} of {total}"')
  .option("--number-position <pos>", "bottom-center (default) | bottom-left | bottom-right | top-center | top-left | top-right")
  .option("--skip-numbers <n>", "Leading pages without a number (cover)")
  .option("--master <file.html>", "HTML laid over every page; supports {{page}} {{total}} {{id}}")
  .option("--title <text>").option("--author <text>")
  .action(async (dir, o) => {
    try {
      const r = await buildDocument({
        projectDir: resolveProjectDir(dir), outPath: o.out, pages: o.pages?.split(",").map((x: string) => x.trim()), numbers: o.numbers,
        numberPosition: o.numberPosition as NumberPosition | undefined, skipNumbers: num(o.skipNumbers), master: o.master, title: o.title, author: o.author,
        onWarning: (m) => console.error(`warning: ${m}`),
      });
      console.log(`${r.output}  (${r.pages} page${r.pages === 1 ? "" : "s"}: ${r.ids.join(", ")})`);
    } catch (err) { fail(err); }
  });

program
  .command("cmyk <pdf>")
  .description("Convert a PDF to CMYK for print (needs Ghostscript); --pdfx stamps PDF/X with an output intent")
  .option("--pdfx <1a|3|4>", "Make it PDF/X-1a:2001, PDF/X-3:2002 or PDF/X-4")
  .option("--profile <file.icc>", "CMYK ICC profile (e.g. ISO Coated v2); default: Ghostscript's generic CMYK")
  .option("--title <text>")
  .option("--condition <text>", "Output condition text")
  .option("-o, --out <file.pdf>")
  .action((pdf, o) => {
    try {
      const r = convertToCmyk({ input: pdf, output: o.out, pdfx: o.pdfx as PdfxLevel | undefined, profile: o.profile, title: o.title, condition: o.condition });
      console.log(`${r.output}  ${(r.bytes / 1024).toFixed(1)} KB${r.pdfx ? `  PDF/X-${r.pdfx}` : ""}`);
      if (r.bundledProfile) console.error("note: used Ghostscript's generic CMYK profile. For press-accurate color pass --profile with your printer's ICC (e.g. FOGRA39).");
      const c = inspectPdfColor(r.output);
      if (c.deviceRgb) console.error("warning: the output still references RGB color spaces.");
    } catch (err) { fail(err); }
  });

program
  .command("diff <before> <after>")
  .description("Compare two images: percent changed, where, and a red-highlight diff image. Exit 1 when over --max-changed")
  .option("-o, --out <file.png>", "Write the diff image")
  .option("--side-by-side", "Diff image shows before | diff | after")
  .option("--threshold <0-255>", "Per-channel tolerance (default 8)")
  .option("--max-changed <percent>", "Allowed percent of changed pixels (default 0)")
  .option("--json")
  .action(async (before, after, o) => {
    try {
      const r = await diffImages({ before, after, output: o.out, sideBySide: o.sideBySide, threshold: num(o.threshold), maxChangedPercent: num(o.maxChanged) });
      if (o.json) console.log(JSON.stringify(r, null, 2));
      else if (r.sizeMismatch) console.log(`Size differs: ${r.sizeMismatch.before.join("×")} vs ${r.sizeMismatch.after.join("×")}`);
      else if (r.identical) console.log("Identical");
      else console.log(`${r.changedPercent}% changed (${r.changedPixels} px), RMSE ${r.rmse}, max delta ${r.maxDelta}${r.bounds ? `, within ${r.bounds.width}×${r.bounds.height} at ${r.bounds.x},${r.bounds.y}` : ""}${r.output ? `\n${r.output}` : ""}`);
      if (!r.ok) process.exit(1);
    } catch (err) { fail(err); }
  });

fontsCmd
  .command("list [dir]")
  .description("List the @font-face rules in the project: family, weight, style, size, and whether the family is used")
  .option("--json")
  .action((dir, o) => {
    try {
      const fonts = listFonts(resolveProjectDir(dir));
      if (o.json) return console.log(JSON.stringify(fonts, null, 2));
      if (fonts.length === 0) return console.log("No @font-face rules found.");
      for (const f of fonts) {
        console.log(`${f.family.padEnd(22)} ${String(f.weight).padEnd(5)} ${f.style.padEnd(7)} ${f.exists ? `${((f.bytes ?? 0) / 1024).toFixed(1)} KB`.padEnd(10) : "MISSING".padEnd(10)} ${f.used ? "used  " : "unused"}  ${f.file ?? f.url}`);
      }
    } catch (err) { fail(err); }
  });
fontsCmd
  .command("remove <family> [dir]")
  .description("Remove a family's @font-face rules and its files (optionally one weight/style)")
  .option("--weight <n>")
  .option("--style <normal|italic>")
  .option("--keep-files", "Leave the font files on disk")
  .action((family, dir, o) => {
    try {
      const r = removeFont(resolveProjectDir(dir), family, { weight: o.weight, style: o.style, keepFiles: o.keepFiles });
      console.log(`Removed ${r.removedFaces} @font-face rule(s), deleted ${r.deletedFiles.length} file(s)`);
      for (const w of r.warnings) console.error(`warning: ${w}`);
    } catch (err) { fail(err); }
  });
fontsCmd
  .command("subset [dir]")
  .description("Shrink font files to the characters your project uses (keeps Indic shaping); originals go to assets/fonts/original/")
  .option("--family <name>")
  .option("--text <chars>", "Extra characters to keep (e.g. text added by scripts)")
  .option("--no-ascii", "Do not keep printable ASCII")
  .option("--no-backup", "Do not keep the originals")
  .option("--dry-run")
  .option("--json")
  .action(async (dir, o) => {
    try {
      const r = await subsetFonts({ projectDir: resolveProjectDir(dir), family: o.family, extraText: o.text, keepAscii: o.ascii, backup: o.backup, dryRun: o.dryRun });
      if (o.json) return console.log(JSON.stringify(r, null, 2));
      const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
      for (const x of r.results) console.log(`${x.file}  ${kb(x.before)} -> ${kb(x.after)}${x.skipped ? `  [${x.skipped}]` : ""}`);
      console.log(`\n${o.dryRun ? "Would save" : "Saved"} ${kb(r.totalBefore - r.totalAfter)} of ${kb(r.totalBefore)} keeping ${r.chars} characters`);
      for (const w of r.warnings) console.error(`warning: ${w}`);
    } catch (err) { fail(err); }
  });

program
  .command("preview [dir]")
  .description("Start local Web Studio UI with live reload")
  .option("-p, --port <number>", "Port number", "4400")
  .action((dir, opts) => {
    const targetDir = resolveProjectDir(dir);
    startPreviewServer(targetDir, Number(opts.port));
  });

program
  .command("mcp [dir]")
  .description("Start mandatory stdio MCP server for AI agents")
  .action(async (dir) => {
    await startMcpServer(dir);
  });

program.parse();
