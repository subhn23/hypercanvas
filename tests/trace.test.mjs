import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { traceImage } from "../dist/core/trace.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-t-"));

async function writeImage(svgBody, { size = 300, bg = "#fff", file = "in.png" } = {}) {
  const dir = tmp();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${bg ? `<rect width="100%" height="100%" fill="${bg}"/>` : ""}${svgBody}</svg>`;
  const out = path.join(dir, file);
  await sharp(Buffer.from(svg)).png().toFile(out);
  return out;
}

/** Dark-pixel mask of an image buffer, flattened onto white. */
async function darkMask(buf, size) {
  const { data } = await sharp(buf).resize(size, size).flatten({ background: "#fff" }).grayscale().raw().toBuffer({ resolveWithObject: true });
  return Uint8Array.from(data, (v) => (v < 128 ? 1 : 0));
}
const iou = (a, b) => {
  let i = 0, u = 0;
  for (let k = 0; k < a.length; k++) { if (a[k] && b[k]) i++; if (a[k] || b[k]) u++; }
  return u ? i / u : 1;
};
/** How well does the traced SVG reproduce the source image? */
async function fidelity(file, result, size = 300) {
  return iou(await darkMask(fs.readFileSync(file), size), await darkMask(Buffer.from(result.svg), size));
}

const STAR = `<polygon fill="#000" points="150,20 180,110 275,110 198,165 227,255 150,200 73,255 102,165 25,110 120,110"/>`;
const RING = `<circle cx="150" cy="150" r="110" fill="#000"/><circle cx="150" cy="150" r="55" fill="#fff"/>`;

test("traces a solid shape faithfully", async () => {
  const f = await writeImage(STAR);
  const r = await traceImage({ input: f });
  assert.ok((await fidelity(f, r)) > 0.97);
  assert.equal(r.width, 300);
  assert.match(r.svg, /<svg[^>]*viewBox="0 0 300 300"/);
  assert.ok(r.paths >= 1);
});

test("a ring keeps its hole (renders correctly)", async () => {
  const f = await writeImage(RING);
  const r = await traceImage({ input: f });
  const fid = await fidelity(f, r);
  assert.ok(fid > 0.97, `ring fidelity ${fid.toFixed(3)} - hole probably filled`);
  // the centre of the ring must be empty in the traced SVG
  const { data } = await sharp(Buffer.from(r.svg)).resize(300, 300).flatten({ background: "#fff" }).grayscale().raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[150 * 300 + 150] > 200, "centre pixel should be white");
});

test("optimization makes the SVG smaller without changing the picture", async () => {
  const f = await writeImage(RING);
  const raw = await traceImage({ input: f, optimize: false });
  const opt = await traceImage({ input: f });
  assert.ok(opt.svg.length < raw.svg.length);
  assert.ok(Math.abs((await fidelity(f, raw)) - (await fidelity(f, opt))) < 0.01);
});

test("threshold decides which gray levels become shapes", async () => {
  const f = await writeImage(`<rect x="40" y="40" width="100" height="220" fill="#555"/><rect x="160" y="40" width="100" height="220" fill="#bbb"/>`);
  const strict = await traceImage({ input: f, threshold: 100 }); // only #555 is darker than 100? 0x55=85 -> yes; 0xbb=187 -> no
  const loose = await traceImage({ input: f, threshold: 220 }); // both
  const darkPixels = async (r) => (await darkMask(Buffer.from(r.svg), 300)).reduce((n, v) => n + v, 0);
  const [s, l] = [await darkPixels(strict), await darkPixels(loose)];
  assert.ok(Math.abs(s - 100 * 220) < 700, `strict ${s}`);
  assert.ok(Math.abs(l - 2 * 100 * 220) < 1400, `loose ${l}`);
  await assert.rejects(traceImage({ input: f, threshold: 300 }), /Invalid threshold/);
});

test("invert traces the light areas", async () => {
  const f = await writeImage(`<rect x="100" y="100" width="100" height="100" fill="#000"/>`);
  const r = await traceImage({ input: f, invert: true });
  const area = (await darkMask(Buffer.from(r.svg), 300)).reduce((n, v) => n + v, 0);
  assert.ok(Math.abs(area - (300 * 300 - 100 * 100)) < 1500, `inverted area ${area}`);
});

test("despeckle removes tiny blobs", async () => {
  const specks = Array.from({ length: 30 }, (_, i) => `<rect x="${(i * 37) % 280 + 5}" y="${(i * 53) % 280 + 5}" width="2" height="2" fill="#000"/>`).join("");
  const f = await writeImage(`<rect x="100" y="100" width="100" height="100" fill="#000"/>${specks}`);
  const noisy = await traceImage({ input: f, despeckle: 0 });
  const clean = await traceImage({ input: f, despeckle: 20 });
  assert.ok(noisy.paths > 0);
  const pathLen = (r) => (r.svg.match(/ d="([^"]*)"/g) ?? []).join("").length;
  assert.ok(pathLen(clean) < pathLen(noisy) / 2, "speckles should be gone");
});

test("color and background options are applied", async () => {
  const f = await writeImage(STAR);
  const r = await traceImage({ input: f, color: "#c62828", background: "#ffffff", optimize: false });
  assert.match(r.svg, /#c62828/i);
  assert.match(r.svg, /<rect[^>]*#ffffff|fill="#ffffff"/i);
  const transparent = await traceImage({ input: f });
  assert.doesNotMatch(transparent.svg, /<rect/);
});

test("alpha mode traces the shape of a transparent logo", async () => {
  const f = await writeImage(`<circle cx="150" cy="150" r="90" fill="#e33"/>`, { bg: null });
  const flat = await traceImage({ input: f, threshold: 60 }); // red is bright-ish -> brightness trace misses it
  const viaAlpha = await traceImage({ input: f, alpha: true });
  const area = async (r) => (await darkMask(Buffer.from(r.svg), 300)).reduce((n, v) => n + v, 0);
  near(await area(viaAlpha), Math.PI * 90 * 90, 600);
  assert.ok((await area(flat)) < Math.PI * 90 * 90 * 0.5);
});
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b} (±${tol})`);

test("posterize produces layered paths", async () => {
  const dir = tmp();
  const grad = path.join(dir, "g.png");
  const raw = Buffer.alloc(200 * 200);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) raw[y * 200 + x] = Math.round((x / 199) * 255);
  await sharp(raw, { raw: { width: 200, height: 200, channels: 1 } }).png().toFile(grad);
  const r = await traceImage({ input: grad, posterize: 4 });
  assert.ok(r.paths >= 3, `${r.paths} layers`);
  await assert.rejects(traceImage({ input: grad, posterize: 1 }), /Invalid posterize/);
  await assert.rejects(traceImage({ input: grad, posterize: 9 }), /Invalid posterize/);
});

test("large images are downscaled before tracing", async () => {
  const f = await writeImage(STAR, { size: 600 });
  const r = await traceImage({ input: f, maxSize: 200 });
  assert.equal(Math.max(r.width, r.height), 200);
  assert.deepEqual(r.downscaledFrom, { width: 600, height: 600 });
});

test("accepts JPEG and WebP input, and rejects missing files", async () => {
  const png = await writeImage(STAR);
  const dir = path.dirname(png);
  await sharp(png).jpeg().toFile(path.join(dir, "a.jpg"));
  await sharp(png).webp().toFile(path.join(dir, "a.webp"));
  for (const name of ["a.jpg", "a.webp"]) {
    const r = await traceImage({ input: path.join(dir, name) });
    assert.ok((await fidelity(png, r)) > 0.95, name);
  }
  await assert.rejects(traceImage({ input: path.join(dir, "nope.png") }), /Image not found/);
});
