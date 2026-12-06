import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { loadProjectConfig, parseArtboardsFromHtml } from "./project.js";
import { renderProject } from "./renderer.js";

export type NumberPosition = "bottom-center" | "bottom-left" | "bottom-right" | "top-center" | "top-left" | "top-right";

export interface DocumentOptions {
  projectDir: string;
  outPath: string;
  /** Artboard ids in page order (default: every artboard in source order). */
  pages?: string[];
  /** Page number template, e.g. "Page {n} of {total}" (default none). */
  numbers?: string;
  numberPosition?: NumberPosition;
  /** Number of leading pages that get no number and don't count toward it (cover, contents). Default 0. */
  skipNumbers?: number;
  /** HTML (file path) laid over every page: a master page with running header/footer. Supports {{page}}, {{total}} and {{id}}. */
  master?: string;
  title?: string;
  author?: string;
  onWarning?: (message: string) => void;
}

const POS: Record<NumberPosition, string> = {
  "bottom-center": "bottom:18px;left:0;right:0;text-align:center",
  "bottom-left": "bottom:18px;left:32px;text-align:left",
  "bottom-right": "bottom:18px;right:32px;text-align:right",
  "top-center": "top:18px;left:0;right:0;text-align:center",
  "top-left": "top:18px;left:32px;text-align:left",
  "top-right": "top:18px;right:32px;text-align:right",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatNumber(template: string, n: number, total: number): string {
  if (!/\{n\}/.test(template)) throw new Error('The page number template must contain {n}, e.g. "Page {n} of {total}".');
  return template.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
}

export async function buildDocument(opts: DocumentOptions): Promise<{ output: string; pages: number; ids: string[] }> {
  const config = loadProjectConfig(opts.projectDir);
  const entry = path.join(opts.projectDir, config.entry);
  if (!fs.existsSync(entry)) throw new Error(`Entry file not found: ${entry}`);
  const all = parseArtboardsFromHtml(fs.readFileSync(entry, "utf-8"));
  const ids = opts.pages ?? all.map((a) => a.id);
  if (ids.length === 0) throw new Error("The project has no artboards to turn into pages.");
  for (const id of ids) if (!all.some((a) => a.id === id)) throw new Error(`Page "${id}" is not an artboard. Available: ${all.map((a) => a.id).join(", ")}.`);
  if (new Set(ids).size !== ids.length) throw new Error("A page is listed more than once.");
  const skip = opts.skipNumbers ?? 0;
  if (!Number.isInteger(skip) || skip < 0 || skip >= ids.length) {
    if (opts.numbers) throw new Error(`Invalid --skip-numbers ${skip} for ${ids.length} page(s).`);
  }
  const position = opts.numberPosition ?? "bottom-center";
  if (!POS[position]) throw new Error(`Unknown number position "${position}". Available: ${Object.keys(POS).join(", ")}.`);
  const masterHtml = opts.master ? fs.readFileSync(path.resolve(opts.master), "utf-8") : undefined;
  if (opts.master && !fs.existsSync(path.resolve(opts.master))) throw new Error(`Master file not found: ${opts.master}`);
  const counted = ids.length - skip;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "hc-doc-"));
  try {
    const merged = await PDFDocument.create();
    for (const id of ids) {
      const pageIndex = ids.indexOf(id) + 1;
      const file = path.join(work, `${pageIndex}.pdf`);
      await renderProject({
        projectDir: opts.projectDir,
        outPath: file,
        artboardId: id,
        format: "pdf",
        onWarning: opts.onWarning,
        overlay: () => {
          let html = "";
          if (masterHtml) html += masterHtml.replace(/\{\{page\}\}/g, String(pageIndex)).replace(/\{\{total\}\}/g, String(ids.length)).replace(/\{\{id\}\}/g, esc(id));
          if (opts.numbers && pageIndex > skip) {
            html += `<div style="position:absolute;${POS[position]};font:14px/1 Helvetica,Arial,sans-serif;color:#555">${esc(formatNumber(opts.numbers, pageIndex - skip, counted))}</div>`;
          }
          return html;
        },
      });
      const src = await PDFDocument.load(fs.readFileSync(file));
      const [page] = await merged.copyPages(src, [0]);
      merged.addPage(page);
    }
    if (opts.title) merged.setTitle(opts.title);
    if (opts.author) merged.setAuthor(opts.author);
    merged.setCreator("Hypercanvas");
    const out = path.resolve(opts.outPath);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await merged.save());
    return { output: out, pages: ids.length, ids };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
