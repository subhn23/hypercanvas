#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { compressImages } from "./core/compress.js";
import { addGoogleFont } from "./core/fonts.js";
import { listPresets } from "./core/presets.js";
import { runPreflight } from "./core/preflight.js";
import { checkProject, loadProjectConfig, resolveProjectDir } from "./core/project.js";
import { type OutputFormat } from "./core/presets.js";
import { renderProject } from "./core/renderer.js";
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
  .description("Render artboard(s) to PNG, JPEG, WebP, or PDF")
  .requiredOption("-o, --out <path>", "Output file path (a directory with --all)")
  .option("--at <artboard>", "Specific artboard ID")
  .option("--all", "Render every artboard into the --out directory as <project>-<id>.<ext>")
  .option("--format <format>", "png | jpeg | webp | pdf (default: from file extension or preset)")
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
      if (!["png", "jpeg", "webp", "pdf"].includes(f)) {
        fail(`Invalid --format value: ${opts.format} (use png, jpeg, webp or pdf)`);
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
