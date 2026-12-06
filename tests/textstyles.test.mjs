import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { checkTextStyles, loadStyles, resolveStyles, stylesCss } from "../dist/core/textstyles.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-ts-"));
const SHEET = {
  styles: {
    body: { fontFamily: "Helvetica, sans-serif", fontSize: 16, lineHeight: 1.5, color: "#222222" },
    heading: { extends: "body", fontSize: 48, fontWeight: 700, color: "$navy", letterSpacing: -1, textTransform: "uppercase" },
    "heading-hi": { extends: "heading", fontFamily: "Mukta", fontSize: "3rem" },
  },
};

test("resolveStyles flattens extends chains and later values override", () => {
  const r = resolveStyles(SHEET);
  assert.equal(r.heading.lineHeight, 1.5);
  assert.equal(r.heading.fontSize, 48);
  assert.equal(r["heading-hi"].fontWeight, 700);
  assert.equal(r["heading-hi"].fontSize, "3rem");
  assert.equal(r["heading-hi"].fontFamily, "Mukta");
  assert.equal(r.body.fontWeight, undefined);
});

test("resolveStyles rejects cycles, unknown parents and bad names", () => {
  assert.throws(() => resolveStyles({ styles: { a: { extends: "b" }, b: { extends: "a" } } }), /cycle: a -> b -> a/);
  assert.throws(() => resolveStyles({ styles: { a: { extends: "ghost" } } }), /unknown style "ghost"/);
  assert.throws(() => resolveStyles({ styles: { a: { extends: "a" } } }), /cycle/);
  assert.throws(() => resolveStyles({ styles: { "9x": {} } }), /Invalid style name/);
});

test("stylesCss: px for numeric sizes, unitless line-height/weight, $swatch variables, prefixes", () => {
  const css = stylesCss(SHEET);
  assert.match(css, /\.ts-heading \{[^}]*font-size: 48px;/s);
  assert.match(css, /\.ts-heading \{[^}]*line-height: 1\.5;/s);
  assert.match(css, /\.ts-heading \{[^}]*font-weight: 700;/s);
  assert.match(css, /\.ts-heading \{[^}]*color: var\(--color-navy\);/s);
  assert.match(css, /\.ts-heading \{[^}]*letter-spacing: -1px;/s);
  assert.match(css, /\.ts-heading-hi \{[^}]*font-size: 3rem;/s);
  assert.match(css, /\.ts-body \{[^}]*color: #222222;/s);
  assert.match(stylesCss({ prefix: "t", swatchPrefix: "brand", styles: { a: { color: "$red" } } }), /\.t-a \{\s*color: var\(--brand-red\);/);
  assert.throws(() => stylesCss({ styles: { a: { fontFamily: "x; } body { display:none" } } }), /Invalid value/);
  assert.throws(() => stylesCss({ styles: { a: { color: "$bad name" } } }), /Invalid swatch reference/);
  assert.throws(() => stylesCss({ prefix: "1x", styles: {} }), /Invalid prefix/);
});

test("generated CSS really styles elements in Chromium (computed styles match)", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>:root{--color-navy:#254065}${stylesCss(SHEET)}</style><p id=a class="ts-heading">Hi</p><p id=b class="ts-body">Hi</p>`);
    const a = await page.evaluate(() => { const s = getComputedStyle(document.getElementById("a")); return [s.fontSize, s.fontWeight, s.color, s.textTransform, s.letterSpacing, s.lineHeight]; });
    assert.deepEqual(a, ["48px", "700", "rgb(37, 64, 101)", "uppercase", "-1px", "72px"]);
    const b = await page.evaluate(() => getComputedStyle(document.getElementById("b")).fontSize);
    assert.equal(b, "16px");
  } finally { await browser.close(); }
});

function project(body, sheet = SHEET) {
  const d = tmp();
  fs.writeFileSync(path.join(d, "styles.json"), JSON.stringify(sheet));
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  return d;
}

test("loadStyles errors: missing file, bad JSON, no styles", () => {
  const d = tmp();
  assert.throws(() => loadStyles(d), /No styles\.json/);
  fs.writeFileSync(path.join(d, "styles.json"), "{x");
  assert.throws(() => loadStyles(d), /Invalid JSON/);
  fs.writeFileSync(path.join(d, "styles.json"), "{}");
  assert.throws(() => loadStyles(d), /"styles" object/);
});

test("checkTextStyles: finds unstyled text, accepts inherited styles, counts usage", async () => {
  const d = project(`
    <div class="artboard" data-artboard="a" data-width="300" data-height="200">
      <h1 class="ts-heading">Title</h1>
      <div class="ts-body"><p>inherits <b>nested</b></p></div>
      <p class="intro">no style here</p>
      <span id="cta">Book now</span>
    </div>
    <div class="artboard" data-artboard="b" data-width="300" data-height="200"><p class="ts-body">fine</p></div>`);
  const r = await checkTextStyles(d);
  assert.deepEqual(r.styles, ["body", "heading", "heading-hi"]);
  assert.deepEqual(r.unstyled.map((u) => [u.artboard, u.text]).sort(), [["a", "Book now"], ["a", "no style here"]]);
  assert.match(r.unstyled.find((u) => u.text === "Book now").selector, /span#cta/);
  assert.equal(r.usage.heading, 1);
  assert.equal(r.usage.body, 3); // "inherits ", "nested" and artboard b's text
  const clean = project(`<div class="artboard" data-artboard="a" data-width="10" data-height="10"><p class="ts-body">ok</p></div>`);
  assert.deepEqual((await checkTextStyles(clean)).unstyled, []);
});
