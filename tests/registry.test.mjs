import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { runBatch } from "../dist/core/batch.js";
import { runPreflight } from "../dist/core/preflight.js";
import { checkProject } from "../dist/core/project.js";
import { addBlock, findBlock, listBlocks } from "../dist/core/registry.js";
import { renderProject } from "../dist/core/renderer.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-rg-"));

test("catalog: every block has valid metadata and all listed files exist", () => {
  const blocks = listBlocks();
  assert.ok(blocks.length >= 5);
  assert.deepEqual(new Set(blocks.map((b) => b.kind)), new Set(["template", "component"]));
  assert.equal(new Set(blocks.map((b) => b.name)).size, blocks.length, "names are unique");
  for (const b of blocks) {
    assert.ok(b.description.length > 10, b.name);
    for (const f of b.files) assert.ok(fs.existsSync(path.join(b.dir, f)), `${b.name}/${f}`);
  }
  assert.throws(() => findBlock("nope"), /Unknown block "nope"\. Available: .*badge/);
});

test("templates: add creates a project that checks, renders at the right size and fills via batch", async () => {
  for (const [name, w, h, data] of [
    ["instagram-quote", 1080, 1080, [{ quote: "Care is a promise.", author: "Dr. A", role: "Cardiology" }, { quote: "प्रथमेश में आपका स्वागत है", author: "डॉ. बी" }]],
    ["event-poster", 794, 1123, [{ title: "Free Heart Camp", date: "12 Jan 2027", venue: "OPD Block", details: "Bring old reports." }]],
  ]) {
    const dir = path.join(tmp(), name);
    const r = addBlock(name, dir);
    assert.ok(r.written.every((f) => fs.existsSync(f)));
    const rows = path.join(tmp(), "rows.json");
    fs.writeFileSync(rows, JSON.stringify(data));
    const out = tmp();
    const res = await runBatch({ template: dir, data: rows, outDir: out });
    assert.deepEqual(res.errors, [], name);
    assert.equal(res.files.length, data.length);
    for (const f of res.files) {
      const m = await sharp(f.file).metadata();
      assert.deepEqual([m.width, m.height], [w, h], name);
      const raw = await sharp(f.file).removeAlpha().raw().toBuffer();
      assert.ok(new Set([...raw].filter((_, i) => i % 97 === 0)).size > 3, `${name} is not blank`);
    }
  }
  // a template adds a project that passes check (placeholders are plain text)
  const dir = path.join(tmp(), "q");
  addBlock("instagram-quote", dir);
  assert.equal(checkProject(dir).ok, true);
  assert.throws(() => addBlock("instagram-quote", dir), /already exists/);
  assert.doesNotThrow(() => addBlock("instagram-quote", dir, { force: true }));
  assert.throws(() => addBlock("instagram-quote", dir, { insertInto: "x" }), /template/);
});

function baseProject() {
  const d = tmp();
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>*{margin:0}.artboard{position:relative;width:600px;height:300px;background:#fff}</style></head>
<body>
<div class="artboard" data-artboard="main" data-width="600" data-height="300"><p>Hello</p></div>
<div class="artboard" data-artboard="other" data-width="600" data-height="300"></div>
</body></html>`);
  return d;
}

test("components: add copies CSS and returns the snippet; --insert edits only the chosen artboard and links CSS once", async () => {
  const d = baseProject();
  const r = addBlock("badge", d);
  assert.ok(fs.existsSync(path.join(d, "blocks", "badge.css")));
  assert.match(r.snippet, /hc-badge/);
  assert.equal(fs.readFileSync(path.join(d, "index.html"), "utf-8").includes("hc-badge"), false, "no insert without --insert");

  const ins = addBlock("badge", d, { insertInto: "main" });
  const html = fs.readFileSync(path.join(d, "index.html"), "utf-8");
  assert.equal((html.match(/hc-badge"/g) ?? []).length, 1);
  assert.equal((html.match(/blocks\/badge\.css/g) ?? []).length, 1);
  assert.ok(html.indexOf("hc-badge") < html.indexOf('data-artboard="other"'), "inserted into the first artboard");
  assert.ok(html.indexOf("hc-badge") > html.indexOf("Hello"), "appended at the end of the artboard");
  assert.equal(ins.inserted.artboard, "main");

  addBlock("badge", d, { insertInto: "other" });
  const twice = fs.readFileSync(path.join(d, "index.html"), "utf-8");
  assert.equal((twice.match(/blocks\/badge\.css/g) ?? []).length, 1, "stylesheet linked once");
  assert.equal((twice.match(/hc-badge"/g) ?? []).length, 2);

  assert.equal(checkProject(d).ok, true);
  const pf = await runPreflight({ projectDir: d });
  assert.deepEqual(pf.issues.filter((i) => i.level === "error"), []);
  const out = path.join(tmp(), "o.png");
  await renderProject({ projectDir: d, outPath: out, artboardId: "main" });
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let i = 0; i < data.length; i += 3) if (data[i] === 198 && data[i + 1] === 40 && data[i + 2] === 40) red++;
  assert.ok(red > 200, `badge background pixels ${red}`);
  assert.equal(info.width, 600);
});

test("components: errors for unknown artboard, differing existing CSS, footer renders at the bottom", async () => {
  const d = baseProject();
  assert.throws(() => addBlock("badge", d, { insertInto: "ghost" }), /Artboard "ghost" not found/);
  assert.equal(fs.existsSync(path.join(d, "blocks")), false, "a failed insert leaves nothing behind");
  fs.mkdirSync(path.join(d, "blocks"));
  fs.writeFileSync(path.join(d, "blocks", "badge.css"), "/* mine */");
  assert.throws(() => addBlock("badge", d), /already exists and differs/);
  assert.doesNotThrow(() => addBlock("badge", d, { force: true }));

  const f = baseProject();
  addBlock("contact-footer", f, { insertInto: "main" });
  const out = path.join(tmp(), "f.png");
  await renderProject({ projectDir: f, outPath: out, artboardId: "main" });
  const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
  assert.deepEqual(px(300, 290), [37, 64, 101], "navy strip at the bottom");
  assert.deepEqual(px(300, 100), [255, 255, 255]);
});
