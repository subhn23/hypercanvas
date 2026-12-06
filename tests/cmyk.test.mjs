import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { convertToCmyk, ghostscriptPath, inspectPdfColor } from "../dist/core/cmyk.js";
import { renderProject } from "../dist/core/renderer.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hc-cm-"));
const hasGs = !!ghostscriptPath();
function sourcePdf() {
  const d = tmp();
  fs.writeFileSync(path.join(d, "index.html"), `<!DOCTYPE html><html><body style="margin:0"><div class="artboard" data-artboard="a" data-width="300" data-height="200" style="width:300px;height:200px;background:#254065;color:#fff;font:28px Helvetica,sans-serif"><div style="position:absolute;left:150px;top:0;width:150px;height:200px;background:#c62828"></div>Hello</div></body></html>`);
  const out = path.join(tmp(), "src.pdf");
  return renderProject({ projectDir: d, outPath: out }).then(() => renderProject({ projectDir: d, outPath: out, format: "pdf" })).then(() => out);
}
// Uncompressed content streams, so color operators can be inspected.
function uncompressed(pdf) {
  const out = path.join(tmp(), "u.pdf");
  execFileSync("gs", ["-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=pdfwrite", "-dCompressPages=false", "-dCompressFonts=false", "-dPDFSETTINGS=/default", "-dColorConversionStrategy=/LeaveColorUnchanged", `-sOutputFile=${out}`, pdf]);
  return fs.readFileSync(out).toString("latin1");
}

test("errors: missing file, non-PDF, bad level, bad profile (no Ghostscript needed for these)", async () => {
  const src = await sourcePdf();
  assert.throws(() => convertToCmyk({ input: path.join(tmp(), "none.pdf") }), /not found/);
  const txt = path.join(tmp(), "a.txt");
  fs.writeFileSync(txt, "x");
  assert.throws(() => convertToCmyk({ input: txt }), /works on PDF/);
  if (!hasGs) return;
  assert.throws(() => convertToCmyk({ input: src, pdfx: "9" }), /Unknown PDF\/X level/);
  assert.throws(() => convertToCmyk({ input: src, profile: path.join(tmp(), "no.icc") }), /ICC profile not found/);
  const fake = path.join(tmp(), "f.icc");
  fs.writeFileSync(fake, Buffer.alloc(200));
  assert.throws(() => convertToCmyk({ input: src, profile: fake }), /not an ICC profile/);
  assert.throws(() => convertToCmyk({ input: src, output: src }), /must differ/);
});

test("CMYK conversion: content uses only CMYK operators, no RGB, colors stay close, text survives", async (t) => {
  if (!hasGs) return t.skip("Ghostscript not installed");
  const src = await sourcePdf();
  const before = uncompressed(src);
  assert.match(before, /\brg\b/, "source uses RGB operators (control)");
  const out = path.join(tmp(), "cmyk.pdf");
  const r = convertToCmyk({ input: src, output: out });
  assert.equal(r.bundledProfile, true);
  const after = uncompressed(out);
  assert.match(after, /[\d.]+ [\d.]+ [\d.]+ [\d.]+ k\b/, "has CMYK fill operators");
  assert.doesNotMatch(after, /\b[\d.]+ [\d.]+ [\d.]+ rg\b/, "no RGB fill operators remain");
  assert.equal(inspectPdfColor(out).deviceRgb, false);
  if (process.platform === "darwin") {
    const png = out.replace(/\.pdf$/, ".png");
    execFileSync("sips", ["-s", "format", "png", "-Z", "300", out, "--out", png], { stdio: "ignore" });
    const { data, info } = await sharp(png).flatten({ background: "#fff" }).raw().toBuffer({ resolveWithObject: true });
    const px = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    assert.ok(near(px(40, 150), [37, 64, 101], 45), `navy ${px(40, 150)}`);
    assert.ok(near(px(250, 150), [198, 40, 40], 45), `red ${px(250, 150)}`);
  }
});

test("PDF/X: -pdfx stamps the version and an output intent with the ICC profile; plain CMYK does not", async (t) => {
  if (!hasGs) return t.skip("Ghostscript not installed");
  const src = await sourcePdf();
  for (const [level, label] of [["1a", "PDF/X-1a:2001"], ["3", "PDF/X-3:2002"], ["4", "PDF/X-4"]]) {
    const out = path.join(tmp(), `x${level}.pdf`);
    const r = convertToCmyk({ input: src, output: out, pdfx: level, title: "Menu (draft)", condition: "FOGRA39" });
    assert.equal(r.pdfx, level);
    const info = inspectPdfColor(out);
    assert.equal(info.pdfxVersion, label, level);
    assert.equal(info.outputIntent, true, level);
    const raw = fs.readFileSync(out).toString("latin1");
    if (level !== "4") {
      // X-4 stores these in compressed object streams; the older levels expose them directly.
      assert.match(raw, /\/OutputCondition\s*\(FOGRA39\)/);
      assert.match(raw, /\/Title\s*\(Menu \\\(draft\\\)\)/);
      assert.match(raw, /\/DestOutputProfile/);
    }
  }
  const plain = path.join(tmp(), "p.pdf");
  convertToCmyk({ input: src, output: plain });
  assert.equal(inspectPdfColor(plain).outputIntent, false);
});

test("a custom CMYK ICC profile is used instead of the bundled one", async (t) => {
  if (!hasGs) return t.skip("Ghostscript not installed");
  const bundled = execFileSync("gs", ["-h"], { encoding: "utf-8" }).match(/(\/[^\s:]+)\/lib\s*:/)?.[1];
  const profile = bundled && path.join(bundled, "iccprofiles", "ps_cmyk.icc");
  if (!profile || !fs.existsSync(profile)) return t.skip("no alternative CMYK profile on this machine");
  const src = await sourcePdf();
  const r = convertToCmyk({ input: src, output: path.join(tmp(), "c.pdf"), profile, pdfx: "3" });
  assert.equal(r.bundledProfile, false);
  assert.equal(r.profile, profile);
  assert.equal(inspectPdfColor(r.output).outputIntent, true);
  const rgbProfile = path.join(path.dirname(profile), "srgb.icc");
  assert.throws(() => convertToCmyk({ input: src, profile: rgbProfile }), /not a CMYK profile/);
});
