import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { renderProject } from "../dist/core/renderer.js";
import { exportSvg } from "../dist/core/svg-export.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const MUKTA = path.join(here, "fixtures", "mukta");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-svg-"));

let browser;
const getBrowser = async () => (browser ??= await chromium.launch({ headless: true }));
after(async () => browser?.close());

function project(artboardsHtml, { css = "", files = {}, head = "" } = {}) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="styles.css">${head}</head><body>${artboardsHtml}</body></html>`
  );
  fs.writeFileSync(path.join(dir, "styles.css"), `body{margin:0;background:#ddd;font-family:sans-serif}${css}`);
  fs.writeFileSync(path.join(dir, "hypercanvas.json"), JSON.stringify({ name: "demo", version: "1", entry: "index.html" }));
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), data);
  }
  return dir;
}

/** Render an SVG file in Chromium (as a top-level document) to PNG. */
async function renderSvg(file, w, h) {
  const page = await (await getBrowser()).newPage({ viewport: { width: w, height: h } });
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  const buf = await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } });
  await page.close();
  return buf;
}
/** Root-mean-square pixel difference (0-255) between two images. */
async function rmse(a, b) {
  const [A, B] = await Promise.all([a, b].map((x) => sharp(x).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.equal(A.info.width, B.info.width);
  assert.equal(A.info.height, B.info.height);
  let sum = 0;
  for (let i = 0; i < A.data.length; i++) sum += (A.data[i] - B.data[i]) ** 2;
  return Math.sqrt(sum / A.data.length);
}
async function pngOf(dir, id, w, h) {
  const out = path.join(dir, "ref.png");
  await renderProject({ projectDir: dir, outPath: out, artboardId: id });
  return fs.readFileSync(out);
}

const AB = (id, w, h, inner, style = "") =>
  `<div class="artboard" data-artboard="${id}" data-width="${w}" data-height="${h}" style="width:${w}px;height:${h}px;${style}">${inner}</div>`;

test("native: an artboard that is a single inline <svg> exports as clean vector SVG", async () => {
  const svgInner = `<svg viewBox="0 0 300 200" width="300" height="200"><rect width="300" height="200" fill="#254065"/><circle class="dot" cx="150" cy="100" r="60"/><path d="M20 180 L280 180" stroke="#fff" stroke-width="6"/></svg>`;
  const dir = project(AB("logo", 300, 200, svgInner), { css: ".dot{fill:#c62828}" });
  const out = path.join(dir, "logo.svg");
  const files = await exportSvg({ projectDir: dir, outPath: out });
  assert.equal(files[0].mode, "native");
  const svg = fs.readFileSync(out, "utf-8");
  assert.doesNotMatch(svg, /foreignObject/);
  assert.match(svg, /<circle|<path/);
  assert.match(svg, /viewBox="0 0 300 200"/);
  assert.match(svg, /#c62828/i, "the class-based CSS must be carried over");
  const diff = await rmse(await renderSvg(out, 300, 200), await pngOf(dir, "logo", 300, 200));
  assert.ok(diff < 2, `native SVG should match the HTML render (RMSE ${diff.toFixed(2)})`);
});

test("native: artboard background color and an offset/smaller svg are preserved", async () => {
  const svgInner = `<svg viewBox="0 0 100 100" width="100" height="100" style="position:absolute;left:50px;top:30px"><circle cx="50" cy="50" r="50" fill="#0a7690"/></svg>`;
  const dir = project(AB("badge", 200, 160, svgInner, "position:relative;background:#f4f7fb"));
  const out = path.join(dir, "badge.svg");
  const [f] = await exportSvg({ projectDir: dir, outPath: out });
  assert.equal(f.mode, "native");
  const svg = fs.readFileSync(out, "utf-8");
  assert.match(svg, /<rect[^>]*fill="#f4f7fb"|#f4f7fb/i, "background kept");
  const diff = await rmse(await renderSvg(out, 200, 160), await pngOf(dir, "badge", 200, 160));
  assert.ok(diff < 2, `RMSE ${diff.toFixed(2)}`);
});

test("foreignobject: HTML artboard with text, gradient, image and custom font round-trips", async () => {
  const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#e33" } }).png().toBuffer();
  const html = AB("card", 400, 240,
    `<h1 class="title" style="margin:0;padding:24px;font-size:40px">नमस्ते Hello</h1><img src="assets/dot.png" style="position:absolute;right:20px;bottom:20px;width:40px;height:40px"><div style="position:absolute;left:24px;bottom:24px;width:80px;height:30px;background:url(assets/dot.png) center/cover"></div>`,
    "position:relative;background:linear-gradient(135deg,#254065,#0a7690);color:#fff");
  const dir = project(html, {
    css: ".title{font-family:Mukta,sans-serif}",
    head: `<link rel="stylesheet" href="fonts.css">`,
    files: { "assets/dot.png": png },
  });
  fs.cpSync(MUKTA, dir, { recursive: true });
  const out = path.join(dir, "card.svg");
  const warnings = [];
  const [f] = await exportSvg({ projectDir: dir, outPath: out, onWarning: (m) => warnings.push(m) });
  assert.equal(f.mode, "foreignobject");
  assert.ok(warnings.some((w) => /foreignObject.*not editable/i.test(w)), warnings.join("|"));
  const svg = fs.readFileSync(out, "utf-8");
  assert.match(svg, /<foreignObject/);
  assert.doesNotMatch(svg, /file:\/\//, "no absolute file URLs may remain");
  assert.doesNotMatch(svg, /src="assets\//, "images must be inlined");
  assert.doesNotMatch(svg, /url\("?assets\//, "css assets must be inlined");
  assert.match(svg, /data:image\/png;base64/);
  assert.match(svg, /data:font\/woff2;base64/);
  const diff = await rmse(await renderSvg(out, 400, 240), await pngOf(dir, "card", 400, 240));
  assert.ok(diff < 3, `foreignObject SVG should match the HTML render (RMSE ${diff.toFixed(2)})`);
});

test("foreignobject: rules targeting body/html still apply (font inherited from body)", async () => {
  const dir = project(AB("t", 300, 100, `<p style="margin:0;padding:10px;font-size:28px">Inherited</p>`, "background:#fff;color:#c00"), {
    css: "body{font-family:Georgia,serif;color:#c00}",
  });
  const out = path.join(dir, "t.svg");
  await exportSvg({ projectDir: dir, outPath: out });
  const diff = await rmse(await renderSvg(out, 300, 100), await pngOf(dir, "t", 300, 100));
  assert.ok(diff < 3, `RMSE ${diff.toFixed(2)}`);
});

test("mode: native fails with a clear reason; foreignobject can be forced; auto picks per artboard", async () => {
  const dir = project(
    AB("vec", 100, 100, `<svg viewBox="0 0 10 10" width="100" height="100"><rect width="10" height="10"/></svg>`) +
      AB("html", 100, 100, `<p>hi</p>`)
  );
  await assert.rejects(
    exportSvg({ projectDir: dir, outPath: path.join(dir, "x.svg"), artboardId: "html", mode: "native" }),
    /cannot be exported as native SVG: the artboard contains more than a single inline <svg>/
  );
  const forced = await exportSvg({ projectDir: dir, outPath: path.join(dir, "f.svg"), artboardId: "vec", mode: "foreignobject" });
  assert.equal(forced[0].mode, "foreignobject");
  const auto = await exportSvg({ projectDir: dir, outPath: path.join(dir, "out"), all: true });
  assert.deepEqual(
    Object.fromEntries(auto.map((f) => [f.artboard, f.mode])),
    { vec: "native", html: "foreignobject" }
  );
  await assert.rejects(exportSvg({ projectDir: dir, outPath: "x.svg", mode: "bogus" }), /Invalid SVG mode/);
});

test("--all naming, multiple artboards without --all, and unknown artboard", async () => {
  const dir = project(AB("a", 50, 50, `<p>a</p>`) + AB("b", 50, 50, `<p>b</p>`));
  const all = await exportSvg({ projectDir: dir, outPath: path.join(dir, "exports"), all: true });
  assert.deepEqual(all.map((f) => path.basename(f.file)).sort(), ["demo-a.svg", "demo-b.svg"]);
  const multi = await exportSvg({ projectDir: dir, outPath: path.join(dir, "set.svg") });
  assert.deepEqual(multi.map((f) => path.basename(f.file)).sort(), ["set-a.svg", "set-b.svg"]);
  await assert.rejects(exportSvg({ projectDir: dir, outPath: "x.svg", artboardId: "zzz" }), /Artboard "zzz" not found/);
});

test("render -o x.svg goes through the normal render entry point", async () => {
  const dir = project(AB("a", 60, 60, `<svg viewBox="0 0 6 6" width="60" height="60"><rect width="6" height="6" fill="red"/></svg>`));
  const warnings = [];
  const files = await renderProject({ projectDir: dir, outPath: path.join(dir, "o.svg"), scale: 2, onWarning: (m) => warnings.push(m) });
  assert.equal(path.basename(files[0]), "o.svg");
  assert.ok(warnings.some((w) => /ignored for SVG/.test(w)));
  assert.match(fs.readFileSync(files[0], "utf-8"), /^<svg /);
});

test("external stylesheets/assets are reported, not silently dropped", async () => {
  const dir = project(AB("a", 60, 60, `<p>x</p>`), {
    head: `<link rel="stylesheet" href="https://example.invalid/x.css">`,
  });
  const warnings = [];
  await exportSvg({ projectDir: dir, outPath: path.join(dir, "o.svg"), onWarning: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => /External stylesheet not embedded/.test(w)), warnings.join("|"));
});
