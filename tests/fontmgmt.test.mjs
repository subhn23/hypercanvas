import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { listFonts, projectText, removeFont, subsetFonts } from "../dist/core/fontmgmt.js";
import { renderProject } from "../dist/core/renderer.js";

const here = path.dirname(new URL(import.meta.url).pathname);
const MUKTA = path.join(here, "fixtures", "mukta");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-fm-"));
function project(body = `<p style="font-family:Mukta">Hello</p>`, extraCss = "") {
  const d = tmp();
  fs.cpSync(MUKTA, d, { recursive: true });
  fs.rmSync(path.join(d, "LICENSE.txt"), { force: true });
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fonts.css"><style>*{margin:0}.artboard{width:420px;height:160px;background:#fff;color:#000;font:40px/1.3 Mukta,sans-serif;padding:10px}${extraCss}</style></head><body><div class="artboard" data-artboard="a" data-width="420" data-height="160">${body}</div></body></html>`);
  return d;
}

test("listFonts: faces, sizes, unicode ranges and used/unused", () => {
  const d = project();
  const fonts = listFonts(d);
  assert.equal(fonts.length, 2);
  assert.ok(fonts.every((f) => f.family === "Mukta" && f.weight === "400" && f.exists && f.bytes > 1000 && f.unicodeRange));
  assert.ok(fonts.every((f) => f.used), "family is referenced in the artboard CSS");
  const unused = project(`<p>x</p>`).replace ? project(`<p>x</p>`) : "";
  fs.writeFileSync(path.join(unused, "index.html"), `<!DOCTYPE html><html><head><link rel="stylesheet" href="fonts.css"></head><body><div class="artboard" data-width="10" data-height="10">x</div></body></html>`);
  assert.ok(listFonts(unused).every((f) => !f.used));
  fs.rmSync(path.join(d, "assets", "fonts", "Mukta-400-latin.woff2"));
  assert.equal(listFonts(d).filter((f) => !f.exists).length, 1);
  assert.deepEqual(listFonts(tmp().toString() && (() => { const e = tmp(); fs.writeFileSync(path.join(e, "index.html"), "<html></html>"); return e; })()), []);
});

test("removeFont: rules and files go, other families stay, unknown family errors, weight filter", () => {
  const d = project();
  fs.appendFileSync(path.join(d, "fonts.css"), `\n@font-face {\n  font-family: "Other";\n  font-weight: 700;\n  src: url("assets/fonts/Mukta-400-latin.woff2") format("woff2");\n}\n`);
  assert.throws(() => removeFont(d, "Nope"), /No @font-face for "Nope". Declared families: Mukta, Other/);
  assert.throws(() => removeFont(d, "Mukta", { weight: "900" }), /weight 900/);
  const r = removeFont(d, "mukta");
  assert.equal(r.removedFaces, 2);
  // devanagari file is gone; latin file is still referenced by "Other", so it stays
  assert.deepEqual(r.deletedFiles, ["assets/fonts/Mukta-400-devanagari.woff2"]);
  assert.ok(fs.existsSync(path.join(d, "assets/fonts/Mukta-400-latin.woff2")));
  assert.deepEqual(listFonts(d).map((f) => f.family), ["Other"]);
  assert.ok(r.warnings.some((w) => /still referenced/.test(w)));
  const css = fs.readFileSync(path.join(d, "fonts.css"), "utf-8");
  assert.doesNotMatch(css, /"Mukta"/);
  assert.match(css, /"Other"/);
  // keepFiles
  const k = project();
  const rk = removeFont(k, "Mukta", { keepFiles: true });
  assert.deepEqual(rk.deletedFiles, []);
  assert.ok(fs.existsSync(path.join(k, "assets/fonts/Mukta-400-latin.woff2")));
  assert.equal(listFonts(k).length, 0);
});

test("projectText: visible text, entities, attributes and CSS content; ignores scripts/styles/comments", () => {
  const d = project(`<p>Héllo &amp; नमस्ते &#2325;</p><img alt="Logo text"><script>var hidden="SCRIPTONLY"</script><!-- COMMENTED -->`, `.x::before{content:"\\2605 Star"}`);
  const t = projectText(d);
  assert.match(t, /Héllo & नमस्ते क/);
  assert.match(t, /Logo text/);
  assert.match(t, /★Star/);
  assert.doesNotMatch(t, /SCRIPTONLY|COMMENTED|box-sizing/);
});

async function render(d, name) {
  const out = path.join(tmp(), name);
  await renderProject({ projectDir: d, outPath: out });
  return sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

test("subset: files shrink a lot, backups kept, and Hindi conjuncts + Latin render pixel-identical", async () => {
  const text = "प्रथमेश अस्पताल क्षत्रिय ज्ञान श्री Hello World 24×7";
  const d = project(`<p>${text}</p>`);
  const before = await render(d, "before.png");
  const sizeBefore = listFonts(d).reduce((s, f) => s + f.bytes, 0);
  const r = await subsetFonts({ projectDir: d });
  assert.ok(r.totalAfter < r.totalBefore * 0.5, `saved ${r.totalBefore} -> ${r.totalAfter}`);
  assert.equal(listFonts(d).reduce((s, f) => s + f.bytes, 0), r.totalAfter);
  assert.ok(sizeBefore > r.totalAfter);
  for (const f of listFonts(d)) assert.ok(fs.existsSync(path.join(d, "assets/fonts/original", path.basename(f.file))));
  const after = await render(d, "after.png");
  assert.equal(after.info.width, before.info.width);
  let sum = 0;
  for (let i = 0; i < after.data.length; i++) sum += (after.data[i] - before.data[i]) ** 2;
  const rmse = Math.sqrt(sum / after.data.length);
  assert.ok(rmse < 0.5, `subset render differs (RMSE ${rmse.toFixed(3)})`);
  const ink = [...after.data].filter((v) => v < 100).length;
  assert.ok(ink > 800, `text actually rendered (${ink})`);
});

test("subset negative control: a character that was not kept does NOT render the same (proves the pixel test is real)", async () => {
  const d = project(`<p>Hello</p>`);
  await subsetFonts({ projectDir: d, keepAscii: false });
  fs.writeFileSync(path.join(d, "index.html"), fs.readFileSync(path.join(d, "index.html"), "utf-8").replace("Hello", "Hello क्षत्रिय"));
  const original = project(`<p>Hello क्षत्रिय</p>`);
  const [a, b] = [await render(d, "a.png"), await render(original, "b.png")];
  let diff = 0;
  for (let i = 0; i < a.data.length; i++) if (Math.abs(a.data[i] - b.data[i]) > 40) diff++;
  assert.ok(diff > 300, `missing glyphs should change the picture (${diff} px)`);
});

test("subset options: --text keeps extra characters, dry-run changes nothing, family filter, no-backup, missing family", async () => {
  const d = project(`<p>ab</p>`);
  const sizes = () => listFonts(d).map((f) => f.bytes);
  const before = sizes();
  const dry = await subsetFonts({ projectDir: d, dryRun: true });
  assert.deepEqual(sizes(), before);
  assert.ok(dry.totalAfter < dry.totalBefore);
  assert.equal(fs.existsSync(path.join(d, "assets/fonts/original")), false);
  const small = await subsetFonts({ projectDir: project(`<p>ab</p>`), keepAscii: false, backup: false });
  const big = await subsetFonts({ projectDir: project(`<p>ab</p>`), keepAscii: false, extraText: "क्षत्रिय ज्ञान प्रथमेश अस्पताल", backup: false });
  assert.ok(big.totalAfter > small.totalAfter, "extra text keeps more glyphs");
  const nb = project(`<p>x</p>`);
  await subsetFonts({ projectDir: nb, backup: false });
  assert.equal(fs.existsSync(path.join(nb, "assets/fonts/original")), false);
  await assert.rejects(subsetFonts({ projectDir: d, family: "Nope" }), /No @font-face for "Nope"/);
  const warn = project(`<p>x</p><script>1</script>`);
  assert.ok((await subsetFonts({ projectDir: warn, dryRun: true })).warnings.some((w) => /scripts/.test(w)));
  const again = await subsetFonts({ projectDir: d });
  const twice = await subsetFonts({ projectDir: d });
  assert.ok(twice.results.every((r) => r.skipped === "already minimal" || r.after <= r.before), "idempotent");
  assert.ok(again.totalAfter > 0);
});
