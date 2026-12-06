import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import jsQR from "jsqr";
import sharp from "sharp";
import { barcodeSvg, qrSvg, writeCode, BARCODE_TYPES } from "../dist/core/codes.js";

async function decode(svg, px = 500) {
  const { data, info } = await sharp(Buffer.from(svg), { density: 300 }).resize(px, px).flatten({ background: "#ffffff" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data;
}

test("QR codes decode back to the exact text (levels, URL, long, Hindi/unicode)", async () => {
  const cases = [
    "https://prathmeshhospital.example/book?src=qr&v=2",
    "Hello",
    "प्रथमेश अस्पताल — आपातकालीन सेवा 24×7",
    "x".repeat(300),
    "Line1\nLine2 ✓ ü",
  ];
  for (const text of cases) {
    for (const level of ["L", "M", "Q", "H"]) {
      assert.equal(await decode(qrSvg(text, { level }).svg, 700), text, `${level}: ${text.slice(0, 20)}`);
    }
  }
});

test("QR: custom colors, transparent background (on white), sizes and modules count", async () => {
  const navy = qrSvg("brand", { fg: "#254065", bg: "#f4f7fb" });
  assert.equal(await decode(navy.svg), "brand");
  const t = qrSvg("brand", { bg: "transparent" });
  assert.doesNotMatch(t.svg, /<rect/);
  assert.equal(await decode(t.svg), "brand");
  assert.equal(qrSvg("A", { size: 123 }).svg.match(/width="(\d+)"/)[1], "123");
  assert.equal(qrSvg("A").modules, 21); // version 1
  assert.ok(qrSvg("x".repeat(300)).modules > 21);
  // single compact path
  assert.equal((qrSvg("hello").svg.match(/<path/g) ?? []).length, 1);
});

test("QR: scan-safety warnings and input validation", () => {
  assert.deepEqual(qrSvg("a").warnings, []);
  assert.match(qrSvg("a", { margin: 1 }).warnings[0], /quiet zone/i);
  assert.ok(qrSvg("a", { fg: "#ffffff", bg: "#000000" }).warnings.some((w) => /Inverted/.test(w)));
  assert.ok(qrSvg("a", { fg: "#777777", bg: "#888888" }).warnings.some((w) => /contrast/i.test(w)));
  assert.throws(() => qrSvg(""), /must not be empty/);
  assert.throws(() => qrSvg("a", { level: "Z" }), /Invalid error-correction/);
  assert.throws(() => qrSvg("a", { margin: -1 }), /Invalid margin/);
  assert.throws(() => qrSvg("a", { fg: "url(x)" }), /Invalid fg color/);
  assert.throws(() => qrSvg("a", { size: 5 }), /Invalid size/);
  assert.throws(() => qrSvg("x".repeat(5000)), /too big|exceed|capacity|size/i);
});

test("negative control: a QR whose foreground equals its background does not decode", async () => {
  assert.equal(await decode(qrSvg("A", { fg: "#ffffff", bg: "#ffffff" }).svg), undefined);
});

test("barcodes: all linear types encode; text toggle; colors; width scaling; bad input errors", () => {
  const samples = { code128: "ABC-123", ean13: "5901234123457", ean8: "96385074", upca: "036000291452", upce: "01234565", code39: "HELLO-39", itf14: "10012345678902", interleaved2of5: "12345670", pdf417: "Prathmesh Hospital", datamatrix: "OPD-2026-0001" };
  for (const t of BARCODE_TYPES) {
    const r = barcodeSvg(samples[t], { type: t });
    assert.match(r.svg, /^<svg width="[\d.]+" height="[\d.]+" /, t);
    assert.match(r.svg, /<path/, t);
  }
  const withText = barcodeSvg("ABC123");
  const noText = barcodeSvg("ABC123", { text: false });
  assert.ok(withText.svg.length > noText.svg.length, "human-readable text adds glyph paths");
  assert.match(barcodeSvg("A1", { fg: "#254065" }).svg, /#254065/i);
  assert.match(barcodeSvg("A1", { width: 300 }).svg, /width="300"/);
  assert.throws(() => barcodeSvg("5901234123450", { type: "ean13" }), /Cannot encode/); // wrong check digit
  assert.throws(() => barcodeSvg("ABC", { type: "ean13" }), /Cannot encode/);
  assert.throws(() => barcodeSvg("", {}), /must not be empty/);
  assert.throws(() => barcodeSvg("1", { type: "qrcode" }), /Unknown barcode type/);
  assert.throws(() => barcodeSvg("1", { width: 3 }), /Invalid width/);
  assert.equal(barcodeSvg("590123412345", { type: "ean13" }).svg.includes("<path"), true); // 12 digits: check digit auto-added
});

test("barcode: code128 bars render dark/light and not blank", async () => {
  const { data } = await sharp(Buffer.from(barcodeSvg("PRATHMESH-001", { text: false }).svg), { density: 200 }).flatten({ background: "#fff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const dark = [...data].filter((v) => v < 60).length;
  const light = [...data].filter((v) => v > 200).length;
  assert.ok(dark > data.length * 0.2 && light > data.length * 0.2, `dark ${dark} light ${light}`);
});

test("writeCode creates directories and writes the SVG", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "hc-qr-"));
  const out = writeCode(qrSvg("x").svg, path.join(d, "a", "b", "qr.svg"));
  assert.ok(fs.readFileSync(out, "utf-8").startsWith("<svg"));
});
