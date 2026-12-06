import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { cropImage, flipImage, rotateImage, resolveCrop, parseAspect, parseFocus } from "../dist/core/image.js";
import { gradeImage, gradePixels, parseCube, writeCube, resolveGrade } from "../dist/core/grade.js";
import { resizeAll, outputSize } from "../dist/core/resize.js";
import { detectFaces, facesFocus, faceDetectionAvailable } from "../dist/core/faces.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-rs-"));
const px = async (f, x, y) => {
  const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
};
// 200x100: left half red, right half blue, with a green square at (20,20)-(40,40)
async function fixture(dir, name = "src.png", w = 200, h = 100) {
  const f = path.join(dir, name);
  await sharp({ create: { width: w, height: h, channels: 3, background: "#0000ff" } })
    .composite([
      { input: await sharp({ create: { width: w / 2, height: h, channels: 3, background: "#ff0000" } }).png().toBuffer(), left: 0, top: 0 },
      { input: await sharp({ create: { width: 20, height: 20, channels: 3, background: "#00ff00" } }).png().toBuffer(), left: 20, top: 20 },
    ])
    .png().toFile(f);
  return f;
}
const near = (a, b, t = 3) => a.every((v, i) => Math.abs(v - b[i]) <= t);

test("aspect/focus parsing", () => {
  assert.equal(parseAspect("4:5"), 0.8);
  assert.equal(parseAspect("16/9"), 16 / 9);
  assert.equal(parseAspect(1.5), 1.5);
  assert.throws(() => parseAspect("abc"), /Invalid aspect/);
  assert.throws(() => parseAspect("0:5"), /Invalid aspect/);
  assert.deepEqual(parseFocus("0.5,0.25"), { x: 0.5, y: 0.25 });
  assert.throws(() => parseFocus("2,0.5"), /between 0 and 1/);
  assert.throws(() => parseFocus("nope"), /Invalid focus/);
});

test("resolveCrop: aspect centered, focus clamps to edges, errors on bad rects", () => {
  assert.deepEqual(resolveCrop({ aspect: "1:1" }, 200, 100), { x: 50, y: 0, width: 100, height: 100 });
  assert.deepEqual(resolveCrop({ aspect: "1:1", focus: { x: 0, y: 0.5 } }, 200, 100), { x: 0, y: 0, width: 100, height: 100 });
  assert.deepEqual(resolveCrop({ aspect: "1:1", focus: { x: 1, y: 0.5 } }, 200, 100), { x: 100, y: 0, width: 100, height: 100 });
  assert.deepEqual(resolveCrop({ aspect: "2:1" }, 200, 100), { x: 0, y: 0, width: 200, height: 100 });
  assert.deepEqual(resolveCrop({ aspect: "1:2" }, 200, 100), { x: 75, y: 0, width: 50, height: 100 });
  assert.throws(() => resolveCrop({ rect: { x: 150, y: 0, width: 100, height: 10 } }, 200, 100), /does not fit/);
  assert.throws(() => resolveCrop({ rect: { x: 0, y: 0, width: 0, height: 10 } }, 200, 100), /does not fit/);
  assert.throws(() => resolveCrop({ rect: { x: 0.5, y: 0, width: 10, height: 10 } }, 200, 100), /whole pixels/);
  assert.throws(() => resolveCrop({ size: { width: 300, height: 10 } }, 200, 100), /larger than/);
});

test("crop: rect extracts the exact pixels", async () => {
  const d = tmp();
  const f = await fixture(d);
  const r = await cropImage(f, { rect: { x: 10, y: 10, width: 40, height: 40 } }, path.join(d, "c.png"));
  assert.equal(r.width, 40);
  assert.equal(r.height, 40);
  assert.deepEqual(await px(r.output, 15, 15), [0, 255, 0, 255]); // green square starts at src 20 -> 10 here
  assert.deepEqual(await px(r.output, 2, 2), [255, 0, 0, 255]);
  assert.deepEqual(await px(r.output, 35, 35), [255, 0, 0, 255]);
});

test("crop: aspect + focus keeps the focal side (blue half)", async () => {
  const d = tmp();
  const f = await fixture(d);
  const right = await cropImage(f, { aspect: "1:1", focus: { x: 1, y: 0.5 } }, path.join(d, "r.png"));
  assert.equal(right.width, 100);
  assert.deepEqual(await px(right.output, 50, 50), [0, 0, 255, 255]);
  const left = await cropImage(f, { aspect: "1:1", focus: { x: 0, y: 0.5 } }, path.join(d, "l.png"));
  assert.deepEqual(await px(left.output, 50, 50), [255, 0, 0, 255]);
});

test("crop: EXIF orientation is applied before coordinates are interpreted", async () => {
  const d = tmp();
  const f = path.join(d, "exif.jpg");
  // stored 100x50 (left red/right blue), orientation 6 => displayed 50x100 rotated clockwise (red on top)
  await sharp({ create: { width: 100, height: 50, channels: 3, background: "#0000ff" } })
    .composite([{ input: await sharp({ create: { width: 50, height: 50, channels: 3, background: "#ff0000" } }).png().toBuffer(), left: 0, top: 0 }])
    .jpeg({ quality: 100 }).withMetadata({ orientation: 6 }).toFile(f);
  const r = await cropImage(f, { rect: { x: 0, y: 0, width: 50, height: 50 } }, path.join(d, "o.png"));
  assert.ok(near(await px(r.output, 25, 25), [255, 0, 0, 255], 12), "top of the displayed image is red");
});

test("crop: output format by extension; bad extension and quality rejected", async () => {
  const d = tmp();
  const f = await fixture(d);
  const j = await cropImage(f, { aspect: "1:1" }, path.join(d, "c.jpg"), { quality: 70 });
  assert.equal((await sharp(j.output).metadata()).format, "jpeg");
  await assert.rejects(cropImage(f, { aspect: "1:1" }, path.join(d, "c.bmp")), /Unsupported output/);
  await assert.rejects(cropImage(f, { aspect: "1:1" }, path.join(d, "c.jpg"), { quality: 0 }), /Invalid quality/);
  await assert.rejects(cropImage(path.join(d, "missing.png"), { aspect: "1:1" }), /not found/);
});

test("rotate: 90 swaps dimensions and moves pixels; 45 grows canvas with transparent corners", async () => {
  const d = tmp();
  const f = await fixture(d);
  const r = await rotateImage(f, 90, path.join(d, "r.png"));
  assert.equal(r.width, 100);
  assert.equal(r.height, 200);
  assert.deepEqual(await px(r.output, 50, 20), [255, 0, 0, 255]); // red (left) goes to top
  assert.deepEqual(await px(r.output, 50, 180), [0, 0, 255, 255]);
  const r45 = await rotateImage(f, 45, path.join(d, "r45.png"));
  assert.ok(r45.width > 200 && r45.height > 100);
  assert.equal((await px(r45.output, 0, 0))[3], 0);
  const rj = await rotateImage(f, 45, path.join(d, "r45.jpg"));
  assert.ok(near((await px(rj.output, 0, 0)).slice(0, 3), [255, 255, 255], 4), "jpeg corners fill white");
  await assert.rejects(rotateImage(f, NaN), /Invalid rotation/);
});

test("flip: horizontal mirrors left/right, vertical mirrors top/bottom, none rejected", async () => {
  const d = tmp();
  const f = await fixture(d);
  const h = await flipImage(f, { horizontal: true }, path.join(d, "h.png"));
  assert.deepEqual(await px(h.output, 10, 80), [0, 0, 255, 255]);
  assert.deepEqual(await px(h.output, 190, 80), [255, 0, 0, 255]);
  const v = await flipImage(f, { vertical: true }, path.join(d, "v.png"));
  assert.deepEqual(await px(v.output, 30, 70), [0, 255, 0, 255]); // green at y 20-40 -> 60-80
  assert.deepEqual(await px(v.output, 30, 30), [255, 0, 0, 255]);
  await assert.rejects(flipImage(f, {}), /Choose/);
});

test("grade: pixel math (exposure, contrast, saturation, temperature)", () => {
  const run = (rgb, g) => { const b = Buffer.from([...rgb]); gradePixels(b, 3, g); return [...b]; };
  assert.deepEqual(run([100, 150, 200], {}), [100, 150, 200]);
  // +1 stop in linear light: 128 -> linear 0.2158 -> x2 = 0.4316 -> sRGB 0.688 => 175
  assert.ok(Math.abs(run([128, 128, 128], { exposure: 1 })[0] - 175) <= 2);
  assert.ok(run([128, 128, 128], { exposure: -1 })[0] < 100);
  assert.deepEqual(run([255, 255, 255], { exposure: 2 }), [255, 255, 255]);
  assert.deepEqual(run([0, 0, 0], { exposure: 2 }), [0, 0, 0]);
  // contrast pivots about mid gray
  const hi = run([192, 192, 192], { contrast: 50 })[0];
  const lo = run([64, 64, 64], { contrast: 50 })[0];
  assert.ok(hi > 192 && lo < 64);
  assert.ok(Math.abs(run([128, 128, 128], { contrast: 50 })[0] - 128) <= 1);
  // saturation -100 = luma gray (R=G=B), +ve increases chroma
  const gray = run([200, 100, 50], { saturation: -100 });
  assert.equal(gray[0], gray[1]);
  assert.equal(gray[1], gray[2]);
  const sat = run([200, 100, 50], { saturation: 50 });
  assert.ok(sat[0] - sat[2] > 150);
  // temperature warm raises R, lowers B
  const warm = run([128, 128, 128], { temperature: 100 });
  assert.ok(warm[0] > 128 && warm[2] < 128);
  const cool = run([128, 128, 128], { temperature: -100 });
  assert.ok(cool[0] < 128 && cool[2] > 128);
});

test("grade: alpha untouched in RGBA; presets resolve; bad values rejected", async () => {
  const b = Buffer.from([100, 100, 100, 77]);
  gradePixels(b, 4, { exposure: 1 });
  assert.equal(b[3], 77);
  assert.equal(resolveGrade({ preset: "bw", contrast: 0 }).contrast, 0);
  assert.throws(() => resolveGrade({ preset: "nope" }), /Unknown grade preset/);
  assert.throws(() => resolveGrade({ contrast: 500 }), /Invalid contrast/);
  assert.throws(() => resolveGrade({ exposure: NaN }), /Invalid exposure/);
});

test("grade: end-to-end file preserves transparency and size, bw preset desaturates", async () => {
  const d = tmp();
  const f = await fixture(d);
  const r = await gradeImage(f, { preset: "bw" }, path.join(d, "g.png"));
  assert.equal(r.width, 200);
  const [pr, pg, pb] = await px(r.output, 10, 80);
  assert.ok(Math.abs(pr - pg) <= 1 && Math.abs(pg - pb) <= 1);
  const t = path.join(d, "t.png");
  await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toFile(t);
  const g2 = await gradeImage(t, { exposure: 1 }, path.join(d, "t2.png"));
  assert.ok(Math.abs((await px(g2.output, 5, 5))[3] - 128) <= 1);
});

test("grade: sharpen increases edge contrast", async () => {
  const d = tmp();
  const f = await fixture(d);
  const r = await gradeImage(f, { sharpen: 100 }, path.join(d, "s.png"));
  const edge = (await px(r.output, 99, 80))[0] - (await px(r.output, 101, 80))[0];
  assert.ok(edge >= 250, "red/blue edge stays sharp"); // unchanged ≥ original contrast
  assert.notDeepEqual(await px(r.output, 98, 80), await px(f, 98, 80));
});

test("LUT: identity is a no-op, invert inverts, strength blends, parse errors are clear", async () => {
  const id = parseCube(writeCube(9, (r, g, b) => [r, g, b]));
  const buf = Buffer.from([10, 120, 250, 200, 30, 77]);
  const orig = Buffer.from(buf);
  gradePixels(buf, 3, { lut: "x" }, id);
  for (let i = 0; i < buf.length; i++) assert.ok(Math.abs(buf[i] - orig[i]) <= 1);
  const inv = parseCube(writeCube(17, (r, g, b) => [1 - r, 1 - g, 1 - b]));
  const b2 = Buffer.from([0, 255, 100]);
  gradePixels(b2, 3, { lut: "x" }, inv);
  assert.deepEqual([...b2].map((v, i) => Math.abs(v - [255, 0, 155][i]) <= 2), [true, true, true]);
  const b3 = Buffer.from([0, 0, 0]);
  gradePixels(b3, 3, { lut: "x", lutStrength: 0.5 }, inv);
  assert.ok(Math.abs(b3[0] - 128) <= 2);
  assert.throws(() => parseCube("LUT_3D_SIZE 2\n0 0 0\n"), /needs 8/);
  assert.throws(() => parseCube("0 0 0"), /LUT_3D_SIZE/);
  assert.throws(() => parseCube("LUT_1D_SIZE 4"), /1D LUTs/);
  const d = tmp();
  const f = await fixture(d);
  fs.writeFileSync(path.join(d, "inv.cube"), writeCube(17, (r, g, b) => [1 - r, 1 - g, 1 - b]));
  const out = await gradeImage(f, { lut: path.join(d, "inv.cube") }, path.join(d, "l.png"));
  assert.ok(near(await px(out.output, 10, 80), [0, 255, 255, 255], 3));
  await assert.rejects(gradeImage(f, { lut: path.join(d, "none.cube") }), /LUT file not found/);
});

test("resize-all: exact sizes for default ratios, all strategies", async () => {
  assert.deepEqual(outputSize(16 / 9, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize(9 / 16, 1080), { width: 1080, height: 1920 });
  assert.deepEqual(outputSize(0.8, 1080), { width: 1080, height: 1350 });
  const d = tmp();
  const f = await fixture(d, "m.png", 400, 300);
  for (const strategy of ["attention", "entropy", "center", "blur", "contain"]) {
    const res = await resizeAll({ input: f, outDir: path.join(d, strategy), size: 200, strategy, onWarning: () => {} });
    assert.deepEqual(res.map((r) => [r.width, r.height]), [[200, 200], [200, 250], [200, 356], [356, 200]], strategy);
    assert.ok(res.every((r) => fs.existsSync(r.output)));
  }
});

test("resize-all: focus picks the right region; contain pads; warns on upscale", async () => {
  const d = tmp();
  const f = await fixture(d, "m.png", 400, 200);
  const warnings = [];
  const left = await resizeAll({ input: f, outDir: d, ratios: ["1:1"], size: 100, focus: { x: 0, y: 0.5 }, onWarning: (m) => warnings.push(m) });
  assert.deepEqual(await px(left[0].output, 50, 50), [255, 0, 0, 255]);
  const right = await resizeAll({ input: f, outDir: path.join(d, "r"), ratios: ["1:1"], size: 100, focus: { x: 1, y: 0.5 } });
  assert.deepEqual(await px(right[0].output, 50, 50), [0, 0, 255, 255]);
  assert.equal(warnings.length, 0);
  const pad = await resizeAll({ input: f, outDir: path.join(d, "p"), ratios: ["1:1"], size: 100, strategy: "contain", background: "#00ff00" });
  assert.deepEqual(await px(pad[0].output, 50, 5), [0, 255, 0, 255]);
  const up = await resizeAll({ input: f, outDir: path.join(d, "u"), ratios: ["1:1"], size: 1000, strategy: "center", onWarning: (m) => warnings.push(m) });
  assert.equal(up[0].width, 1000);
  assert.match(warnings[0], /upscaled/);
  await assert.rejects(resizeAll({ input: f, outDir: d, strategy: "focus" }), /needs a focal point/);
  await assert.rejects(resizeAll({ input: f, outDir: d, size: 5 }), /Invalid size/);
  await assert.rejects(resizeAll({ input: f, outDir: d, ratios: ["zzz"] }), /Invalid aspect/);
});

test("faces: union focus math; detector runs on a face-free image (macOS)", async (t) => {
  assert.equal(facesFocus([]), undefined);
  const u = facesFocus([{ x: 0.1, y: 0.1, width: 0.2, height: 0.2, confidence: 1 }, { x: 0.7, y: 0.5, width: 0.2, height: 0.3, confidence: 1 }]);
  assert.ok(Math.abs(u.x - 0.5) < 1e-9 && Math.abs(u.y - 0.45) < 1e-9);
  if (!faceDetectionAvailable()) return t.skip("Swift/Vision not available");
  const d = tmp();
  const f = await fixture(d, "nf.png", 300, 300);
  assert.deepEqual(await detectFaces(f), []);
});

import { cutoutImage } from "../dist/core/cutout.js";

test("cutout: clear errors for missing input and non-PNG output", async () => {
  const d = tmp();
  await assert.rejects(cutoutImage(path.join(d, "none.png")), /not found/);
  const f = await fixture(d);
  await assert.rejects(cutoutImage(f, path.join(d, "o.jpg")), /must be a \.png/);
});

test("cutout: removes a dark background around a real photo (uses a macOS system picture)", async (t) => {
  const src = "/Library/User Pictures/Animals/Eagle.heic";
  if (!fs.existsSync(src) || !fs.existsSync("/opt/homebrew/bin/hyperframes")) return t.skip("needs macOS sample + hyperframes CLI");
  const d = tmp();
  const png = path.join(d, "eagle.png");
  try { execFileSync("sips", ["-s", "format", "png", src, "--out", png], { stdio: "ignore" }); } catch { return t.skip("sips cannot convert the sample"); }
  const r = await cutoutImage(png, path.join(d, "cut.png"));
  assert.equal((await px(r.output, 5, 5))[3], 0, "dark corner is transparent");
  assert.equal((await px(r.output, 256, 200))[3], 255, "head is opaque");
});
