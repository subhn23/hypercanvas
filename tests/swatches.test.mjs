import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { renderProject } from "../dist/core/renderer.js";
import { checkSwatches, cmykToRgb, extractColors, hexToRgb, loadBrand, normalizeHex, resolveSwatches, rgbToCmyk, swatchCss, swatchSheetHtml } from "../dist/core/swatches.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-sw-"));
const BRAND = { name: "Prathmesh", colors: { navy: { hex: "#254065", cmyk: [85, 60, 30, 25], pantone: "PMS 534 C" }, teal: { hex: "#0A7690" }, red: { hex: "#c62828" }, soft: { hex: "#f4f7fb" } } };
function project(html, css = "", brand = BRAND) {
  const d = tmp();
  fs.writeFileSync(path.join(d, "brand.json"), JSON.stringify(brand));
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><link rel="stylesheet" href="s.css"><style>${css}</style></head><body>${html}</body></html>`);
  fs.writeFileSync(path.join(d, "s.css"), "");
  return d;
}

test("color conversions: known values, hex forms, round trip", () => {
  assert.deepEqual(rgbToCmyk([255, 0, 0]), [0, 100, 100, 0]);
  assert.deepEqual(rgbToCmyk([255, 255, 255]), [0, 0, 0, 0]);
  assert.deepEqual(rgbToCmyk([0, 0, 0]), [0, 0, 0, 100]);
  assert.deepEqual(rgbToCmyk([0, 255, 255]), [100, 0, 0, 0]);
  assert.equal(normalizeHex("#ABC"), "#aabbcc");
  assert.equal(normalizeHex(" #AABBCC "), "#aabbcc");
  assert.equal(normalizeHex("#abcd"), undefined);
  assert.equal(normalizeHex("red"), undefined);
  assert.deepEqual(hexToRgb("#254065"), [37, 64, 101]);
  assert.throws(() => hexToRgb("nope"), /Invalid hex/);
  for (const rgb of [[37, 64, 101], [198, 40, 40], [10, 118, 144], [128, 128, 128]]) {
    const back = cmykToRgb(rgbToCmyk(rgb));
    assert.ok(back.every((v, i) => Math.abs(v - rgb[i]) <= 3), `${rgb} -> ${back}`);
  }
});

test("resolveSwatches: derives CMYK, keeps explicit, validates names, hex, cmyk and duplicates", () => {
  const sw = resolveSwatches(BRAND);
  assert.equal(sw.find((s) => s.name === "navy").cmykExplicit, true);
  assert.deepEqual(sw.find((s) => s.name === "navy").cmyk, [85, 60, 30, 25]);
  assert.equal(sw.find((s) => s.name === "teal").cmykExplicit, false);
  assert.equal(sw.find((s) => s.name === "teal").hex, "#0a7690");
  assert.throws(() => resolveSwatches({ colors: { "1bad": { hex: "#fff" } } }), /Invalid swatch name/);
  assert.throws(() => resolveSwatches({ colors: { a: { hex: "blue" } } }), /valid "hex"/);
  assert.throws(() => resolveSwatches({ colors: { a: { hex: "#fff", cmyk: [0, 0, 0] } } }), /four numbers/);
  assert.throws(() => resolveSwatches({ colors: { a: { hex: "#fff", cmyk: [0, 0, 0, 101] } } }), /four numbers/);
  assert.throws(() => resolveSwatches({ colors: { a: { hex: "#fff" }, b: { hex: "#FFFFFF" } } }), /same hex/);
});

test("loadBrand: missing file, bad JSON, missing colors", () => {
  const d = tmp();
  assert.throws(() => loadBrand(d), /No brand\.json/);
  fs.writeFileSync(path.join(d, "brand.json"), "{x");
  assert.throws(() => loadBrand(d), /Invalid JSON/);
  fs.writeFileSync(path.join(d, "brand.json"), "{}");
  assert.throws(() => loadBrand(d), /"colors" object/);
  fs.writeFileSync(path.join(d, "brand.json"), JSON.stringify(BRAND));
  assert.equal(loadBrand(d).brand.name, "Prathmesh");
});

test("swatchCss emits one variable per swatch with the chosen prefix", () => {
  const css = swatchCss(resolveSwatches(BRAND), "brand");
  assert.match(css, /--brand-navy: #254065;/);
  assert.match(css, /--brand-soft: #f4f7fb;/);
  assert.equal((css.match(/--brand-/g) ?? []).length, 4);
});

test("extractColors: hex forms, rgb()/rgba(), named, comments and entities ignored", () => {
  const found = extractColors(`
    a { color: #FFF; background: #254065; border: 1px solid rgb(10, 118, 144); fill: rgba(198 40 40 / .5); }
    /* #123456 is commented out */
    b { outline: #11223344; } p::before{content:"&#39;"} a[href="x#abc"]{} i{color:white} u{background-color: black}
    .x { color: var(--color-navy); }
  `);
  assert.deepEqual(found.sort(), ["#000000", "#0a7690", "#112233", "#254065", "#c62828", "#ffffff"].sort());
  assert.ok(!found.includes("#123456"));
  assert.ok(!found.includes("#aabbcc"));
});

test("checkSwatches: flags off-palette colors with the nearest swatch; honors tolerance; ignores variables and swatches.css", () => {
  const d = project(
    `<div style="color:#254065;background:var(--color-soft)">a</div><p style="color:#264166">near</p><p style="color:#00ff00">far</p>`,
    ".x{border-color:#c62828}"
  );
  fs.writeFileSync(path.join(d, "swatches.css"), ":root{--color-bad:#abcdef}");
  const strict = checkSwatches(d);
  assert.deepEqual(strict.offPalette.map((o) => o.hex).sort(), ["#00ff00", "#264166"]);
  assert.equal(strict.offPalette.find((o) => o.hex === "#264166").nearest, "navy");
  assert.equal(strict.offPalette.find((o) => o.hex === "#264166").distance, 2);
  assert.ok(strict.issues.some((i) => /Off-palette color #00ff00.*nearest swatch/.test(i.message)));
  const tolerant = checkSwatches(d, 5);
  assert.deepEqual(tolerant.offPalette.map((o) => o.hex), ["#00ff00"]);
  assert.deepEqual(tolerant.unusedSwatches.sort(), ["soft", "teal"]);
  assert.ok(tolerant.issues.some((i) => /teal.*no explicit CMYK/.test(i.message)));
  const clean = project(`<div style="color:#254065">x</div>`);
  assert.deepEqual(checkSwatches(clean).offPalette, []);
});

test("swatch sheet renders every chip in its exact color", async () => {
  const d = tmp();
  const sw = resolveSwatches(BRAND);
  fs.writeFileSync(path.join(d, "index.html"), swatchSheetHtml(sw, "Prathmesh <Brand> & co"));
  const out = path.join(tmp(), "sheet.png");
  await renderProject({ projectDir: d, outPath: out });
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const cols = 4;
  assert.equal(info.width, 160 * cols + 40 + 20 * (cols - 1));
  // chips are laid out left to right in the first row: x = 20 + i*180 + 80, y = 20 + title(~70) + 45
  const expected = sw.map((s) => s.rgb);
  const found = [];
  for (let i = 0; i < sw.length; i++) {
    const x = 20 + i * 180 + 80;
    let hit;
    for (let y = 60; y < 200 && !hit; y++) {
      const p = [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
      if (p.every((v, k) => v === expected[i][k])) hit = y;
    }
    found.push(hit);
  }
  assert.ok(found.every(Boolean), `chip colors found at y=${found}`);
});
