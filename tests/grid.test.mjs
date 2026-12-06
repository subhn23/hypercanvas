import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { checkGrid, columnEdges, configuredGrid, gridOverlayCss, validateGrid } from "../dist/core/grid.js";
import { renderProject } from "../dist/core/renderer.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-gr-"));
function project(body, config = {}) {
  const d = tmp();
  fs.writeFileSync(path.join(d, "hypercanvas.json"), JSON.stringify({ name: "g", version: "1.0.0", entry: "index.html", ...config }));
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>*{margin:0;padding:0;box-sizing:border-box}.artboard{position:relative;width:400px;height:200px;background:#fff;font:14px/20px Helvetica,Arial,sans-serif}.t{position:absolute}</style></head><body>${body}</body></html>`);
  return d;
}
const AB = (inner) => `<div class="artboard" data-artboard="a" data-width="400" data-height="200">${inner}</div>`;

test("columnEdges math and validation", () => {
  assert.deepEqual(columnEdges(400, { columns: 4, gutter: 20, margin: 20 }), [
    { x: 20, width: 75 }, { x: 115, width: 75 }, { x: 210, width: 75 }, { x: 305, width: 75 },
  ]);
  assert.deepEqual(columnEdges(300, { baseline: 10 }), []);
  assert.throws(() => validateGrid({}), /needs columns/);
  assert.throws(() => validateGrid({ columns: 0 }), /Invalid grid columns/);
  assert.throws(() => validateGrid({ columns: 2.5 }), /whole number/);
  assert.throws(() => validateGrid({ baseline: 1 }), /Invalid grid baseline/);
  assert.throws(() => validateGrid({ columns: 5, gutter: 100 }, 300), /does not fit/);
  assert.throws(() => columnEdges(100, { columns: 10, gutter: 20 }), /does not fit/);
});

test("configuredGrid reads and validates hypercanvas.json", () => {
  assert.equal(configuredGrid(project(AB(""))), undefined);
  assert.deepEqual(configuredGrid(project(AB(""), { grid: { columns: 3, baseline: 20 } })), { columns: 3, baseline: 20 });
  assert.throws(() => configuredGrid(project(AB(""), { grid: { columns: -1 } })), /Invalid grid/);
});

test("overlay: columns are tinted, baselines drawn, only when requested (rendered pixels)", async () => {
  const grid = { columns: 4, gutter: 20, margin: 20, baseline: 20, baselineOffset: 0 };
  const d = project(AB(""), { grid });
  const out = tmp();
  await renderProject({ projectDir: d, outPath: path.join(out, "with.png"), grid });
  await renderProject({ projectDir: d, outPath: path.join(out, "without.png") });
  const px = async (f) => { const { data, info } = await sharp(path.join(out, f)).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)]; };
  const w = await px("with.png");
  const n = await px("without.png");
  assert.deepEqual(n(50, 50), [255, 255, 255]);
  const inCol = w(50, 50); // column 1 spans 20-95, y=50 is mid-line (not a baseline row)
  assert.ok(inCol[0] === 255 && inCol[1] < 240 && inCol[2] < 250, `column tint ${inCol}`);
  assert.deepEqual(w(100, 50), [255, 255, 255], "gutter (95-115) is untinted");
  const line = w(100, 19); // baseline at y=19..20 in the gutter
  assert.ok(line[0] < 120 && line[2] > 200, `baseline hairline ${line}`);
  assert.deepEqual(w(100, 10), [255, 255, 255], "between baselines is clear");
  // baseline offset shifts the lines
  const shifted = tmp();
  await renderProject({ projectDir: d, outPath: path.join(shifted, "s.png"), grid: { baseline: 20, baselineOffset: 5 } });
  const { data, info } = await sharp(path.join(shifted, "s.png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
  assert.ok(at(100, 24)[0] < 120, "line moved to y=24");
  assert.deepEqual(at(100, 19), [255, 255, 255]);
});

test("overlay also works in PDF (renders) and rejects an invalid grid", async () => {
  const d = project(AB(""));
  const out = tmp();
  await renderProject({ projectDir: d, outPath: path.join(out, "g.pdf"), grid: { columns: 3, baseline: 20 } });
  assert.ok(fs.statSync(path.join(out, "g.pdf")).size > 500);
  await assert.rejects(renderProject({ projectDir: d, outPath: path.join(out, "x.png"), grid: { columns: 0 } }), /Invalid grid/);
});

test("checkGrid: aligned text passes; off-baseline and off-column text is reported with details", async () => {
  const grid = { columns: 4, gutter: 20, margin: 20, baseline: 20 };
  const good = project(AB(`<p class="t" style="left:20px;top:40px">On grid</p><p class="t" style="left:115px;top:100px">Second column</p>`));
  const ok = await checkGrid(good, grid);
  assert.deepEqual(ok.issues, []);
  assert.equal(ok.checked, 2);

  const bad = project(AB(`<p class="t" id="a" style="left:20px;top:47px">Off baseline</p><p class="t" id="b" style="left:57px;top:60px">Off column</p><p class="t" id="c" style="left:305px;top:80px">Fine</p>`));
  const r = await checkGrid(bad, grid);
  const kinds = r.issues.map((i) => `${i.kind}:${i.text}`).sort();
  assert.deepEqual(kinds, ["off-baseline:Off baseline", "off-column:Off column"]);
  assert.match(r.issues.find((i) => i.kind === "off-baseline").detail, /7px off the 20px baseline/);
  assert.match(r.issues.find((i) => i.kind === "off-column").detail, /nearest column starts at (20|115)px/);
  assert.match(r.issues[0].selector, /p#/);

  // tolerance forgives small deviations; a baseline-only grid skips the column test
  const near = project(AB(`<p class="t" style="left:21px;top:42px">Near</p>`));
  assert.equal((await checkGrid(near, grid, 0.5)).issues.length, 2);
  assert.equal((await checkGrid(near, grid, 3)).issues.length, 0);
  assert.equal((await checkGrid(bad, { baseline: 20 })).issues.every((i) => i.kind === "off-baseline"), true);
  await assert.rejects(checkGrid(bad, { columns: 40, gutter: 50 }), /does not fit/);
});

test("checkGrid honors baselineOffset and line-height (half-leading) correctly", async () => {
  const d = project(AB(`<p class="t" style="left:0;top:35px;line-height:30px">Tall line</p>`));
  // line box top = 35 (the element top); with a 20px grid offset by 15 -> 35 is on the grid
  assert.equal((await checkGrid(d, { baseline: 20, baselineOffset: 15 })).issues.length, 0);
  assert.equal((await checkGrid(d, { baseline: 20, baselineOffset: 0 })).issues.length, 1);
});
