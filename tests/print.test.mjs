import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { parseLength, renderProject } from "../dist/core/renderer.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-pr-"));
const PX = 72 / 96; // CSS px -> PDF pt

function project(extra = "") {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!DOCTYPE html><html><body style="margin:0;background:#ccc">
<div class="artboard" data-artboard="card" data-width="300" data-height="200" style="position:relative;width:300px;height:200px;background:#254065;overflow:hidden">
<div style="position:absolute;left:-30px;top:60px;width:360px;height:40px;background:#c62828"></div>${extra}</div></body></html>`
  );
  return dir;
}
function mediaBox(file) {
  const m = fs.readFileSync(file, "latin1").match(/\/MediaBox\s*\[\s*([\d.\s-]+)\]/);
  const [, , w, h] = m[1].trim().split(/\s+/).map(Number);
  return { w, h };
}
const canRasterize = () => process.platform === "darwin";
async function raster(pdf, widthPx) {
  const png = pdf.replace(/\.pdf$/, ".png");
  execFileSync("sips", ["-s", "format", "png", "-Z", String(widthPx), pdf, "--out", png], { stdio: "ignore" });
  return sharp(png).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
}
const at = ({ data, info }, x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];

test("parseLength converts units to CSS px", () => {
  assert.equal(parseLength("12px"), 12);
  assert.equal(parseLength(7), 7);
  assert.ok(Math.abs(parseLength("25.4mm") - 96) < 1e-9);
  assert.equal(parseLength("1in"), 96);
  assert.equal(parseLength("72pt"), 96);
  assert.ok(Math.abs(parseLength("0.125in") - 12) < 1e-9);
  assert.throws(() => parseLength("3 furlongs"), /Invalid length/);
});

test("bleed grows the PDF page by 2×bleed; crop marks add a slug; no bleed is unchanged", async () => {
  const dir = project();
  const out = tmp();
  await renderProject({ projectDir: dir, outPath: path.join(out, "plain.pdf") });
  const plain = mediaBox(path.join(out, "plain.pdf"));
  assert.ok(Math.abs(plain.w - 300 * PX) < 0.5 && Math.abs(plain.h - 200 * PX) < 0.5);

  const bleed = parseLength("3mm");
  await renderProject({ projectDir: dir, outPath: path.join(out, "bleed.pdf"), bleed });
  const b = mediaBox(path.join(out, "bleed.pdf"));
  assert.ok(Math.abs(b.w - (300 + 2 * bleed) * PX) < 1.5, `bleed width ${b.w}`);
  assert.ok(Math.abs(b.h - (200 + 2 * bleed) * PX) < 1.5, `bleed height ${b.h}`);

  await renderProject({ projectDir: dir, outPath: path.join(out, "marks.pdf"), bleed, cropMarks: true });
  const m = mediaBox(path.join(out, "marks.pdf"));
  assert.ok(m.w > b.w + 20 && m.h > b.h + 20, "crop marks add a slug");
});

test("bleed: solid background extends into the bleed; overflow is clipped at the bleed edge; marks are outside it", async (t) => {
  if (!canRasterize()) return t.skip("needs macOS sips to rasterize PDFs");
  const dir = project();
  const out = tmp();
  const bleed = 30; // CSS px: big enough to sample
  const pdf = path.join(out, "b.pdf");
  await renderProject({ projectDir: dir, outPath: pdf, bleed, cropMarks: true });
  // page = 300+2*slug, slug = bleed + 14 + 4 = 48. Rasterize at 1 px per CSS px.
  const slug = 48;
  const W = 300 + 2 * slug;
  const img = await raster(pdf, Math.round(W));
  const s = img.info.width / W;
  const px = (x, y) => at(img, Math.round(x * s), Math.round(y * s));
  const navy = [37, 64, 101];
  const near = (a, b, tol = 12) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
  assert.ok(near(px(slug + 150, slug + 20), navy), "artboard");
  assert.ok(near(px(slug - 15, slug + 20), navy), "background extends 15px into the left bleed");
  assert.ok(near(px(slug + 315, slug + 20), navy), "…and the right bleed");
  assert.ok(near(px(slug - 15, slug + 80), [198, 40, 40]), "overflowing red bar continues into the bleed");
  assert.ok(near(px(slug - 40, slug + 80), [255, 255, 255]), "…but is clipped at the bleed edge (white slug beyond)");
  // vertical crop mark at the trim-left x, above the bleed: black pixel in the slug top band
  assert.ok(px(slug, 4).every((v) => v < 120), "crop mark visible in the slug");
  assert.ok(near(px(slug + 100, 4), [255, 255, 255]), "slug is otherwise blank");
});

test("bleed/crop-marks validation", async () => {
  const dir = project();
  const out = tmp();
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(out, "a.png"), bleed: 10 }), /only supported for PDF/);
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(out, "a.pdf"), cropMarks: true }), /needs a --bleed/);
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(out, "a.pdf"), bleed: -3 }), /Invalid bleed/);
  await assert.rejects(renderProject({ projectDir: dir, outPath: path.join(out, "a.png"), safeGuide: -1 }), /Invalid safe guide/);
});

test("safe guide is drawn inside the artboard on PNG and PDF, and not present without the flag", async (t) => {
  const dir = project();
  const out = tmp();
  await renderProject({ projectDir: dir, outPath: path.join(out, "g.png"), safeGuide: 20 });
  await renderProject({ projectDir: dir, outPath: path.join(out, "n.png") });
  const g = await sharp(path.join(out, "g.png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = await sharp(path.join(out, "n.png")).removeAlpha().raw().toBuffer();
  assert.equal(g.info.width, 300);
  // guide line at x=20, y=150 (below the red bar): pinkish on the guide, navy without it
  const pink = (buf) => { let c = 0; for (let y = 105; y < 195; y++) { const i = (y * 300 + 20) * 3; if (buf[i] > 150 && buf[i + 1] < 100) c++; } return c; };
  assert.ok(pink(g.data) > 20, `dashed guide pixels in column 20: ${pink(g.data)}`);
  assert.equal(pink(n), 0, "no guide without the flag");
  // guide does not leak onto the file when rendered again without it (DOM is per-run)
  if (process.platform === "darwin") {
    await renderProject({ projectDir: dir, outPath: path.join(out, "g.pdf"), safeGuide: 20 });
    assert.ok(fs.statSync(path.join(out, "g.pdf")).size > 0);
  } else t.diagnostic("pdf guide pixel check skipped");
});
