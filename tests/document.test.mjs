import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildDocument, formatNumber } from "../dist/core/document.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-dc-"));
function project() {
  const d = tmp();
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>*{margin:0;box-sizing:border-box}.artboard{position:relative;width:400px;height:300px;font:30px sans-serif;padding:60px}</style></head><body>
<div class="artboard" data-artboard="cover" data-width="400" data-height="300" style="background:#254065;color:#fff">COVER</div>
<div class="artboard" data-artboard="intro" data-width="400" data-height="300">INTRO</div>
<div class="artboard" data-artboard="wide" data-width="600" data-height="300" style="width:600px">WIDE</div>
<div class="artboard" data-artboard="end" data-width="400" data-height="300">END</div>
</body></html>`);
  return d;
}
async function pages(file) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), useSystemFonts: true }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const text = (await p.getTextContent()).items.map((t) => t.str).join(" ").replace(/\s+/g, " ").trim();
    const [, , w, h] = p.view;
    out.push({ text, w, h });
  }
  return out;
}

test("formatNumber substitutes and requires {n}", () => {
  assert.equal(formatNumber("Page {n} of {total}", 2, 9), "Page 2 of 9");
  assert.equal(formatNumber("{n}/{total} — {n}", 1, 3), "1/3 — 1");
  assert.throws(() => formatNumber("Page", 1, 2), /must contain \{n\}/);
});

test("document: one page per artboard in order, each with its own size and content", async () => {
  const out = path.join(tmp(), "book.pdf");
  const r = await buildDocument({ projectDir: project(), outPath: out, title: "My Book", author: "Prathmesh" });
  assert.equal(r.pages, 4);
  assert.deepEqual(r.ids, ["cover", "intro", "wide", "end"]);
  const ps = await pages(out);
  assert.deepEqual(ps.map((p) => p.text), ["COVER", "INTRO", "WIDE", "END"]);
  assert.ok(Math.abs(ps[0].w - 300) < 1.5 && Math.abs(ps[2].w - 450) < 1.5, `sizes ${ps.map((p) => p.w)}`);
  const meta = await PDFDocument.load(fs.readFileSync(out));
  assert.equal(meta.getTitle(), "My Book");
  assert.equal(meta.getAuthor(), "Prathmesh");
});

test("document: --pages selects and reorders; unknown/duplicate pages rejected", async () => {
  const d = project();
  const out = path.join(tmp(), "b.pdf");
  const r = await buildDocument({ projectDir: d, outPath: out, pages: ["end", "intro"] });
  assert.deepEqual((await pages(out)).map((p) => p.text), ["END", "INTRO"]);
  assert.equal(r.pages, 2);
  await assert.rejects(buildDocument({ projectDir: d, outPath: out, pages: ["ghost"] }), /not an artboard.*cover, intro/);
  await assert.rejects(buildDocument({ projectDir: d, outPath: out, pages: ["intro", "intro"] }), /more than once/);
});

test("document: page numbers use the template, skip the cover and count from the first numbered page", async () => {
  const out = path.join(tmp(), "n.pdf");
  await buildDocument({ projectDir: project(), outPath: out, numbers: "Page {n} of {total}", skipNumbers: 1 });
  const ps = await pages(out);
  assert.equal(ps[0].text, "COVER");
  assert.equal(ps[1].text, "INTRO Page 1 of 3");
  assert.equal(ps[2].text, "WIDE Page 2 of 3");
  assert.equal(ps[3].text, "END Page 3 of 3");
  const all = path.join(tmp(), "a.pdf");
  await buildDocument({ projectDir: project(), outPath: all, numbers: "{n}", numberPosition: "top-right" });
  assert.deepEqual((await pages(all)).map((p) => p.text), ["COVER 1", "INTRO 2", "WIDE 3", "END 4"]);
  await assert.rejects(buildDocument({ projectDir: project(), outPath: all, numbers: "x" }), /must contain \{n\}/);
  await assert.rejects(buildDocument({ projectDir: project(), outPath: all, numbers: "{n}", numberPosition: "middle" }), /Unknown number position/);
});

test("document: a master page overlay with {{page}}/{{total}}/{{id}} appears on every page; the source project is unchanged", async () => {
  const d = project();
  const before = fs.readFileSync(path.join(d, "index.html"), "utf-8");
  const master = path.join(tmp(), "master.html");
  fs.writeFileSync(master, `<div style="position:absolute;left:10px;top:4px;font:12px sans-serif">HDR {{id}} {{page}}/{{total}}</div>`);
  const out = path.join(tmp(), "m.pdf");
  await buildDocument({ projectDir: d, outPath: out, master });
  const ps = await pages(out);
  assert.equal(ps[0].text.includes("HDR cover 1/4"), true, ps[0].text);
  assert.equal(ps[3].text.includes("HDR end 4/4"), true, ps[3].text);
  assert.ok(ps.every((p, i) => p.text.includes(["COVER", "INTRO", "WIDE", "END"][i])), "page content still present");
  assert.equal(fs.readFileSync(path.join(d, "index.html"), "utf-8"), before);
  await assert.rejects(buildDocument({ projectDir: d, outPath: out, master: path.join(tmp(), "none.html") }), /ENOENT|not found/);
});
