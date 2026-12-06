import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { FILTER_TYPES, generateFilter, formatSnippet } from "../dist/core/filters.js";
import { upscaleImage, modelPath } from "../dist/core/upscale.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-fu-"));
let browser;
after(async () => browser?.close());

// Render a 120x60 box (left half black, right half white, plus a mid-gray ring) with the filter applied.
async function shot(snip, boxStyle = "background:linear-gradient(90deg,#000 0,#000 50%,#fff 50%,#fff 100%)") {
  browser ??= await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 120, height: 60 } });
  await page.setContent(
    `<style>body{margin:0}${snip.css}</style>${snip.svg}<div class="${snip.id}" style="width:120px;height:60px;${boxStyle}"></div>`
  );
  const png = await page.screenshot();
  await page.close();
  return sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}
const at = ({ data, info }, x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];

test("filters: validation of type, id, color, ranges", () => {
  assert.throws(() => generateFilter("nope"), /Unknown filter/);
  assert.throws(() => generateFilter("blur", { id: "1 bad" }), /Invalid id/);
  assert.throws(() => generateFilter("duotone", { shadow: "navy" }), /Invalid color/);
  assert.throws(() => generateFilter("vignette", { amount: 2 }), /Invalid amount/);
  assert.throws(() => generateFilter("noise", { size: 0 }), /Invalid size/);
  for (const t of FILTER_TYPES) assert.ok(formatSnippet(generateFilter(t)).includes(`hc-${t}`));
});

test("duotone maps black->shadow and white->highlight (rendered in Chromium)", async () => {
  const img = await shot(generateFilter("duotone", { shadow: "#ff0000", highlight: "#0000ff" }));
  const dark = at(img, 10, 30);
  const light = at(img, 110, 30);
  assert.ok(dark[0] > 245 && dark[1] < 10 && dark[2] < 10, `shadow ${dark}`);
  assert.ok(light[2] > 245 && light[0] < 10 && light[1] < 10, `highlight ${light}`);
  // short hex works, and the mid tone sits between the two
  const short = await shot(generateFilter("duotone", { shadow: "#f00", highlight: "#00f" }), "background:#808080");
  const mid = at(short, 60, 30);
  assert.ok(mid[0] > 90 && mid[0] < 160 && mid[2] > 90 && mid[2] < 160, `mid ${mid}`);
});

test("noise adds grain deterministically; amount 0 leaves the image unchanged", async () => {
  const flat = "background:#808080";
  const a = await shot(generateFilter("noise", { amount: 0.5 }), flat);
  const b = await shot(generateFilter("noise", { amount: 0.5 }), flat);
  assert.deepEqual(a.data, b.data, "same seed -> identical pixels");
  const c = await shot(generateFilter("noise", { amount: 0.5, seed: 99 }), flat);
  assert.notDeepEqual(a.data, c.data, "different seed -> different grain");
  const spread = (img) => { const v = [...img.data].filter((_, i) => i % 3 === 0); return Math.max(...v) - Math.min(...v); };
  assert.ok(spread(a) > 20, `grain spread ${spread(a)}`);
  const none = await shot(generateFilter("noise", { amount: 0 }), flat);
  assert.ok(spread(none) <= 1, `amount 0 spread ${spread(none)}`);
});

test("vignette darkens corners, keeps the center; blur softens the edge; sepia tints", async () => {
  const flat = "background:#ffffff";
  const v = await shot(generateFilter("vignette", { amount: 0.8 }), flat);
  assert.deepEqual(at(v, 60, 30), [255, 255, 255]);
  assert.ok(at(v, 1, 1)[0] < 120, `corner ${at(v, 1, 1)}`);
  const sharpEdge = await shot({ ...generateFilter("blur", { amount: 0 }) });
  const blurred = await shot(generateFilter("blur", { amount: 8 }));
  assert.ok(at(sharpEdge, 58, 30)[0] < 5 && at(sharpEdge, 62, 30)[0] > 250);
  assert.ok(at(blurred, 58, 30)[0] > 20 && at(blurred, 62, 30)[0] < 235, "edge is soft");
  const sep = await shot(generateFilter("sepia", { amount: 1 }), "background:#808080");
  const [r, g, b] = at(sep, 60, 30);
  assert.ok(r > g && g > b, `sepia ${r},${g},${b}`);
});

test("upscale: validation and no-model resize need no download", async () => {
  const d = tmp();
  const f = path.join(d, "a.png");
  await sharp({ create: { width: 30, height: 20, channels: 3, background: "#336699" } }).png().toFile(f);
  await assert.rejects(upscaleImage(f, { scale: 1 }), /Invalid scale/);
  await assert.rejects(upscaleImage(f, { scale: 9 }), /Invalid scale/);
  await assert.rejects(upscaleImage(path.join(d, "none.png"), { model: false }), /not found/);
  await assert.rejects(upscaleImage(f, { scale: 8, model: false }, path.join(d, "x.bmp")), /Unsupported output/);
  const r = await upscaleImage(f, { scale: 2.5, model: false }, path.join(d, "o.png"));
  assert.equal(r.method, "lanczos");
  assert.deepEqual([r.width, r.height], [75, 50]);
});

test("upscale (model): 2x/4x sizes, no tile seams on a smooth gradient, alpha kept, beats lanczos on detail", async (t) => {
  const d = tmp();
  // 150x100 smooth diagonal gradient: needs several tiles (step 96) in both axes
  const w = 150, h = 100;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    raw[i] = Math.round((x / w) * 255); raw[i + 1] = Math.round((y / h) * 255); raw[i + 2] = 128;
  }
  const g = path.join(d, "grad.png");
  await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toFile(g);
  const up = await upscaleImage(g, { scale: 2 }, path.join(d, "g2.png"));
  assert.equal(up.method, "model");
  assert.deepEqual([up.width, up.height], [300, 200]);
  const { data, info } = await sharp(up.output).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let maxJump = 0;
  for (let y = 0; y < info.height; y++) for (let x = 1; x < info.width; x++) {
    for (let c = 0; c < 3; c++) maxJump = Math.max(maxJump, Math.abs(data[(y * info.width + x) * 3 + c] - data[(y * info.width + x - 1) * 3 + c]));
  }
  assert.ok(maxJump <= 6, `smooth gradient shows a seam/jump of ${maxJump}`);

  // 1.5x resamples from a model pass; dimensions exact
  const odd = await upscaleImage(g, { scale: 1.5 }, path.join(d, "g15.png"));
  assert.deepEqual([odd.width, odd.height], [225, 150]);

  // alpha is preserved (RGB upscaled by the model, alpha resized separately)
  const a = path.join(d, "a.png");
  await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } } }).png().toFile(a);
  const ua = await upscaleImage(a, { scale: 2 }, path.join(d, "a2.png"));
  const px = await sharp(ua.output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(px.info.channels, 4);
  assert.ok(Math.abs(px.data[(40 * 80 + 40) * 4 + 3] - 128) <= 1);
  assert.ok(px.data[(40 * 80 + 40) * 4] > 180);

  // real detail: downscale a detailed synthetic (text-like stripes) 2x, upscale back, compare with the original
  const n = 192;
  const det = Buffer.alloc(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = ((x >> 1) + (y >> 2)) % 5 < 2 || Math.hypot(x - 96, y - 96) % 18 < 3 ? 235 : 25;
    det.fill(v, (y * n + x) * 3, (y * n + x) * 3 + 3);
  }
  const orig = path.join(d, "orig.png");
  await sharp(det, { raw: { width: n, height: n, channels: 3 } }).png().toFile(orig);
  const small = path.join(d, "small.png");
  await sharp(orig).resize(96, 96, { kernel: "lanczos3" }).png().toFile(small);
  const rmse = async (f) => {
    const x = await sharp(f).removeAlpha().raw().toBuffer(); const y = await sharp(orig).removeAlpha().raw().toBuffer();
    let s = 0; for (let i = 0; i < x.length; i++) s += (x[i] - y[i]) ** 2; return Math.sqrt(s / x.length);
  };
  const m = await upscaleImage(small, { scale: 2 }, path.join(d, "m.png"));
  const l = await upscaleImage(small, { scale: 2, model: false }, path.join(d, "l.png"));
  const [em, el] = [await rmse(m.output), await rmse(l.output)];
  assert.ok(em < el * 1.15, `model ${em.toFixed(2)} should not be much worse than lanczos ${el.toFixed(2)}`);
  assert.ok(fs.existsSync(modelPath()));
});
