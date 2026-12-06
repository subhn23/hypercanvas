import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { diffImages } from "../dist/core/diff.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-df-"));
async function img(dir, name, w, h, rects = [], bg = "#ffffff") {
  const f = path.join(dir, name);
  await sharp({ create: { width: w, height: h, channels: 3, background: bg } })
    .composite(await Promise.all(rects.map(async (r) => ({ input: await sharp({ create: { width: r.w, height: r.h, channels: 3, background: r.c } }).png().toBuffer(), left: r.x, top: r.y }))))
    .png().toFile(f);
  return f;
}

test("identical images: identical, 0%, ok", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 100, 80, [{ x: 10, y: 10, w: 30, h: 20, c: "#ff0000" }]);
  const b = await img(d, "b.png", 100, 80, [{ x: 10, y: 10, w: 30, h: 20, c: "#ff0000" }]);
  const r = await diffImages({ before: a, after: b });
  assert.equal(r.identical, true);
  assert.equal(r.changedPixels, 0);
  assert.equal(r.ok, true);
  assert.equal(r.bounds, undefined);
});

test("a moved rectangle: exact pixel count, bounds, region map and failing ok", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 100, 100, [{ x: 0, y: 0, w: 20, h: 20, c: "#000000" }]);
  const b = await img(d, "b.png", 100, 100, [{ x: 0, y: 0, w: 20, h: 20, c: "#000000" }, { x: 60, y: 70, w: 10, h: 10, c: "#0000ff" }]);
  const r = await diffImages({ before: a, after: b });
  assert.equal(r.changedPixels, 100);
  assert.equal(r.changedPercent, 1);
  assert.deepEqual(r.bounds, { x: 60, y: 70, width: 10, height: 10 });
  assert.equal(r.identical, false);
  assert.equal(r.ok, false);
  // 8x8 grid on 100px: cell ~12.5px; the box lies in rows 5-6, cols 4-5 and nowhere else
  const hot = [];
  r.regions.percent.forEach((row, y) => row.forEach((v, x) => v > 0 && hot.push([y, x])));
  assert.ok(hot.length >= 1 && hot.every(([y, x]) => y >= 5 && y <= 6 && x >= 4 && x <= 5), JSON.stringify(hot));
  assert.ok(r.regions.percent.flat().reduce((s, v) => s + v, 0) > 0);
  assert.equal((await diffImages({ before: a, after: b, maxChangedPercent: 1 })).ok, true);
  assert.equal((await diffImages({ before: a, after: b, maxChangedPercent: 0.5 })).ok, false);
});

test("threshold absorbs small noise but not real changes", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 50, 50, [], "#808080");
  const near = await img(d, "n.png", 50, 50, [], "#858585"); // delta 5
  const far = await img(d, "f.png", 50, 50, [], "#999999"); // delta 25
  assert.equal((await diffImages({ before: a, after: near })).changedPixels, 0, "5 < default threshold 8");
  assert.equal((await diffImages({ before: a, after: near })).identical, false, "…but not bit-identical");
  assert.equal((await diffImages({ before: a, after: near, threshold: 3 })).changedPercent, 100);
  assert.equal((await diffImages({ before: a, after: far })).changedPercent, 100);
  const r = await diffImages({ before: a, after: far });
  assert.equal(r.maxDelta, 25);
  assert.ok(Math.abs(r.rmse - Math.sqrt((25 ** 2 * 3) / 4)) < 0.01, `rmse ${r.rmse}`);
});

test("size mismatch is reported, not thrown; bad input errors", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 50, 50);
  const b = await img(d, "b.png", 60, 50);
  const r = await diffImages({ before: a, after: b });
  assert.deepEqual(r.sizeMismatch, { before: [50, 50], after: [60, 50] });
  assert.equal(r.ok, false);
  await assert.rejects(diffImages({ before: path.join(d, "none.png"), after: a }), /not found/);
  await assert.rejects(diffImages({ before: a, after: a, threshold: 300 }), /Invalid threshold/);
  await assert.rejects(diffImages({ before: a, after: a, maxChangedPercent: -1 }), /Invalid maxChangedPercent/);
});

test("alpha changes count; diff image highlights exactly the changed pixels in red", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 40, 40, [{ x: 5, y: 5, w: 10, h: 10, c: "#00ff00" }]);
  const b = await img(d, "b.png", 40, 40, [{ x: 5, y: 5, w: 10, h: 10, c: "#00ff00" }, { x: 25, y: 25, w: 5, h: 5, c: "#000000" }]);
  const out = path.join(d, "out", "diff.png");
  const r = await diffImages({ before: a, after: b, output: out });
  assert.equal(r.output, out);
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
  assert.deepEqual(px(27, 27), [255, 0, 60]);
  const bg = px(1, 1);
  assert.ok(bg[0] === bg[1] && bg[1] === bg[2] && bg[0] > 180, `unchanged pixels are light gray ${bg}`);
  let red = 0;
  for (let i = 0; i < data.length; i += 3) if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 60) red++;
  assert.equal(red, 25);
  // transparent vs opaque
  const t = path.join(d, "t.png");
  await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toFile(t);
  const o = path.join(d, "o.png");
  await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toFile(o);
  assert.equal((await diffImages({ before: t, after: o })).changedPercent, 100);
});

test("side-by-side output is three panels wide", async () => {
  const d = tmp();
  const a = await img(d, "a.png", 30, 20);
  const b = await img(d, "b.png", 30, 20, [{ x: 0, y: 0, w: 5, h: 5, c: "#ff0000" }]);
  const out = path.join(d, "s.png");
  await diffImages({ before: a, after: b, output: out, sideBySide: true });
  const m = await sharp(out).metadata();
  assert.deepEqual([m.width, m.height], [30 * 3 + 16, 20]);
});
