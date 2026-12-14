import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { compressImages } from "../dist/core/compress.js";
import { renderProject } from "../dist/core/renderer.js";

const tmp = (p = "hc-r-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

function project({ config, artboards } = {}) {
  const dir = tmp();
  const abs =
    artboards ??
    [{ id: "main", w: 540, h: 540 }];
  const html = abs
    .map(
      (a) =>
        `<div class="artboard" data-artboard="${a.id}" data-width="${a.w}" data-height="${a.h}" style="width:${a.w}px;height:${a.h}px;border-radius:${a.radius ?? 0}px;background:linear-gradient(135deg,#e33,#33e);color:#fff;font:40px sans-serif">${a.id}</div>`
    )
    .join("");
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!DOCTYPE html><html><body style="margin:0;background:#00ff00">${html}</body></html>`
  );
  fs.writeFileSync(
    path.join(dir, "hypercanvas.json"),
    JSON.stringify({ name: "demo", version: "1", entry: "index.html", ...config })
  );
  return dir;
}
const size = async (f) => {
  const m = await sharp(f).metadata();
  return [m.width, m.height];
};

// ---------- presets ----------
test("preset scales output to the target width", async () => {
  const dir = project();
  const out = path.join(dir, "o.png");
  await renderProject({ projectDir: dir, outPath: out, preset: "instagram-post" });
  assert.deepEqual(await size(out), [1080, 1080]);
});

test("preset derives a different scale per artboard", async () => {
  const dir = project({ artboards: [{ id: "a", w: 540, h: 540 }, { id: "b", w: 1080, h: 1080 }] });
  const files = await renderProject({ projectDir: dir, outPath: path.join(dir, "o.png"), preset: "instagram-post" });
  assert.equal(files.length, 2);
  for (const f of files) assert.deepEqual(await size(f), [1080, 1080]);
});

test("preset format applies when the output has no known extension", async () => {
  const dir = project({ artboards: [{ id: "a", w: 960, h: 540 }] });
  const out = path.join(dir, "hero");
  await renderProject({ projectDir: dir, outPath: out, preset: "web-hero" });
  assert.equal(fs.readFileSync(out).subarray(8, 12).toString(), "WEBP");
  assert.deepEqual(await size(out), [1920, 1080]);
});

test("explicit scale overrides the preset", async () => {
  const dir = project();
  const out = path.join(dir, "o.png");
  await renderProject({ projectDir: dir, outPath: out, preset: "instagram-post", scale: 1 });
  assert.deepEqual(await size(out), [540, 540]);
});

test("aspect-ratio mismatch with a preset emits a warning", async () => {
  const dir = project({ artboards: [{ id: "wide", w: 800, h: 400 }] });
  const warnings = [];
  await renderProject({ projectDir: dir, outPath: path.join(dir, "o.png"), preset: "instagram-post", onWarning: (m) => warnings.push(m) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /aspect ratio/);
});

test("unknown preset lists the available ones", async () => {
  const dir = project();
  await assert.rejects(
    renderProject({ projectDir: dir, outPath: path.join(dir, "o.png"), preset: "nope" }),
    /Unknown preset "nope"\. Available: .*instagram-post/
  );
});

test("custom presets from hypercanvas.json work and can override built-ins", async () => {
  const dir = project({ config: { presets: { thumb: { width: 270, format: "jpeg", quality: 60 } } } });
  const out = path.join(dir, "t");
  await renderProject({ projectDir: dir, outPath: out, preset: "thumb" });
  assert.deepEqual([...fs.readFileSync(out).subarray(0, 2)], [0xff, 0xd8]);
  assert.deepEqual(await size(out), [270, 270]);
});

test("invalid custom preset is rejected", async () => {
  const dir = project({ config: { presets: { bad: { width: -5 } } } });
  await assert.rejects(
    renderProject({ projectDir: dir, outPath: path.join(dir, "o.png"), preset: "bad" }),
    /Invalid preset "bad": width/
  );
});

// ---------- quality ----------
test("quality changes JPEG and WebP file size", async () => {
  const dir = project();
  for (const ext of ["jpg", "webp"]) {
    const lo = path.join(dir, `lo.${ext}`);
    const hi = path.join(dir, `hi.${ext}`);
    await renderProject({ projectDir: dir, outPath: lo, quality: 5 });
    await renderProject({ projectDir: dir, outPath: hi, quality: 95 });
    assert.ok(fs.statSync(lo).size < fs.statSync(hi).size, `${ext}: q5 should be smaller than q95`);
  }
});

test("invalid quality is rejected; quality on PNG warns", async () => {
  const dir = project();
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(dir, "o.jpg"), quality: 0 }), /Invalid quality/);
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(dir, "o.jpg"), quality: 50.5 }), /Invalid quality/);
  const warnings = [];
  await renderProject({ projectDir: dir, outPath: path.join(dir, "o.png"), quality: 50, onWarning: (m) => warnings.push(m) });
  assert.match(warnings[0], /ignored for png/);
});

// ---------- transparent ----------
const alphaAt = async (f, x, y) => {
  const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * info.channels + 3];
};

test("transparent PNG has transparent rounded corners; default has none", async () => {
  const dir = project({ artboards: [{ id: "r", w: 200, h: 200, radius: 100 }] });
  const t = path.join(dir, "t.png");
  const o = path.join(dir, "o.png");
  await renderProject({ projectDir: dir, outPath: t, transparent: true });
  await renderProject({ projectDir: dir, outPath: o });
  assert.equal(await alphaAt(t, 0, 0), 0);
  assert.equal(await alphaAt(t, 100, 100), 255);
  assert.equal(await alphaAt(o, 0, 0), 255); // page background shows through the corner
});

test("transparent WebP has transparent corners", async () => {
  const dir = project({ artboards: [{ id: "r", w: 200, h: 200, radius: 100 }] });
  const t = path.join(dir, "t.webp");
  await renderProject({ projectDir: dir, outPath: t, transparent: true });
  assert.equal(await alphaAt(t, 0, 0), 0);
  assert.equal(await alphaAt(t, 100, 100), 255);
});

test("transparent JPEG is rejected", async () => {
  const dir = project();
  await assert.rejects(
    renderProject({ projectDir: dir, outPath: path.join(dir, "o.jpg"), transparent: true }),
    /JPEG does not support transparency/
  );
});

// ---------- --all / --format ----------
test("all renders every artboard into a folder with consistent names", async () => {
  const dir = project({ artboards: [{ id: "one", w: 100, h: 100 }, { id: "two", w: 100, h: 100 }] });
  const out = path.join(dir, "exports");
  const files = await renderProject({ projectDir: dir, outPath: out, all: true, format: "jpeg" });
  assert.deepEqual(files.map((f) => path.basename(f)).sort(), ["demo-one.jpg", "demo-two.jpg"]);
  assert.deepEqual(fs.readdirSync(out).sort(), ["demo-one.jpg", "demo-two.jpg"]);
});

test("all names a single artboard consistently too, and defaults to png", async () => {
  const dir = project({ artboards: [{ id: "solo", w: 100, h: 100 }] });
  const files = await renderProject({ projectDir: dir, outPath: path.join(dir, "out"), all: true });
  assert.equal(path.basename(files[0]), "demo-solo.png");
});

test("format overrides the file extension", async () => {
  const dir = project();
  const out = path.join(dir, "o.png");
  await renderProject({ projectDir: dir, outPath: out, format: "webp" });
  assert.equal(fs.readFileSync(out).subarray(8, 12).toString(), "WEBP");
});

// ---------- compress ----------
async function sampleImages(dir) {
  const w = 300, h = 300;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    raw[i] = x % 256; raw[i + 1] = y % 256; raw[i + 2] = (x + y) % 256;
  }
  const img = () => sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  await img().png({ compressionLevel: 0 }).toFile(path.join(dir, "a.png"));
  await img().jpeg({ quality: 100 }).toFile(path.join(dir, "b.jpg"));
  await img().webp({ quality: 100 }).toFile(path.join(dir, "c.webp"));
}

test("compress shrinks PNG losslessly, and JPEG/WebP, in place", async () => {
  const dir = tmp("hc-c-");
  await sampleImages(dir);
  const before = await sharp(path.join(dir, "a.png")).raw().toBuffer();
  const report = await compressImages({ input: dir });
  assert.equal(report.results.length, 3);
  for (const r of report.results) {
    assert.ok(r.after < r.before, `${path.basename(r.file)} should shrink`);
    assert.equal(r.written, true);
  }
  assert.ok(report.totalSaved > 0);
  const after = await sharp(path.join(dir, "a.png")).raw().toBuffer();
  assert.ok(before.equals(after), "PNG pixels must be identical (lossless)");
});

test("compress keeps the original when it cannot be improved", async () => {
  const dir = tmp("hc-c-");
  await sampleImages(dir);
  await compressImages({ input: dir });
  const sizes = fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).size);
  const again = await compressImages({ input: dir });
  const pngResult = again.results.find((r) => r.file.endsWith("a.png"));
  assert.equal(pngResult.written, false);
  assert.match(pngResult.note, /already optimal/);
  assert.deepEqual(fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).size), sizes);
});

test("compress --out-dir leaves originals untouched; --dry-run writes nothing", async () => {
  const dir = tmp("hc-c-");
  await sampleImages(dir);
  const original = fs.statSync(path.join(dir, "a.png")).size;
  const out = path.join(dir, "out");
  await compressImages({ input: dir, outDir: out });
  assert.equal(fs.statSync(path.join(dir, "a.png")).size, original);
  assert.ok(fs.statSync(path.join(out, "a.png")).size < original);

  const dry = tmp("hc-c-");
  await sampleImages(dry);
  const report = await compressImages({ input: dry, dryRun: true });
  assert.ok(report.totalSaved > 0);
  assert.equal(fs.statSync(path.join(dry, "a.png")).size, original);
  assert.ok(report.results.every((r) => r.written === false));
});

test("compress --lossy makes photo-like PNGs smaller than lossless", async () => {
  // Deterministic noise: many distinct colours, so palette quantization pays off.
  const w = 200, h = 200;
  const raw = Buffer.alloc(w * h * 3);
  let seed = 12345;
  for (let i = 0; i < raw.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = seed >>> 24;
  }
  const make = async () => {
    const d = tmp("hc-c-");
    await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 1 }).toFile(path.join(d, "n.png"));
    return path.join(d, "n.png");
  };
  const lossless = await make();
  const lossy = await make();
  const original = await sharp(lossless).raw().toBuffer();
  await compressImages({ input: lossless });
  await compressImages({ input: lossy, lossy: true });
  assert.ok(original.equals(await sharp(lossless).raw().toBuffer()), "default PNG mode must be pixel-exact");
  assert.ok(fs.statSync(lossy).size < fs.statSync(lossless).size);
});

test("compress --recursive descends into subfolders; default does not", async () => {
  const dir = tmp("hc-c-");
  fs.mkdirSync(path.join(dir, "sub"));
  await sampleImages(path.join(dir, "sub"));
  await assert.rejects(compressImages({ input: dir }), /No \.png\/\.jpg\/\.webp images found/);
  const r = await compressImages({ input: dir, recursive: true });
  assert.equal(r.results.length, 3);
});

test("compress rejects bad input", async () => {
  const dir = tmp("hc-c-");
  fs.writeFileSync(path.join(dir, "x.txt"), "hi");
  await assert.rejects(compressImages({ input: path.join(dir, "missing.png") }), /Not found/);
  await assert.rejects(compressImages({ input: path.join(dir, "x.txt") }), /Unsupported file type/);
  await assert.rejects(compressImages({ input: dir, quality: 101 }), /Invalid quality/);
});

test("render: artboards past the GPU limit are tiled without repeating or shifting content", async () => {
  const { default: sharp } = await import("sharp");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-tiles-"));
  fs.writeFileSync(path.join(dir, "hypercanvas.json"), JSON.stringify({ name: "tiles", entry: "index.html" }));
  // A different color every 1000px, so a repeated or misplaced tile is visible.
  const bands = Array.from({ length: 17 }, (_, i) => `<div style="position:absolute;left:${i * 1000}px;top:0;width:1000px;height:200px;background:rgb(${i * 15},${255 - i * 15},${(i * 70) % 256})"></div>`).join("");
  fs.writeFileSync(path.join(dir, "index.html"), `<body style="margin:0;padding:32px"><div class="artboard" data-artboard="wide" data-width="17000" data-height="200" style="position:relative;width:17000px;height:200px">${bands}</div></body>`);
  const [file] = await renderProject({ projectDir: dir, outPath: path.join(dir, "wide.png") });
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [17000, 200]);
  for (let i = 0; i < 17; i++) {
    for (const x of [i * 1000, i * 1000 + 999]) {
      for (const y of [0, 199]) {
        const at = (y * info.width + x) * 3;
        assert.deepEqual([...data.subarray(at, at + 3)], [i * 15, 255 - i * 15, (i * 70) % 256], `pixel ${x},${y}`);
      }
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("render: PNG and JPEG are tagged 72 DPI by default and with the preset's dpi otherwise", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-dpi-"));
  fs.writeFileSync(path.join(dir, "hypercanvas.json"), JSON.stringify({ name: "dpi", entry: "index.html", presets: { print: { dpi: 300 } } }));
  fs.writeFileSync(path.join(dir, "index.html"), `<div class="artboard" data-artboard="a" data-width="100" data-height="100" style="width:100px;height:100px;background:#c00"></div>`);
  for (const ext of ["png", "jpg"]) {
    for (const [preset, dpi] of [[undefined, 72], ["print", 300]]) {
      const [file] = await renderProject({ projectDir: dir, outPath: path.join(dir, `o${dpi}.${ext}`), preset });
      const meta = await sharp(file).metadata();
      assert.equal(meta.density, dpi, `${ext} ${preset}`);
      await sharp(file).raw().toBuffer(); // still decodes
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
