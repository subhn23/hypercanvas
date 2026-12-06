import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { fill, loadRows, parseCsv, placeholders, runBatch } from "../dist/core/batch.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-bt-"));
function template(body, extra = "") {
  const d = tmp();
  fs.writeFileSync(path.join(d, "hypercanvas.json"), JSON.stringify({ name: "card", version: "1.0.0", entry: "index.html" }));
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0}.artboard{width:200px;height:100px;font:20px sans-serif;color:#fff}${extra}</style></head><body>${body}</body></html>`);
  return d;
}
const AB = `<div class="artboard" data-artboard="main" data-width="200" data-height="100" style="background:{{color}}"><b id="n">{{name}}</b></div>`;

test("CSV parsing: quotes, commas, newlines, CRLF, BOM, short rows, errors", () => {
  assert.deepEqual(parseCsv("﻿a,b\r\n1,2\r\n3,4\r\n"), [{ a: "1", b: "2" }, { a: "3", b: "4" }]);
  assert.deepEqual(parseCsv('name,note\n"Smith, J","said ""hi""\nthere"\n'), [{ name: "Smith, J", note: 'said "hi"\nthere' }]);
  assert.deepEqual(parseCsv("a,b,c\n1,2\n"), [{ a: "1", b: "2", c: "" }]);
  assert.deepEqual(parseCsv("a\n\n1\n\n"), [{ a: "1" }]);
  assert.deepEqual(parseCsv("नाम,शहर\nप्रथमेश,कटक"), [{ "नाम": "प्रथमेश", "शहर": "कटक" }]);
  assert.deepEqual(parseCsv(""), []);
  assert.throws(() => parseCsv('a\n"oops'), /unterminated/);
  assert.throws(() => parseCsv("a,a\n1,2"), /duplicate/);
  assert.throws(() => parseCsv("a,\n1,2"), /empty column/);
  assert.throws(() => parseCsv("a\n1,2"), /2 fields/);
});

test("JSON loading: array of objects, numbers/null coerced, bad shapes rejected", () => {
  const d = tmp();
  const f = path.join(d, "r.json");
  fs.writeFileSync(f, JSON.stringify([{ a: 1, b: null, c: true }]));
  assert.deepEqual(loadRows(f), [{ a: "1", b: "", c: "true" }]);
  fs.writeFileSync(f, "{}");
  assert.throws(() => loadRows(f), /array of objects/);
  fs.writeFileSync(f, "[1]");
  assert.throws(() => loadRows(f), /not an object/);
  fs.writeFileSync(f, "{bad");
  assert.throws(() => loadRows(f), /Invalid JSON/);
  assert.throws(() => loadRows(path.join(d, "none.csv")), /not found/);
});

test("fill: escapes HTML, raw triple-brace, fallbacks, missing values error", () => {
  assert.equal(fill("<p>{{x}}</p>", { x: `<b>&"'</b>` }), "<p>&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;</p>");
  assert.equal(fill("{{{x}}}", { x: "<i>a</i>" }), "<i>a</i>");
  assert.equal(fill("{{x|Guest}}", {}), "Guest");
  assert.equal(fill("{{x|Guest}}", { x: "" }), "Guest");
  assert.equal(fill("{{ x }}", { x: "ok" }), "ok");
  assert.throws(() => fill("{{y}}", { x: "1" }), /Missing value for \{\{y\}\}/);
  assert.deepEqual(placeholders("{{a}} {{{b}}} {{a}} {{c|d}}"), ["a", "b", "c"]);
});

test("batch: one correctly colored/labelled PNG per row, padded names, --name pattern", async () => {
  const d = template(AB);
  const data = path.join(tmp(), "rows.csv");
  fs.writeFileSync(data, "id,name,color\nA1,Alice,#ff0000\nB2,Bob,#00ff00\nC3,Chandra,#0000ff\n");
  const out = tmp();
  const r = await runBatch({ template: d, data, outDir: out, name: "{{id}}-{{name}}" });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(fs.readdirSync(out).sort(), ["A1-Alice.png", "B2-Bob.png", "C3-Chandra.png"]);
  const px = async (f) => [...(await sharp(path.join(out, f)).removeAlpha().raw().toBuffer()).subarray(3 * (90 * 200 + 190), 3 * (90 * 200 + 190) + 3)];
  assert.deepEqual(await px("A1-Alice.png"), [255, 0, 0]);
  assert.deepEqual(await px("B2-Bob.png"), [0, 255, 0]);
  assert.deepEqual(await px("C3-Chandra.png"), [0, 0, 255]);
  const def = await runBatch({ template: d, data, outDir: tmp() });
  assert.equal(def.files.length, 3);
});

test("batch: text really differs per row (rendered pixels), and special characters cannot break the HTML", async () => {
  const d = template(`<div class="artboard" data-artboard="main" data-width="200" data-height="100" style="background:#000"><b>{{name}}</b></div>`);
  const data = path.join(tmp(), "r.json");
  fs.writeFileSync(data, JSON.stringify([{ name: "WWWWWWWW" }, { name: "." }, { name: `</div><script>x</script>"` }]));
  const out = tmp();
  const r = await runBatch({ template: d, data, outDir: out });
  assert.equal(r.errors.length, 0);
  const ink = async (f) => (await sharp(path.join(out, f)).greyscale().raw().toBuffer()).filter((v) => v > 128).length;
  const [a, b, c] = [await ink("1.png"), await ink("2.png"), await ink("3.png")];
  assert.ok(a > b * 5, `WWWWWWWW (${a}) has far more ink than "." (${b})`);
  assert.ok(c > b, "escaped markup rendered as visible text");
});

test("batch: multiple artboards per row get an artboard suffix; --at limits; format honored; Hindi", async () => {
  const body = AB + `<div class="artboard" data-artboard="story" data-width="100" data-height="200" style="width:100px;height:200px;background:{{color}}">{{name}}</div>`;
  const d = template(body);
  const data = path.join(tmp(), "r.csv");
  fs.writeFileSync(data, "name,color\nप्रथमेश,#123456\n");
  const out = tmp();
  const r = await runBatch({ template: d, data, outDir: out, name: "p" });
  assert.deepEqual(fs.readdirSync(out).sort(), ["p-main.png", "p-story.png"]);
  assert.equal(r.files.length, 2);
  const one = await runBatch({ template: d, data, outDir: tmp(), name: "p", artboardId: "story", format: "webp" });
  assert.deepEqual(one.files.map((f) => path.basename(f.file)), ["p.webp"]);
  assert.equal((await sharp(one.files[0].file).metadata()).width, 100);
});

test("batch: data images next to the data file are available to the template", async () => {
  const d = template(`<div class="artboard" data-artboard="main" data-width="200" data-height="100"><img src="{{photo}}" style="width:200px;height:100px"></div>`);
  const dataDir = tmp();
  fs.mkdirSync(path.join(dataDir, "photos"));
  await sharp({ create: { width: 10, height: 10, channels: 3, background: "#ff00ff" } }).png().toFile(path.join(dataDir, "photos", "p1.png"));
  fs.writeFileSync(path.join(dataDir, "rows.csv"), "photo\nphotos/p1.png\n");
  const out = tmp();
  const r = await runBatch({ template: d, data: path.join(dataDir, "rows.csv"), outDir: out });
  assert.deepEqual(r.errors, []);
  const px = await sharp(r.files[0].file).removeAlpha().raw().toBuffer();
  assert.deepEqual([...px.subarray(0, 3)], [255, 0, 255]);
});

test("batch: validation (missing column up front, collisions, bad rows continue/fail-fast, empty data)", async () => {
  const d = template(AB);
  const dir = tmp();
  const bad = path.join(dir, "bad.csv");
  fs.writeFileSync(bad, "name\nA\n");
  await assert.rejects(runBatch({ template: d, data: bad, outDir: tmp() }), /\{\{color\}\}.*no such column/s);
  const empty = path.join(dir, "e.csv");
  fs.writeFileSync(empty, "name,color\n");
  await assert.rejects(runBatch({ template: d, data: empty, outDir: tmp() }), /no rows/);
  const dup = path.join(dir, "d.csv");
  fs.writeFileSync(dup, "name,color\nSame,#111111\nSame,#222222\n");
  const r = await runBatch({ template: d, data: dup, outDir: tmp(), name: "{{name}}" });
  assert.equal(r.files.length, 1);
  assert.match(r.errors[0].message, /collision/);
  const partial = path.join(dir, "p.csv");
  fs.writeFileSync(partial, "name,color\nOk,#111111\n,#222222\nLater,#333333\n");
  const t2 = template(`<div class="artboard" data-artboard="main" data-width="200" data-height="100" style="background:{{color}}">{{name}}</div>`);
  const cont = await runBatch({ template: t2, data: partial, outDir: tmp() });
  assert.equal(cont.files.length, 2);
  assert.equal(cont.errors.length, 1);
  assert.equal(cont.errors[0].row, 2);
  const ff = await runBatch({ template: t2, data: partial, outDir: tmp(), failFast: true });
  assert.equal(ff.files.length, 1);
  await assert.rejects(runBatch({ template: path.join(dir, "nope"), data: bad, outDir: tmp() }), /Template entry not found/);
});

test("batch: the template directory is never modified", async () => {
  const d = template(AB);
  const before = fs.readFileSync(path.join(d, "index.html"), "utf-8");
  const data = path.join(tmp(), "r.csv");
  fs.writeFileSync(data, "name,color\nA,#111111\n");
  await runBatch({ template: d, data, outDir: tmp() });
  assert.equal(fs.readFileSync(path.join(d, "index.html"), "utf-8"), before);
  assert.deepEqual(fs.readdirSync(d).sort(), ["hypercanvas.json", "index.html"]);
});
