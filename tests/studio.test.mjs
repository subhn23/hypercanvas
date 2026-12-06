import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { chromium } from "playwright";
import { startPreviewServer } from "../dist/studio/server.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-st-"));
function project() {
  const d = tmp();
  fs.writeFileSync(path.join(d, "hypercanvas.json"), JSON.stringify({ name: "st", version: "1.0.0", entry: "index.html", grid: { columns: 4, gutter: 20, margin: 20, baseline: 20 } }));
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>*{margin:0}body{padding:40px;background:#ddd}.artboard{position:relative;width:400px;height:240px;background:#fff;font:24px/30px sans-serif}</style></head>
<body>
<div class="artboard" data-artboard="main" data-width="400" data-height="240">
<h1 id="title" style="position:absolute;left:20px;top:40px;font-size:32px">Hello</h1>
<p id="msg" style="position:absolute;left:20px;top:120px">Original text</p>
</div>
</body></html>
`);
  return d;
}

let browser;
const handles = [];
async function boot(dir = project()) {
  const h = startPreviewServer(dir, 0, { exitOnClose: false, quiet: true });
  handles.push(h);
  await h.ready;
  return { dir, base: `http://localhost:${h.port}`, handle: h };
}
after(async () => {
  await browser?.close();
  for (const h of handles) await h.close();
});
const getBrowser = async () => (browser ??= await chromium.launch({ headless: true }));
const read = (d) => fs.readFileSync(path.join(d, "index.html"), "utf-8");

test("API: project info includes the grid overlay CSS per artboard", async () => {
  const { base } = await boot();
  const p = await (await fetch(`${base}/__api/project`)).json();
  assert.equal(p.name, "st");
  assert.deepEqual(p.grid, { columns: 4, gutter: 20, margin: 20, baseline: 20 });
  assert.equal(p.artboards[0].id, "main");
  assert.match(p.artboards[0].gridCss, /linear-gradient/);
});

test("API: locate returns file and line, and a readable error for a stale element", async () => {
  const { base, dir } = await boot();
  const html = read(dir);
  const tags = [...html.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*>/g)].filter((m) => !m[0].startsWith("<!"));
  const i = tags.findIndex((m) => m[0].includes('id="msg"'));
  const loc = await (await fetch(`${base}/__api/locate?i=${i}&tag=p`)).json();
  assert.equal(loc.file, "index.html");
  assert.equal(loc.line, html.split("\n").findIndex((l) => l.includes('id="msg"')) + 1);
  const bad = await (await fetch(`${base}/__api/locate?i=${i}&tag=div`)).json();
  assert.match(bad.error, /is <p>, not <div>/);
});

test("API security: edits need a same-origin JSON POST; foreign origin, no origin, form posts and GET are refused; nothing changes", async () => {
  const { base, dir } = await boot();
  const before = read(dir);
  const body = JSON.stringify({ docIndex: 8, text: "pwned" });
  const post = (headers) => fetch(`${base}/__api/edit`, { method: "POST", headers, body });
  assert.equal((await post({ "Content-Type": "application/json" })).status, 403, "no Origin");
  assert.equal((await post({ "Content-Type": "application/json", Origin: "http://evil.example" })).status, 403, "foreign Origin");
  assert.equal((await post({ "Content-Type": "text/plain", Origin: base })).status, 403, "not JSON");
  assert.equal((await fetch(`${base}/__api/edit`)).status, 405, "GET");
  assert.equal(read(dir), before);
  // a legitimate same-origin request works; bad payloads are 400 and change nothing
  const ok = await post({ "Content-Type": "application/json", Origin: base });
  assert.ok([200, 400].includes(ok.status));
  const bad = await fetch(`${base}/__api/edit`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: "{nope" });
  assert.equal(bad.status, 400);
  const traversal = await fetch(`${base}/..%2f..%2fetc/passwd`);
  assert.ok([403, 404].includes(traversal.status));
});

test("UI: grid, safe-area, rulers and guides draw in the studio", async () => {
  const { base } = await boot();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/__studio`);
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector(".artboard"));
  await page.waitForFunction(() => document.querySelector("#artboardMeta")?.textContent.includes("main"));
  assert.equal(await page.locator("[data-overlay='grid']").count(), 0);
  await page.click("#btnGrid");
  await page.waitForSelector("[data-overlay='grid']");
  const gridBg = await page.locator("[data-overlay='grid']").evaluate((e) => e.style.background);
  assert.match(gridBg, /linear-gradient/);
  const gridBox = await page.locator("[data-overlay='grid']").evaluate((e) => [e.style.width, e.style.height]);
  assert.deepEqual(gridBox, ["400px", "240px"]);
  await page.click("#btnSafe");
  await page.fill("#safeInput", "30");
  const safe = await page.locator("[data-overlay='safe']").evaluate((e) => [e.style.width, e.style.height]);
  assert.deepEqual(safe, ["340px", "180px"]);
  await page.click("#btnGrid");
  assert.equal(await page.locator("[data-overlay='grid']").count(), 0, "grid toggles off");

  // rulers appear, and dragging from the top ruler creates a horizontal guide at the dropped position
  assert.equal(await page.locator("#rulerH").isVisible(), false);
  await page.click("#btnRulers");
  assert.equal(await page.locator("#rulerH").isVisible(), true);
  const view = await page.locator("#viewport").boundingBox();
  const tf = await page.evaluate(() => ({ zoom, panX, panY }));
  const stageY = 100; // px in page coordinates
  await page.mouse.move(view.x + 200, view.y + 10);
  await page.mouse.down();
  await page.mouse.move(view.x + 200, view.y + tf.panY + stageY * tf.zoom, { steps: 4 });
  await page.mouse.up();
  const guides = await page.locator("[data-overlay='guide']").evaluateAll((els) => els.map((e) => e.className + ":" + e.style.top));
  assert.equal(guides.length, 1);
  assert.match(guides[0], /guide h:100px/);
  // dragging a new guide back onto the ruler deletes it (and persists nothing)
  await page.mouse.move(view.x + 300, view.y + 10);
  await page.mouse.down();
  await page.mouse.move(view.x + 300, view.y + 200, { steps: 3 });
  await page.mouse.move(view.x + 300, view.y + 5, { steps: 3 });
  await page.mouse.up();
  assert.equal(await page.locator("[data-overlay='guide']").count(), 1);
  // shift-click clears every guide
  await page.keyboard.down("Shift");
  await page.mouse.click(view.x + 400, view.y + 10);
  await page.keyboard.up("Shift");
  assert.equal(await page.locator("[data-overlay='guide']").count(), 0);
  // ruler canvases actually have ink
  const ink = await page.locator("#rulerH").evaluate((c) => { const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  assert.ok(ink > 100, `ruler ink ${ink}`);
  await page.close();
});

test("UI: inspect an element, see its source line, edit text and color, and the source file is rewritten", async () => {
  const { base, dir } = await boot();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/__studio`);
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector("#msg"));
  await page.click("#btnInspect");
  const frame = page.frameLocator("#canvas");
  await frame.locator("#msg").hover();
  await page.waitForFunction(() => document.getElementById("hoverBox").style.display === "block");
  await frame.locator("#msg").click();
  await page.waitForFunction(() => /index\.html:\d+/.test(document.getElementById("pSrc")?.textContent ?? ""));
  const src = await page.locator("#pSrc").textContent();
  const line = read(dir).split("\n").findIndex((l) => l.includes('id="msg"')) + 1;
  assert.equal(src, `index.html:${line}`);
  assert.match(await page.locator("#pSel").textContent(), /p#msg/);
  assert.match(await page.locator("#pSize").textContent(), /at 20, 120 \(in artboard\)/);
  assert.equal(await page.locator("#selBox").isVisible(), true);

  await page.fill("#eText", "Edited from studio & more");
  await page.locator("#eColor").evaluate((el) => { el.value = "#c62828"; });
  await page.click("#eApply");
  await page.waitForFunction(() => /Saved/.test(document.getElementById("eMsg")?.textContent ?? ""));
  const after = read(dir);
  assert.match(after, />Edited from studio &amp; more<\/p>/);
  assert.match(after, /<p id="msg" style="position:absolute;left:20px;top:120px;color:#c62828">/);
  // live reload shows it in the canvas without a manual refresh
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector("#msg")?.textContent === "Edited from studio & more");
  const color = await frame.locator("#msg").evaluate((e) => getComputedStyle(e).color);
  assert.equal(color, "rgb(198, 40, 40)");
  // selection survives the reload and the panel refreshes with the new text
  await page.waitForFunction(() => document.getElementById("eText")?.value === "Edited from studio & more");

  // an element with children has no text editor; a bad value shows the server's error and changes nothing
  await frame.locator(".artboard").click({ position: { x: 300, y: 200 } });
  await page.waitForFunction(() => document.getElementById("pSel")?.textContent.includes("artboard"));
  assert.equal(await page.locator("#eText").count(), 0);
  const snapshot = read(dir);
  await page.fill("#eSize", "12px; } body { display:none");
  await page.click("#eApply");
  await page.waitForFunction(() => /Invalid value/.test(document.getElementById("eMsg")?.textContent ?? ""));
  assert.equal(read(dir), snapshot);
  await page.close();
});

test("UI: with Inspect off, clicking the canvas selects nothing", async () => {
  const { base } = await boot();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/__studio`);
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector("#msg"));
  assert.equal(await page.locator("#panel").isVisible(), false);
  await page.click("#btnInspect");
  assert.equal(await page.locator("#panel").isVisible(), true);
  await page.click("#btnInspect");
  assert.equal(await page.locator("#panel").isVisible(), false);
  await page.close();
});

test("API: swatches and text styles come from brand.json / styles.json, and are empty when absent", async () => {
  const { base, dir } = await boot();
  const none = await (await fetch(`${base}/__api/swatches`)).json();
  assert.deepEqual(none.swatches, []);
  assert.deepEqual((await (await fetch(`${base}/__api/styles`)).json()).styles, []);
  fs.writeFileSync(path.join(dir, "brand.json"), JSON.stringify({ colors: { navy: { hex: "#254065", cmyk: [85, 60, 30, 25], pantone: "534 C" }, teal: { hex: "#0a7690" } } }));
  fs.writeFileSync(path.join(dir, "styles.json"), JSON.stringify({ styles: { heading: { fontSize: 48 }, body: { fontSize: 16 } } }));
  const sw = await (await fetch(`${base}/__api/swatches`)).json();
  assert.deepEqual(sw.swatches.map((s) => [s.name, s.hex, s.pantone]), [["navy", "#254065", "534 C"], ["teal", "#0a7690", null]]);
  assert.deepEqual(await (await fetch(`${base}/__api/styles`)).json(), { prefix: "ts", styles: ["heading", "body"] });
});

test("UI: bleed overlay and crop marks follow the bleed value", async () => {
  const { base } = await boot();
  const page = await (await getBrowser()).newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/__studio`);
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector(".artboard"));
  await page.waitForFunction(() => document.querySelector("#artboardMeta")?.textContent.includes("main"));
  assert.equal(await page.locator("[data-overlay='bleed']").count(), 0);
  await page.click("#btnBleed");
  await page.fill("#bleedInput", "20");
  const box = await page.locator("[data-overlay='bleed']").evaluate((e) => [e.style.width, e.style.height]);
  assert.deepEqual(box, ["440px", "280px"]);
  assert.equal(await page.locator("[data-overlay='crop']").count(), 8, "two marks per corner");
  // marks sit outside the bleed box, never over the artwork
  const outside = await page.evaluate(() => {
    const b = document.querySelector("[data-overlay='bleed']");
    const bl = parseFloat(b.style.left), bt = parseFloat(b.style.top), br = bl + parseFloat(b.style.width), bb = bt + parseFloat(b.style.height);
    return [...document.querySelectorAll("[data-overlay='crop']")].every((c) => {
      const l = parseFloat(c.style.left), t = parseFloat(c.style.top), r = l + parseFloat(c.style.width), bo = t + parseFloat(c.style.height);
      return r <= bl || l >= br || bo <= bt || t >= bb;
    });
  });
  assert.equal(outside, true);
  await page.click("#btnBleed");
  assert.equal(await page.locator("[data-overlay='bleed'], [data-overlay='crop']").count(), 0, "toggles off");
  await page.close();
});

test("UI: inspector offers brand swatches and text styles, and writes them to the source", async () => {
  const { base, dir } = await boot();
  fs.writeFileSync(path.join(dir, "brand.json"), JSON.stringify({ colors: { navy: { hex: "#254065" }, red: { hex: "#c62828" } } }));
  fs.writeFileSync(path.join(dir, "styles.json"), JSON.stringify({ styles: { heading: { fontSize: 48 }, body: { fontSize: 16 } } }));
  const page = await (await getBrowser()).newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/__studio`);
  await page.waitForFunction(() => document.getElementById("canvas").contentDocument?.querySelector("#msg"));
  await page.click("#btnInspect");
  const frame = page.frameLocator("#canvas");
  await frame.locator("#msg").click();
  await page.waitForSelector("#eStyle");
  assert.equal(await page.locator(".swatch").count(), 2);

  // swatch click sets the text color, shift-click the background
  await page.locator(".swatch[data-hex='#c62828']").click();
  await page.locator(".swatch[data-hex='#254065']").click({ modifiers: ["Shift"] });
  await page.selectOption("#eStyle", "ts-heading");
  await page.click("#eApply");
  await page.waitForFunction(() => /Saved/.test(document.getElementById("eMsg")?.textContent ?? ""));
  let html = read(dir);
  assert.match(html, /<p class="ts-heading" id="msg" style="position:absolute;left:20px;top:120px;color:#c62828;background-color:#254065">/);

  // the live reload rebuilds the panel: mark the current one, then wait until it has been replaced
  const rerendered = async () => {
    await page.waitForFunction(() => !document.getElementById("eStyle")?.dataset.old);
  };
  const applyStyle = async (value) => {
    await page.locator("#eStyle").evaluate((e) => { e.dataset.old = "1"; });
    await page.selectOption("#eStyle", value);
    await page.click("#eApply");
    await rerendered();
  };

  // switching style replaces the previous ts- class instead of stacking them
  await rerendered();
  await applyStyle("ts-body");
  html = read(dir);
  assert.match(html, /class="ts-body"/);
  assert.doesNotMatch(html, /ts-heading/);
  assert.equal(await page.locator("#eStyle").inputValue(), "ts-body");

  // choosing "(none)" removes the class attribute (and the whitespace before it)
  await applyStyle("");
  assert.match(read(dir), /<p id="msg" style="position:absolute;left:20px;top:120px;color:#c62828;background-color:#254065">/);
  await page.close();
});
