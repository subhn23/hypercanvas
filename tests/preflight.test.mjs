import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { runPreflight } from "../dist/core/preflight.js";

function png(w, h) {
  const crc = (buf) => {
    let c, crcv = 0xffffffff;
    for (let n = 0; n < buf.length; n++) {
      c = (crcv ^ buf[n]) & 0xff;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcv = (crcv >>> 8) ^ c;
    }
    return (crcv ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 128)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function project(body, { head = "", config, files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-pf-"));
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="UTF-8">${head}</head><body style="margin:0">${body}</body></html>`
  );
  if (config) fs.writeFileSync(path.join(dir, "hypercanvas.json"), JSON.stringify(config));
  for (const [name, data] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), data);
  }
  return dir;
}

const AB = (inner, style = "", extra = "") =>
  `<div class="artboard" data-artboard="a" data-width="400" data-height="300" ${extra} style="width:400px;height:300px;position:relative;background:#fff;color:#000;font:20px sans-serif;${style}">${inner}</div>`;
const rules = (r, level) =>
  r.issues.filter((i) => (level ? i.level === level : true)).map((i) => i.rule);

test("clean project passes with no issues", async () => {
  const r = await runPreflight({ projectDir: project(AB('<p style="margin:0;padding:30px">Hello</p>')) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.issues, []);
});

test("image-dpi: warns when image would be upscaled at the output scale", async () => {
  const body = AB('<img src="assets/p.png" style="position:absolute;left:30px;top:30px;width:200px;height:200px">');
  const dir = project(body, { files: { "assets/p.png": png(100, 100) } });
  const r = await runPreflight({ projectDir: dir });
  assert.ok(rules(r).includes("image-dpi"));
  assert.equal(r.images[0].naturalWidth, 100);
  assert.equal(r.images[0].pixelRatio, 0.5);
  assert.equal(r.images[0].effectiveDpi, 48);
});

test("image-dpi: no warning for a sharp image, but scale 2 flags a 1x image", async () => {
  const body = AB('<img src="assets/p.png" style="position:absolute;left:30px;top:30px;width:100px;height:100px">');
  const dir = project(body, { files: { "assets/p.png": png(100, 100) } });
  assert.ok(!rules(await runPreflight({ projectDir: dir })).includes("image-dpi"));
  assert.ok(rules(await runPreflight({ projectDir: dir, scale: 2 })).includes("image-dpi"));
});

test("image-dpi: minDpi from hypercanvas.json is enforced", async () => {
  const body = AB('<img src="assets/p.png" style="position:absolute;left:30px;top:30px;width:100px;height:100px">');
  const dir = project(body, {
    files: { "assets/p.png": png(100, 100) },
    config: { name: "t", version: "1", entry: "index.html", preflight: { minDpi: 150 } },
  });
  assert.ok(rules(await runPreflight({ projectDir: dir })).includes("image-dpi"));
});

test("image-dpi: CSS background-image with cover is measured", async () => {
  const body = AB("", "background-image:url(assets/p.png);background-size:cover;");
  const dir = project(body, { files: { "assets/p.png": png(100, 100) } });
  const r = await runPreflight({ projectDir: dir });
  assert.ok(rules(r).includes("image-dpi"));
  assert.equal(r.images.length, 1);
});

test("image-broken: missing image is an error", async () => {
  const dir = project(AB('<img src="assets/nope.png" style="width:50px;height:50px">'));
  const r = await runPreflight({ projectDir: dir });
  assert.equal(r.ok, false);
  assert.ok(rules(r, "error").includes("image-broken"));
});

test("font-missing: undeclared, uninstalled font family warns", async () => {
  const r = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;font-family:\'Zzz Not Installed\',serif">Hi</p>')),
  });
  assert.ok(rules(r).includes("font-missing"));
});

test("font-missing: generic families and declared fonts do not warn", async () => {
  const r = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;font-family:monospace">Hi</p>')),
  });
  assert.ok(!rules(r).includes("font-missing"));
});

test("font-load-error: declared font with a missing file is an error", async () => {
  const head = `<style>@font-face{font-family:Ghost;src:url(assets/ghost.ttf)}</style>`;
  const r = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;font-family:Ghost,sans-serif">Hi</p>'), { head }),
  });
  assert.ok(rules(r, "error").includes("font-load-error"));
});

test("font-devanagari: Hindi text without a covering font warns", async () => {
  const r = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px">नमस्ते</p>')),
  });
  assert.ok(rules(r).includes("font-devanagari"));
});

const IMPACT = "/System/Library/Fonts/Supplemental/Impact.ttf";
test("font-devanagari: a declared font with Devanagari unicode-range satisfies it", { skip: !fs.existsSync(IMPACT) }, async () => {
  const head = `<style>@font-face{font-family:Hin;src:url(assets/hin.ttf);unicode-range:U+0900-097F}</style>`;
  const r = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;font-family:Hin,sans-serif">नमस्ते</p>'), {
      head,
      files: { "assets/hin.ttf": fs.readFileSync(IMPACT) },
    }),
  });
  assert.ok(!rules(r).includes("font-devanagari"));
});

test("contrast: low-contrast text warns, high-contrast does not", async () => {
  const low = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;color:#bbb">Faint</p>')),
  });
  assert.ok(rules(low).includes("contrast"));
  const high = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;color:#000">Strong</p>')),
  });
  assert.ok(!rules(high).includes("contrast"));
});

test("contrast: large text uses the relaxed 3:1 threshold", async () => {
  // #888 on white is ~3.5:1 -> fails for normal text, passes for large text
  const normal = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;color:#888;font-size:16px">x</p>')),
  });
  const large = await runPreflight({
    projectDir: project(AB('<p style="margin:0;padding:30px;color:#888;font-size:32px">x</p>')),
  });
  assert.ok(rules(normal).includes("contrast"));
  assert.ok(!rules(large).includes("contrast"));
});

test("contrast: gradient backgrounds are skipped (unknown)", async () => {
  const r = await runPreflight({
    projectDir: project(
      AB('<p style="margin:0;padding:30px;color:#bbb">x</p>', "background-image:linear-gradient(#fff,#eee)")
    ),
  });
  assert.ok(!rules(r).includes("contrast"));
});

test("overflow: element extending past the artboard warns", async () => {
  const r = await runPreflight({
    projectDir: project(AB('<div style="position:absolute;left:350px;top:50px;width:120px;height:40px;background:red"></div>')),
  });
  const issue = r.issues.find((i) => i.rule === "overflow");
  assert.ok(issue);
  assert.match(issue.message, /right by 70px/);
});

test("text-clipped: overflow:hidden box with too much content warns", async () => {
  const r = await runPreflight({
    projectDir: project(
      AB('<div style="margin:30px;width:100px;height:20px;overflow:hidden">A very long line of text that wraps over several lines inside a tiny box</div>')
    ),
  });
  assert.ok(rules(r).includes("text-clipped"));
});

test("safe-area: text flush against the edge warns, and safeMargin 0 disables it", async () => {
  const body = AB('<p style="margin:0;padding:0">Edge</p>');
  assert.ok(rules(await runPreflight({ projectDir: project(body) })).includes("safe-area"));
  const off = project(body, {
    config: { name: "t", version: "1", entry: "index.html", preflight: { safeMargin: 0 } },
  });
  assert.ok(!rules(await runPreflight({ projectDir: off })).includes("safe-area"));
});

test("summary counts errors, warnings and rules", async () => {
  const dir = project(AB('<img src="assets/nope.png" style="width:50px;height:50px"><p style="margin:0;padding:30px;color:#ccc">x</p>'));
  const r = await runPreflight({ projectDir: dir });
  assert.equal(r.summary.errors, 1);
  assert.ok(r.summary.warnings >= 1);
  assert.equal(r.summary.byRule["image-broken"], 1);
});
