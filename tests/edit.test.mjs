import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { editElement, getElementStyles, locateElement, setArtboardSize, updateCssVariable } from "../dist/core/edit.js";
import { checkProject, parseArtboardsFromHtml } from "../dist/core/project.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-ed-"));
const HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="theme.css">
<style>
  :root { --accent: #0a7690; --gap: 8px }
  .artboard { width: 400px; height: 200px; position: relative; background: var(--accent) }
</style>
</head>
<body>
<div class="artboard" data-artboard="a" data-width="400" data-height="200">
  <h1 id="title" style="color:#fff;margin:0">Hello <b>World</b></h1>
  <p id="msg" class="note">Plain text</p>
  <img id="pic" src="x.png" alt="">
</div>
<div class="artboard" data-artboard="b" data-width="400" data-height="200" style="width:400px;height:200px"><span>Second</span></div>
</body>
</html>
`;
function project() {
  const d = tmp();
  fs.writeFileSync(path.join(d, "index.html"), HTML);
  fs.writeFileSync(path.join(d, "theme.css"), ":root{--brand:#254065;--accent:#111}\n.x{color:var(--brand)}\n");
  fs.writeFileSync(path.join(d, "x.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  return d;
}
const idx = (html, needle) => {
  // document-order index of the element whose start tag contains `needle`
  const tags = [...html.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*>/g)].filter((m) => !m[0].startsWith("<!"));
  const i = tags.findIndex((m) => m[0].includes(needle));
  assert.ok(i >= 0, needle);
  return i;
};
const read = (d) => fs.readFileSync(path.join(d, "index.html"), "utf-8");

test("locateElement returns the source line; stale tag/index are rejected", () => {
  const d = project();
  const i = idx(read(d), 'id="msg"');
  const loc = locateElement(d, { docIndex: i, tag: "p" });
  assert.equal(loc.line, HTML.split("\n").findIndex((l) => l.includes('id="msg"')) + 1);
  assert.equal(loc.file, "index.html");
  assert.throws(() => locateElement(d, { docIndex: i, tag: "div" }), /is <p>, not <div>/);
  assert.throws(() => locateElement(d, { docIndex: 9999 }), /No element at index/);
});

test("editElement text: replaces only the text, escapes it, keeps everything else byte-identical", () => {
  const d = project();
  const i = idx(read(d), 'id="msg"');
  const r = editElement(d, { docIndex: i, tag: "p", text: `Fish & <chips>` });
  assert.deepEqual(r.changed, ["text"]);
  const after = read(d);
  assert.equal(after, HTML.replace("Plain text", "Fish &amp; &lt;chips&gt;"));
  // Hindi text round-trips
  editElement(d, { docIndex: i, tag: "p", text: "प्रथमेश अस्पताल" });
  assert.match(read(d), /<p id="msg" class="note">प्रथमेश अस्पताल<\/p>/);
});

test("editElement text: refuses elements with children, void elements and script/style", () => {
  const d = project();
  const h1 = idx(read(d), 'id="title"');
  assert.throws(() => editElement(d, { docIndex: h1, text: "x" }), /contains other elements/);
  assert.throws(() => editElement(d, { docIndex: idx(read(d), 'id="pic"'), text: "x" }), /Cannot set text/);
  assert.throws(() => editElement(d, { docIndex: idx(read(d), "<style"), text: "x" }), /Cannot set text/);
  assert.equal(read(d), HTML, "failed edits change nothing");
});

test("editElement style: merges into an existing style, adds one when absent, removes with empty value", () => {
  const d = project();
  const h1 = idx(read(d), 'id="title"');
  editElement(d, { docIndex: h1, style: { color: "#c62828", "font-size": "48px" } });
  assert.match(read(d), /<h1 id="title" style="color:#c62828;margin:0;font-size:48px">/);
  editElement(d, { docIndex: h1, style: { margin: "" } });
  assert.match(read(d), /<h1 id="title" style="color:#c62828;font-size:48px">/);
  const p = idx(read(d), 'id="msg"');
  editElement(d, { docIndex: p, style: { "background-color": "rgb(1, 2, 3)", "font-family": '"Mukta", sans-serif' } });
  assert.match(read(d), /<p style="background-color:rgb\(1, 2, 3\);font-family:&quot;Mukta&quot;, sans-serif" id="msg" class="note">|<p id="msg" class="note" style=/);
  editElement(d, { docIndex: h1, style: { color: "" , "font-size": ""} });
  assert.doesNotMatch(read(d).split("\n").find((l) => l.includes('id="title"')), /style=".+"/);
});

test("editElement style: property allow-list and value sanitizing; combined text+style in one write", () => {
  const d = project();
  const p = idx(read(d), 'id="msg"');
  assert.throws(() => editElement(d, { docIndex: p, style: { "pointer-events": "none" } }), /cannot be edited/);
  assert.throws(() => editElement(d, { docIndex: p, style: { color: "red; } body { display:none" } }), /Invalid value/);
  assert.throws(() => editElement(d, { docIndex: p, style: { background: "url(https://evil.example/x.png)" } }), /External URLs/);
  assert.throws(() => editElement(d, { docIndex: p, style: { color: "</style><script>" } }), /Invalid value/);
  assert.throws(() => editElement(d, { docIndex: p }), /Nothing to change/);
  assert.equal(read(d), HTML);
  const r = editElement(d, { docIndex: p, text: "Both", style: { color: "#123456" } });
  assert.deepEqual(r.changed.sort(), ["style:color", "text"]);
  assert.match(read(d), />Both<\/p>/);
  assert.match(read(d), /color:#123456/);
  assert.equal(checkProject(d).ok, true);
});

test("updateCssVariable: updates every declaration in linked CSS and <style>, only declarations (not usages)", () => {
  const d = project();
  const r = updateCssVariable(d, "--accent", "#ff0000");
  assert.deepEqual(r.updated.map((u) => [u.file, u.count, u.previous]).sort(), [["index.html", 1, ["#0a7690"]], ["theme.css", 1, ["#111"]]]);
  assert.match(read(d), /--accent: #ff0000;/);
  assert.match(read(d), /background: var\(--accent\)/, "usage untouched");
  assert.match(fs.readFileSync(path.join(d, "theme.css"), "utf-8"), /--accent:#ff0000\}/);
  const brand = updateCssVariable(d, "--brand", "navy");
  assert.equal(brand.updated.length, 1);
  assert.match(fs.readFileSync(path.join(d, "theme.css"), "utf-8"), /--brand:navy;/);
  // last declaration without a trailing semicolon
  updateCssVariable(d, "--gap", "16px");
  assert.match(read(d), /--gap: 16px\s*\}/);
});

test("updateCssVariable: validation (name, value, undeclared, external urls)", () => {
  const d = project();
  assert.throws(() => updateCssVariable(d, "accent", "red"), /Invalid custom property/);
  assert.throws(() => updateCssVariable(d, "--nope", "red"), /not declared/);
  assert.throws(() => updateCssVariable(d, "--accent", ""), /Invalid value/);
  assert.throws(() => updateCssVariable(d, "--accent", "red; } *{display:none"), /Invalid value/);
  assert.throws(() => updateCssVariable(d, "--accent", "url(//evil.example/a.png)"), /External URLs/);
  assert.equal(read(d), HTML);
});

test("setArtboardSize: data attrs and inline size, other artboards untouched, parser sees the new size", () => {
  const d = project();
  const r = setArtboardSize(d, "a", 1080, 1350);
  assert.deepEqual([r.width, r.height], [1080, 1350]);
  const after = read(d);
  const abs = parseArtboardsFromHtml(after);
  assert.deepEqual(abs, [{ id: "a", width: 1080, height: 1350 }, { id: "b", width: 400, height: 200 }]);
  assert.match(after, /<div class="artboard" [^>]*style="width:1080px;height:1350px"|style="width:1080px;height:1350px"[^>]*data-artboard="a"/);
  // second artboard already had inline style; editing it replaces, not duplicates
  setArtboardSize(d, "b", 600, 300);
  const b = read(d).split("\n").find((l) => l.includes('data-artboard="b"'));
  assert.equal((b.match(/style=/g) ?? []).length, 1);
  assert.match(b, /width:600px;height:300px/);
  assert.match(b, /data-width="600"/);
  assert.throws(() => setArtboardSize(d, "zzz", 10, 10), /not found. Available: a, b/);
  assert.throws(() => setArtboardSize(d, "a", 0, 10), /Invalid width/);
  assert.throws(() => setArtboardSize(d, "a", 10.5, 10), /Invalid width/);
  assert.equal(checkProject(d).ok, true);
});

test("getElementStyles: computed styles, artboard-relative rect, and clear errors", async () => {
  const d = project();
  const r = await getElementStyles(d, "#title");
  assert.equal(r.tag, "h1");
  assert.equal(r.matches, 1);
  assert.equal(r.styles.color, "rgb(255, 255, 255)");
  assert.equal(r.artboardRect.artboard, "a");
  assert.equal(r.artboardRect.x, 0);
  assert.equal(r.text, "Hello World");
  const multi = await getElementStyles(d, ".artboard", ["width", "background-color"]);
  assert.equal(multi.matches, 2);
  assert.deepEqual(Object.keys(multi.styles), ["width", "background-color"]);
  assert.equal(multi.styles.width, "400px");
  assert.equal(multi.styles["background-color"], "rgb(10, 118, 144)");
  await assert.rejects(getElementStyles(d, "#ghost"), /No element matches/);
  await assert.rejects(getElementStyles(d, "##bad"), /Invalid selector/);
  await assert.rejects(getElementStyles(d, "h1", ["Color;"]), /Invalid property/);
});

test("editElement classes: add, add to existing, remove, dedupe, and validate names", () => {
  const d = project();
  const i = idx(read(d), 'id="msg"');
  let r = editElement(d, { docIndex: i, tag: "p", classes: { add: ["ts-heading"] } });
  assert.deepEqual(r.changed, ["class:+ts-heading"]);
  assert.match(read(d), /<p id="msg" class="note ts-heading">/);
  assert.throws(() => editElement(d, { docIndex: i, classes: { add: ["ts-heading"] } }), /Nothing to change/); // already present
  r = editElement(d, { docIndex: i, classes: { remove: ["ts-heading"], add: ["ts-body"] } });
  assert.match(read(d), /<p id="msg" class="note ts-body">/);
  // untouched siblings stay byte-identical
  assert.equal(read(d).replace(/class="note ts-body"/, 'class="note"'), HTML);
  // no class attr yet -> one is created
  const j = idx(read(d), 'id="title"');
  editElement(d, { docIndex: j, classes: { add: ["big"] } });
  assert.match(read(d), /<h1 class="big" id="title" style="color:#fff;margin:0">/);
  // removing the last class drops the attribute
  editElement(d, { docIndex: j, classes: { remove: ["big"] } });
  assert.match(read(d), /<h1 id="title" style="color:#fff;margin:0">/);
  assert.throws(() => editElement(d, { docIndex: i, classes: { add: ['x" onclick="y'] } }), /Invalid class name/);
  assert.throws(() => editElement(d, { docIndex: i, classes: { add: [] } }), /Nothing to change/);
});
