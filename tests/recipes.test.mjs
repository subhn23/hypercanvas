import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { checkProject } from "../dist/core/project.js";
import { runPreflight } from "../dist/core/preflight.js";
import { renderProject } from "../dist/core/renderer.js";
import { exportSvg } from "../dist/core/svg-export.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const RECIPES = path.join(here, "..", "examples", "vector-recipes");
const ARTBOARDS = ["symbols", "gradients", "clip-mask", "filters", "patterns", "text-on-path"];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-rc-"));

let browser;
const getBrowser = async () => (browser ??= await chromium.launch({ headless: true }));
after(async () => browser?.close());

test("the vector-recipes example passes check and preflight with no issues", async () => {
  const check = checkProject(RECIPES);
  assert.deepEqual(check.issues, []);
  assert.deepEqual(check.artboards.map((a) => a.id), ARTBOARDS);
  const pf = await runPreflight({ projectDir: RECIPES });
  assert.deepEqual(pf.issues.filter((i) => i.level === "error"), []);
});

test("every recipe artboard renders to real, varied artwork (not blank)", async () => {
  const out = tmp();
  const files = await renderProject({ projectDir: RECIPES, outPath: out, all: true, format: "png" });
  assert.equal(files.length, ARTBOARDS.length);
  for (const f of files) {
    const { data } = await sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const colors = new Set();
    for (let i = 0; i < data.length; i += 3) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    assert.ok(colors.size > 3, `${path.basename(f)} has only ${colors.size} distinct colours`);
  }
});

test("every recipe artboard exports as native vector SVG that matches its HTML render", async () => {
  const out = tmp();
  const exported = await exportSvg({ projectDir: RECIPES, outPath: out, all: true, mode: "native" });
  assert.equal(exported.length, ARTBOARDS.length);
  const pngs = await renderProject({ projectDir: RECIPES, outPath: path.join(out, "png"), all: true, format: "png" });
  const b = await getBrowser();
  for (const e of exported) {
    assert.equal(e.mode, "native");
    const svg = fs.readFileSync(e.file, "utf-8");
    assert.doesNotMatch(svg, /foreignObject/, e.artboard);
    const page = await b.newPage({ viewport: { width: 480, height: 300 } });
    await page.goto(pathToFileURL(e.file).href);
    const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 480, height: 300 } });
    await page.close();
    const ref = pngs.find((p) => p.endsWith(`-${e.artboard}.png`));
    const [A, B] = await Promise.all([shot, fs.readFileSync(ref)].map((x) => sharp(x).removeAlpha().raw().toBuffer()));
    let sum = 0;
    for (let i = 0; i < A.length; i++) sum += (A[i] - B[i]) ** 2;
    const rmse = Math.sqrt(sum / A.length);
    assert.ok(rmse < 2.5, `${e.artboard}: exported SVG differs from the HTML render (RMSE ${rmse.toFixed(2)})`);
  }
});

// ---------- static check: symbol / reference integrity ----------
function project(body) {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${body}</body></html>`
  );
  return dir;
}
const AB = (inner) => `<div class="artboard" data-artboard="a" data-width="100" data-height="100">${inner}</div>`;
const errors = (dir) => checkProject(dir).issues.filter((i) => i.level === "error").map((i) => i.message);
const warnings = (dir) => checkProject(dir).issues.filter((i) => i.level === "warning").map((i) => i.message);

test("check: <use href=#id> pointing nowhere is an error; a valid one is fine", () => {
  assert.match(errors(project(AB(`<svg><use href="#nope"/></svg>`)))[0], /<use> points to #nope/);
  assert.match(errors(project(AB(`<svg><use xlink:href="#nope2"/></svg>`)))[0], /#nope2/);
  assert.deepEqual(errors(project(AB(`<svg><symbol id="s"><path d="M0 0"/></symbol><use href="#s"/></svg>`))), []);
});

test("check: url(#id) references (fill, clip-path, mask, filter, inline style) are validated", () => {
  const bad = errors(project(AB(`<svg><rect fill="url(#g)" clip-path="url(#c)" style="filter:url(#f)"/></svg>`)));
  assert.equal(bad.length, 3);
  const ok = errors(project(AB(`<svg><linearGradient id="g"/><clipPath id="c"/><filter id="f"/><rect fill="url(#g)" clip-path="url('#c')" style="filter:url(#f)"/></svg>`)));
  assert.deepEqual(ok, []);
});

test("check: the same missing reference is reported once; duplicates ids warn", () => {
  assert.equal(errors(project(AB(`<svg><rect fill="url(#g)"/><circle fill="url(#g)"/></svg>`))).length, 1);
  assert.match(warnings(project(AB(`<svg><g id="x"/><g id="x"/></svg>`)))[0], /Duplicate id "x" \(2 elements\)/);
});

test("check: references inside HTML comments are ignored, and commented-out artboards do not count", () => {
  const dir = project(
    `<!-- <use href="#ghost"/> url(#ghost2) -->` + AB(`<p>x</p>`) + `<!-- <div class="artboard" data-artboard="old" data-width="10" data-height="10"></div> -->`
  );
  const r = checkProject(dir);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.artboards.map((a) => a.id), ["a"]);
});

test("check: external sprite references (sprite.svg#icon) are validated as files, not as fragments", () => {
  const dir = project(AB(`<svg><use href="sprite.svg#icon"/></svg>`));
  assert.match(errors(dir).join("|"), /Broken local asset reference: sprite\.svg#icon/);
  fs.writeFileSync(path.join(dir, "sprite.svg"), `<svg xmlns="http://www.w3.org/2000/svg"><symbol id="icon"/></svg>`);
  assert.deepEqual(errors(dir), []);
});
