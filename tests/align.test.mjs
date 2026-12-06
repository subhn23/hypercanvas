import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { chromium } from "playwright";
import { alignElements, distributeElements } from "../dist/core/align.js";

let browser;
const getBrowser = async () => (browser ??= await chromium.launch({ headless: true }));
after(async () => browser?.close());

function project(body, css = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-al-"));
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <style>body{margin:0;background:#ccc} .artboard{position:relative;background:#fff;margin:0 0 20px 0} .box{position:absolute;background:#c33} ${css}</style>
</head>
<body>
  <!-- keep this comment -->
${body}
</body>
</html>
`;
  fs.writeFileSync(path.join(dir, "index.html"), html);
  fs.writeFileSync(path.join(dir, "hypercanvas.json"), JSON.stringify({ name: "t", version: "1", entry: "index.html" }));
  return { dir, html, file: path.join(dir, "index.html") };
}
const AB = (id, inner, w = 400, h = 300) =>
  `<div class="artboard" data-artboard="${id}" data-width="${w}" data-height="${h}" style="width:${w}px;height:${h}px">${inner}</div>`;

/** Real rendered rects, relative to their artboard. */
async function rects(dir, selector) {
  const page = await (await getBrowser()).newPage({ viewport: { width: 1200, height: 1200 } });
  await page.goto(pathToFileURL(path.join(dir, "index.html")).href);
  const out = await page.evaluate((sel) =>
    Array.from(document.querySelectorAll(sel)).map((el) => {
      const r = el.getBoundingClientRect();
      const a = el.closest(".artboard")?.getBoundingClientRect() ?? { left: 0, top: 0 };
      return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height, absX: r.left, absY: r.top };
    }), selector);
  await page.close();
  return out;
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.6, `${msg}: ${a} vs ${b}`);

test("center in artboard moves an absolutely positioned element and the render proves it", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="left:10px;top:10px;width:100px;height:40px"></div>`));
  const r = await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center", vertical: "middle" });
  assert.equal(r.written, true);
  const [b] = await rects(p.dir, "#b");
  near(b.x, (400 - 100) / 2, "x"); near(b.y, (300 - 40) / 2, "y");
  assert.deepEqual(r.changes[0].style, { left: "150px", top: "130px" });
});

test("only the style attribute changes; everything else in the file is byte-identical", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="left:10px;top:10px;width:100px;height:40px"></div>`));
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "left", vertical: "top" });
  const after = fs.readFileSync(p.file, "utf-8");
  assert.ok(after.includes("<!-- keep this comment -->"));
  assert.equal(after.replace(/style="[^"]*"/g, "S"), p.html.replace(/style="[^"]*"/g, "S"));
});

test("left/right/top/bottom alignment all land on the artboard edges", async () => {
  const mk = () => project(AB("a", `<div class="box" id="b" style="left:50px;top:60px;width:100px;height:40px"></div>`));
  for (const [opts, check] of [
    [{ horizontal: "left" }, (b) => near(b.x, 0, "left")],
    [{ horizontal: "right" }, (b) => near(b.x + b.w, 400, "right")],
    [{ vertical: "top" }, (b) => near(b.y, 0, "top")],
    [{ vertical: "bottom" }, (b) => near(b.y + b.h, 300, "bottom")],
  ]) {
    const p = mk();
    await alignElements({ projectDir: p.dir, selectors: ["#b"], ...opts });
    check((await rects(p.dir, "#b"))[0]);
  }
});

test("elements positioned with right/bottom are adjusted through those properties", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="right:10px;bottom:10px;width:100px;height:40px"></div>`));
  const r = await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "left", vertical: "top" });
  assert.deepEqual(Object.keys(r.changes[0].style).sort(), ["bottom", "right"]);
  const [b] = await rects(p.dir, "#b");
  near(b.x, 0, "x"); near(b.y, 0, "y");
});

test("position set by a CSS class (no inline style) gets an inline override inserted", async () => {
  const p = project(AB("a", `<div class="box pin" id="b"></div>`), ".pin{left:20px;top:20px;width:60px;height:60px}");
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center", vertical: "middle" });
  assert.match(fs.readFileSync(p.file, "utf-8"), /<div style="left:170px;top:120px" class="box pin" id="b">/);
  const [b] = await rects(p.dir, "#b");
  near(b.x, 170, "x"); near(b.y, 120, "y");
});

test("absolute element with no left/right/top/bottom at all is pinned from its current spot", async () => {
  const p = project(AB("a", `<p style="margin:30px 0 0 25px;padding:0">above</p><div class="box" id="b" style="width:50px;height:20px;position:absolute"></div>`));
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "right", vertical: "bottom" });
  const [b] = await rects(p.dir, "#b");
  near(b.x + b.w, 400, "right"); near(b.y + b.h, 300, "bottom");
});

test("relative elements move through left/top offsets", async () => {
  const p = project(AB("a", `<div id="b" style="position:relative;width:80px;height:30px;background:#33c"></div>`));
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center", vertical: "middle" });
  const [b] = await rects(p.dir, "#b");
  near(b.x, 160, "x"); near(b.y, 135, "y");
});

test("static elements are refused with a helpful message, unless forced", async () => {
  const p = project(AB("a", `<div id="b" style="width:80px;height:30px;background:#33c"></div>`));
  await assert.rejects(
    alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center" }),
    /not positioned \(position: static\).*position: absolute or relative/
  );
  assert.equal(fs.readFileSync(p.file, "utf-8"), p.html, "file untouched on error");
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center", vertical: "middle", force: true });
  assert.match(fs.readFileSync(p.file, "utf-8"), /position:relative/);
  const [b] = await rects(p.dir, "#b");
  near(b.x, 160, "x"); near(b.y, 135, "y");
});

test("existing inline styles - including url(data:...;base64) - are preserved", async () => {
  const bg = "url(data:image/png;base64,iVBORw0KGgo=)";
  const p = project(AB("a", `<div class="box" id="b" style="background:${bg};left:5px;top:5px;width:50px;height:50px;color:red"></div>`));
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "right" });
  const html = fs.readFileSync(p.file, "utf-8");
  assert.ok(html.includes(`background:${bg}`), "data URI with ';' must survive");
  assert.match(html, /color:red/);
  assert.match(html, /left:350px/); // 50px wide, flush right in a 400px artboard
});

test("align to selection and to first element", async () => {
  const body = AB("a", `<div class="box" id="b1" style="left:20px;top:10px;width:50px;height:20px"></div><div class="box" id="b2" style="left:120px;top:90px;width:70px;height:20px"></div><div class="box" id="b3" style="left:250px;top:200px;width:30px;height:20px"></div>`);
  const sel = project(body);
  await alignElements({ projectDir: sel.dir, selectors: ["#b1", "#b2", "#b3"], to: "selection", horizontal: "right" });
  const rs = await rects(sel.dir, ".box");
  for (const r of rs) near(r.x + r.w, 280, "right edge of the selection");
  const first = project(body);
  await alignElements({ projectDir: first.dir, selectors: ["#b2", "#b1", "#b3"], to: "first", horizontal: "left", vertical: "top" });
  const fr = await rects(first.dir, ".box");
  for (const r of fr) { near(r.x, 120, "left of first"); near(r.y, 90, "top of first"); }
  await assert.rejects(alignElements({ projectDir: first.dir, selectors: ["#b1"], to: "first", horizontal: "left" }), /at least two elements/);
});

test("class selector aligns every match, each to its own artboard", async () => {
  const p = project(
    AB("a", `<div class="box dot" style="left:0;top:0;width:20px;height:20px"></div>`, 400, 300) +
      AB("b", `<div class="box dot" style="left:0;top:0;width:20px;height:20px"></div>`, 200, 100)
  );
  const r = await alignElements({ projectDir: p.dir, selectors: [".dot"], horizontal: "center", vertical: "middle" });
  assert.equal(r.changes.length, 2);
  const [a, b] = await rects(p.dir, ".dot");
  near(a.x, 190, "a.x"); near(a.y, 140, "a.y");
  near(b.x, 90, "b.x"); near(b.y, 40, "b.y");
});

test("distribute x: equal gaps between the outermost elements", async () => {
  const p = project(AB("a", [10, 60, 330].map((l, i) => `<div class="box d" id="d${i}" style="left:${l}px;top:10px;width:${30 + i * 20}px;height:20px"></div>`).join("")));
  await distributeElements({ projectDir: p.dir, selectors: [".d"], axis: "x" });
  const rs = (await rects(p.dir, ".d")).sort((a, b) => a.x - b.x);
  near(rs[0].x, 10, "first stays"); near(rs[2].x + rs[2].w, 330 + 70, "last stays");
  const gap1 = rs[1].x - (rs[0].x + rs[0].w), gap2 = rs[2].x - (rs[1].x + rs[1].w);
  near(gap1, gap2, "equal gaps");
});

test("distribute with a fixed gap chains from the first element; y axis works", async () => {
  const p = project(AB("a", [10, 100, 200].map((t, i) => `<div class="box d" style="left:10px;top:${t}px;width:20px;height:${20 + i * 10}px"></div>`).join("")));
  await distributeElements({ projectDir: p.dir, selectors: [".d"], axis: "y", gap: 12 });
  const rs = (await rects(p.dir, ".d")).sort((a, b) => a.y - b.y);
  near(rs[0].y, 10, "first stays");
  near(rs[1].y - (rs[0].y + rs[0].h), 12, "gap 1"); near(rs[2].y - (rs[1].y + rs[1].h), 12, "gap 2");
  await assert.rejects(distributeElements({ projectDir: p.dir, selectors: [".d"], axis: "z" }), /Invalid axis/);
});

test("distribute argument checks", async () => {
  const p = project(AB("a", `<div class="box d" style="left:0;top:0;width:10px;height:10px"></div><div class="box d" style="left:50px;top:0;width:10px;height:10px"></div>`));
  await assert.rejects(distributeElements({ projectDir: p.dir, selectors: [".d"], axis: "x" }), /at least 3 elements/);
  await distributeElements({ projectDir: p.dir, selectors: [".d"], axis: "x", gap: 5 }); // 2 items are fine with a gap
});

test("dry-run reports the changes without touching the file", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="left:10px;top:10px;width:100px;height:40px"></div>`));
  const r = await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "center", dryRun: true });
  assert.equal(r.written, false);
  assert.equal(r.changes.length, 1);
  assert.equal(fs.readFileSync(p.file, "utf-8"), p.html);
});

test("already-aligned elements produce no edits", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="left:0;top:0;width:100px;height:40px"></div>`));
  const r = await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "left", vertical: "top" });
  assert.equal(r.changes.length, 0);
  assert.equal(r.written, false);
  assert.equal(fs.readFileSync(p.file, "utf-8"), p.html);
});

test("source mapping stays correct around implicit elements (table without tbody) and comments", async () => {
  const p = project(
    AB("a", `<table><tr><td id="c1">x</td></tr></table><!-- c --><div class="box" id="b" style="left:0;top:0;width:40px;height:40px"></div>`)
  );
  await alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "right", vertical: "bottom" });
  const html = fs.readFileSync(p.file, "utf-8");
  assert.match(html, /id="b"/);
  const [b] = await rects(p.dir, "#b");
  near(b.x + b.w, 400, "right"); near(b.y + b.h, 300, "bottom");
  assert.ok(html.includes("<table><tr><td id=\"c1\">x</td></tr></table><!-- c -->"), "neighbouring markup untouched");
});

test("argument and selector errors are clear", async () => {
  const p = project(AB("a", `<div class="box" id="b" style="left:0;top:0;width:10px;height:10px"></div>`));
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["#b"] }), /at least one of horizontal/);
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["#nope"], horizontal: "left" }), /No elements match "#nope"/);
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["div["], horizontal: "left" }), /Invalid selector/);
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["#b"], horizontal: "middle" }), /Invalid horizontal/);
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["#b"], vertical: "left" }), /Invalid vertical/);
  await assert.rejects(alignElements({ projectDir: p.dir, selectors: ["body"], horizontal: "left" }), /not inside an \.artboard/);
});
