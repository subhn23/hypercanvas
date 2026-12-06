import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { renderProject } from "../dist/core/renderer.js";
import { optimizeSvgFiles, optimizeSvgString } from "../dist/core/svgopt.js";
import { textToOutlines } from "../dist/core/text-outline.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const MUKTA = path.join(here, "fixtures", "mukta");
const tmp = (p = "hc-v-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ---------- svg-optimize ----------
const BLOATED = `<?xml version="1.0" encoding="UTF-8"?>
<!-- a comment -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <metadata>junk</metadata>
  <g id="layer1">
    <rect x="10.000000" y="10.000000" width="80.000000" height="80.000000" fill="#ff0000"/>
    <path id="keep-me" d="M 10.123456789 10.123456789 L 90.987654321 90.987654321" stroke="#000000"/>
  </g>
</svg>`;

test("optimizeSvgString shrinks, keeps viewBox and (by default) IDs", () => {
  const out = optimizeSvgString(BLOATED);
  assert.ok(out.length < BLOATED.length);
  assert.match(out, /viewBox="0 0 100 100"/);
  assert.match(out, /id="keep-me"/);
  assert.doesNotMatch(out, /comment|metadata/);
});

test("optimizeSvgString can minify IDs on request", () => {
  assert.doesNotMatch(optimizeSvgString(BLOATED, { minifyIds: true }), /keep-me/);
});

test("optimizeSvgFiles: in place only when smaller; dry-run and out-dir", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "a.svg"), BLOATED);
  fs.writeFileSync(path.join(dir, "bad.svg"), "this is not svg");
  const dry = optimizeSvgFiles({ input: dir, dryRun: true });
  assert.equal(fs.readFileSync(path.join(dir, "a.svg"), "utf-8"), BLOATED);
  assert.ok(dry.totalSaved > 0);
  assert.match(dry.results.find((r) => r.file.endsWith("bad.svg")).note, /skipped/);

  const out = path.join(dir, "out");
  optimizeSvgFiles({ input: dir, outDir: out });
  assert.equal(fs.readFileSync(path.join(dir, "a.svg"), "utf-8"), BLOATED);
  assert.ok(fs.readFileSync(path.join(out, "a.svg"), "utf-8").length < BLOATED.length);

  optimizeSvgFiles({ input: path.join(dir, "a.svg") });
  assert.ok(fs.readFileSync(path.join(dir, "a.svg"), "utf-8").length < BLOATED.length);
  const again = optimizeSvgFiles({ input: path.join(dir, "a.svg") });
  assert.equal(again.results[0].written, false);
});

test("optimizeSvgFiles rejects bad input", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "x.txt"), "x");
  assert.throws(() => optimizeSvgFiles({ input: path.join(dir, "nope.svg") }), /Not found/);
  assert.throws(() => optimizeSvgFiles({ input: path.join(dir, "x.txt") }), /Not an SVG/);
  assert.throws(() => optimizeSvgFiles({ input: dir }), /No \.svg files/);
});

// ---------- text -> outlines ----------
/** Render `text` with real Chromium text vs. our outlines and compare the ink masks (tolerance-based coverage + IoU). */
async function inkIoU(text, size, outlineText = text) {
  const proj = tmp();
  fs.cpSync(MUKTA, proj, { recursive: true });
  const W = 900, H = 160;
  const html = (inner) =>
    `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="fonts.css"></head><body style="margin:0;background:#fff">` +
    `<div class="artboard" data-artboard="a" data-width="${W}" data-height="${H}" style="width:${W}px;height:${H}px;background:#fff;color:#000;position:relative;overflow:hidden">${inner}</div></body></html>`;

  fs.writeFileSync(
    path.join(proj, "index.html"),
    html(`<div style="position:absolute;left:20px;top:20px;font:400 ${size}px Mukta;white-space:nowrap;line-height:1.2">${text}</div>`)
  );
  const realPng = path.join(proj, "real.png");
  await renderProject({ projectDir: proj, outPath: realPng, scale: 3 });

  const o = textToOutlines({ text: outlineText, family: "Mukta", projectDir: proj, size });
  fs.writeFileSync(
    path.join(proj, "index.html"),
    html(`<svg style="position:absolute;left:20px;top:20px" width="${o.width}" height="${o.height}" viewBox="0 0 ${o.width} ${o.height}"><path d="${o.d}"/></svg>`)
  );
  const outPng = path.join(proj, "outline.png");
  await renderProject({ projectDir: proj, outPath: outPng, scale: 3 });

  const mask = async (f) => {
    const { data, info } = await sharp(f).flatten({ background: "#fff" }).grayscale().raw().toBuffer({ resolveWithObject: true });
    let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      if (data[y * info.width + x] < 128) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    }
    return { data, w: info.width, x0, y0, x1, y1 };
  };
  const a = await mask(realPng), b = await mask(outPng);
  const w = Math.min(a.x1 - a.x0, b.x1 - b.x0) + 1, h = Math.min(a.y1 - a.y0, b.y1 - b.y0) + 1;
  const ink = (m) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = m.data[(m.y0 + y) * m.w + m.x0 + x] < 128 ? 1 : 0;
    return out;
  };
  const A = ink(a), B = ink(b);
  // separable box dilation by radius r
  const dilate = (src, r) => {
    const tmpBuf = new Uint8Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r) && !v; k++) v = src[y * w + k];
      tmpBuf[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r) && !v; k++) v = tmpBuf[k * w + x];
      out[y * w + x] = v;
    }
    return out;
  };
  const R = 4; // 4px at 3x = ~1.3 CSS px of tolerance
  const dA = dilate(A, R), dB = dilate(B, R);
  let aInk = 0, aCovered = 0, bInk = 0, bCovered = 0, inter = 0, union = 0;
  for (let i = 0; i < w * h; i++) {
    if (A[i]) { aInk++; if (dB[i]) aCovered++; }
    if (B[i]) { bInk++; if (dA[i]) bCovered++; }
    if (A[i] && B[i]) inter++;
    if (A[i] || B[i]) union++;
  }
  // Both directions must hold: nothing missing and nothing extra, within the tolerance.
  const cover = Math.min(aCovered / aInk, bCovered / bInk);
  return { iou: inter / union, cover, real: a, out: b, outline: o };
}

test("text outlines match Chromium text rendering (Latin)", async () => {
  const r = await inkIoU("Hospital 24/7", 64);
  assert.ok(r.cover > 0.995, `cover ${r.cover.toFixed(3)}`);
  assert.equal(r.outline.glyphCount, 13);
});

test("text outlines match Chromium rendering for Hindi conjuncts and matras", async () => {
  const text = "क्षत्रिय ज्ञान श्री द्वारा स्वास्थ्य";
  const r = await inkIoU(text, 56);
  assert.ok(r.cover > 0.995, `cover ${r.cover.toFixed(3)}`);
  // proper shaping: fewer glyphs than code points (conjuncts ligated)
  assert.ok(r.outline.glyphCount < [...text].length, `${r.outline.glyphCount} glyphs for ${[...text].length} chars`);
});

test("the IoU check can detect broken Devanagari shaping (negative control)", async () => {
  // Same code points laid out independently (no conjuncts / matra reordering) must NOT match.
  const r = await inkIoU("क्षत्रिय ज्ञान", 56, "क ष त र ि य ज ञ ा न");
  assert.ok(r.cover < 0.8, `unshaped text unexpectedly matched: cover ${r.cover.toFixed(3)}`);
});

test("the check is sensitive: a single wrong character is detected (negative control)", async () => {
  const r = await inkIoU("Hospital 24/7", 56, "Hospital 24/1");
  assert.ok(r.cover < 0.995, `one-character change was not detected: cover ${r.cover.toFixed(3)}`);
});

test("mixed Hindi + English uses both split font subsets", async () => {
  const r = await inkIoU("आपके स्वास्थ्य · Hospital 24/7", 56);
  assert.ok(r.cover > 0.995, `cover ${r.cover.toFixed(3)}`);
  assert.equal(r.outline.fontFiles.length, 2);
  assert.deepEqual(r.outline.missing, []);
});

test("textToOutlines: metrics, origin, letter-spacing and svg document", () => {
  const base = textToOutlines({ text: "HH", family: "Mukta", projectDir: MUKTA, size: 100 });
  assert.ok(base.width > 100 && base.height > 100);
  assert.equal(base.baselineY, base.ascent);
  assert.match(base.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(base.svg, /<path fill="#000" d="M/);
  const spaced = textToOutlines({ text: "HH", family: "Mukta", projectDir: MUKTA, size: 100, letterSpacing: 10 });
  assert.ok(Math.abs(spaced.width - (base.width + 20)) < 0.01);
  const moved = textToOutlines({ text: "H", family: "Mukta", projectDir: MUKTA, size: 100, x: 50, y: 200 });
  assert.equal(moved.baselineY, 200);
  assert.match(moved.d, /^M5\d/); // starts at x >= 50
});

test("textToOutlines: reports characters no font can render", () => {
  const r = textToOutlines({ text: "A\u{1F600}B", family: "Mukta", projectDir: MUKTA });
  assert.deepEqual(r.missing, ["\u{1F600}"]);
  assert.equal(r.glyphCount, 2);
});

test("textToOutlines: errors are actionable", () => {
  assert.throws(() => textToOutlines({ text: "x" }), /font file or a font family/);
  assert.throws(() => textToOutlines({ text: "", family: "Mukta", projectDir: MUKTA }), /Text is required/);
  assert.throws(() => textToOutlines({ text: "x", family: "Nope", projectDir: MUKTA }), /fonts add "Nope"/);
  assert.throws(() => textToOutlines({ text: "x", fontFile: "/nope.ttf" }), /Font file not found/);
  assert.throws(() => textToOutlines({ text: "x", family: "Mukta", projectDir: MUKTA, size: 0 }), /Invalid size/);
  assert.throws(() => textToOutlines({ text: "\u{1F600}", family: "Mukta", projectDir: MUKTA }), /None of the characters/);
});

test("textToOutlines accepts a font file directly (woff2)", () => {
  const r = textToOutlines({
    text: "नमस्ते",
    fontFile: path.join(MUKTA, "assets/fonts/Mukta-400-devanagari.woff2"),
    size: 48,
  });
  assert.ok(r.d.length > 100);
  assert.deepEqual(r.missing, []);
});
