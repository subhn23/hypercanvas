import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type OutputFormat } from "./presets.js";
import { loadProjectConfig } from "./project.js";
import { renderProject } from "./renderer.js";

export type Row = Record<string, string>;

/** RFC 4180 CSV: quoted fields, escaped quotes, embedded newlines, CRLF, BOM. */
export function parseCsv(text: string): Row[] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQuotes = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = ""; rows.push(row); row = []; i++; continue;
    }
    field += c; i++;
  }
  if (inQuotes) throw new Error("CSV has an unterminated quoted field.");
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ""));
  if (nonEmpty.length === 0) return [];
  const header = nonEmpty[0].map((h) => h.trim());
  if (header.some((h) => !h)) throw new Error("CSV header has an empty column name.");
  if (new Set(header).size !== header.length) throw new Error("CSV header has duplicate column names.");
  return nonEmpty.slice(1).map((r, n) => {
    if (r.length > header.length) throw new Error(`CSV row ${n + 2} has ${r.length} fields but the header has ${header.length}.`);
    return Object.fromEntries(header.map((h, k) => [h, r[k] ?? ""]));
  });
}

export function loadRows(file: string): Row[] {
  const p = path.resolve(file);
  if (!fs.existsSync(p)) throw new Error(`Data file not found: ${p}`);
  const text = fs.readFileSync(p, "utf-8");
  if (p.toLowerCase().endsWith(".csv")) return parseCsv(text);
  let json: unknown;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`Invalid JSON in ${p}: ${(e as Error).message}`); }
  if (!Array.isArray(json)) throw new Error("JSON data must be an array of objects (one per output).");
  return json.map((r, n) => {
    if (r === null || typeof r !== "object" || Array.isArray(r)) throw new Error(`JSON row ${n + 1} is not an object.`);
    return Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)]));
  });
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const PLACEHOLDER = /\{\{\{?\s*([A-Za-z_][\w.-]*)\s*(?:\|([^}]*))?\}?\}\}/g;

/** Names used by `{{name}}` placeholders. */
export function placeholders(html: string): string[] {
  return [...new Set([...html.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

/** `{{name}}` is HTML-escaped; `{{{name}}}` is raw; `{{name|fallback}}` is used when the field is missing or empty. */
export function fill(template: string, row: Row): string {
  return template.replace(PLACEHOLDER, (all, name: string, fallback?: string) => {
    const raw = all.startsWith("{{{");
    const v = row[name];
    const value = v !== undefined && v !== "" ? v : fallback !== undefined ? fallback.trim() : undefined;
    if (value === undefined) throw new Error(`Missing value for {{${name}}}.`);
    return raw ? value : escapeHtml(value);
  });
}

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

export interface BatchOptions {
  template: string;
  data: string;
  outDir: string;
  /** Output file name pattern without extension, using row fields and {{n}} (the zero-padded row number) (default "{{n}}"; with several artboards the artboard id is appended). */
  name?: string;
  format?: OutputFormat;
  artboardId?: string;
  scale?: number;
  quality?: number;
  transparent?: boolean;
  preset?: string;
  /** Stop at the first failing row instead of continuing. */
  failFast?: boolean;
  onProgress?: (message: string) => void;
}

export interface BatchResult {
  rows: number;
  files: { row: number; file: string }[];
  errors: { row: number; message: string }[];
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/\s+/g, "-").replace(/^\.+/, "").slice(0, 120) || "untitled";

export async function runBatch(opts: BatchOptions): Promise<BatchResult> {
  const tpl = path.resolve(opts.template);
  const config = loadProjectConfig(tpl);
  const entry = path.join(tpl, config.entry);
  if (!fs.existsSync(entry)) throw new Error(`Template entry not found: ${entry}`);
  const html = fs.readFileSync(entry, "utf-8");
  const rows = loadRows(opts.data);
  if (rows.length === 0) throw new Error("The data file has no rows.");

  const needed = placeholders(html).filter((n) => !new RegExp(`\\{\\{\\{?\\s*${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`).test(html));
  const available = new Set(rows.flatMap((r) => Object.keys(r)));
  const missing = needed.filter((n) => !available.has(n));
  if (missing.length) {
    throw new Error(`The template uses ${missing.map((m) => `{{${m}}}`).join(", ")} but the data has no such column. Columns: ${[...available].join(", ") || "(none)"}.`);
  }
  const prefix = `${config.name.replace(/[^A-Za-z0-9._-]+/g, "-")}-`;
  const namePattern = opts.name ?? "{{n}}";
  const dataDir = path.dirname(path.resolve(opts.data));
  const outDir = path.resolve(opts.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const ext = (f: OutputFormat) => (f === "jpeg" ? "jpg" : f);
  const result: BatchResult = { rows: rows.length, files: [], errors: [] };
  const used = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const n = String(i + 1).padStart(String(rows.length).length, "0");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "hc-batch-"));
    try {
      copyDir(tpl, work);
      // Fields that point at existing files next to the data file are copied in, so <img src="{{photo}}"> just works.
      for (const v of Object.values(row)) {
        if (!v || path.isAbsolute(v) || v.includes("..") || /^[a-z]+:/i.test(v)) continue;
        const f = path.join(dataDir, v);
        if (fs.existsSync(f) && fs.statSync(f).isFile()) {
          fs.mkdirSync(path.dirname(path.join(work, v)), { recursive: true });
          fs.copyFileSync(f, path.join(work, v));
        }
      }
      fs.writeFileSync(path.join(work, config.entry), fill(html, row));
      const base = safeName(fill(namePattern, { ...row, n }));
      const sub = path.join(work, "__out");
      const produced = await renderProject({
        projectDir: work,
        outPath: sub,
        all: !opts.artboardId,
        artboardId: opts.artboardId,
        format: opts.format,
        scale: opts.scale,
        quality: opts.quality,
        transparent: opts.transparent,
        preset: opts.preset,
      });
      for (const p of produced) {
        const abId = path.basename(p, path.extname(p)).slice(prefix.length);
        const multi = produced.length > 1;
        const target = path.join(outDir, `${base}${multi ? `-${abId}` : ""}.${path.extname(p).slice(1) || ext(opts.format ?? "png")}`);
        if (used.has(target)) throw new Error(`Output name collision: ${path.basename(target)} (use --name with a unique field, e.g. "{{id}}").`);
        used.add(target);
        fs.copyFileSync(p, target);
        result.files.push({ row: i + 1, file: target });
      }
      opts.onProgress?.(`row ${i + 1}/${rows.length} ✓`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.errors.push({ row: i + 1, message });
      opts.onProgress?.(`row ${i + 1}/${rows.length} ✗ ${message}`);
      if (opts.failFast) break;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  return result;
}
