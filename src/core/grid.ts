import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { DEFAULT_VIEWPORT, loadProjectConfig, parseArtboardsFromHtml } from "./project.js";

export interface GridConfig {
  /** Number of columns (default: none). */
  columns?: number;
  /** Space between columns in px (default 0). */
  gutter?: number;
  /** Left/right page margin in px (default 0). */
  margin?: number;
  /** Baseline grid spacing in px (default: none). */
  baseline?: number;
  /** Where the first baseline sits, px from the artboard top (default 0). */
  baselineOffset?: number;
}

export function validateGrid(g: GridConfig, width?: number): GridConfig {
  const num = (name: string, v: number | undefined, min: number, max: number, int = false) => {
    if (v === undefined) return;
    if (!Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) throw new Error(`Invalid grid ${name}: ${v} (${int ? "whole number " : ""}${min} to ${max}).`);
  };
  num("columns", g.columns, 1, 48, true);
  num("gutter", g.gutter, 0, 500);
  num("margin", g.margin, 0, 5000);
  num("baseline", g.baseline, 2, 500);
  num("baselineOffset", g.baselineOffset, 0, 500);
  if (g.columns === undefined && g.baseline === undefined) throw new Error("A grid needs columns and/or a baseline.");
  if (g.columns !== undefined && width !== undefined) {
    const colW = (width - 2 * (g.margin ?? 0) - (g.columns - 1) * (g.gutter ?? 0)) / g.columns;
    if (colW <= 0) throw new Error(`A ${g.columns}-column grid with margin ${g.margin ?? 0} and gutter ${g.gutter ?? 0} does not fit in ${width}px.`);
  }
  return g;
}

export interface Column {
  x: number;
  width: number;
}

export function columnEdges(width: number, g: GridConfig): Column[] {
  if (!g.columns) return [];
  validateGrid(g, width);
  const gutter = g.gutter ?? 0;
  const margin = g.margin ?? 0;
  const colW = (width - 2 * margin - (g.columns - 1) * gutter) / g.columns;
  return Array.from({ length: g.columns }, (_, i) => ({ x: margin + i * (colW + gutter), width: colW }));
}

/** CSS `background` value drawing the grid (columns tinted, baselines as hairlines). For proofs only. */
export function gridOverlayCss(width: number, g: GridConfig): string {
  const layers: string[] = [];
  const f = (n: number) => Math.round(n * 100) / 100;
  if (g.baseline) {
    const b = g.baseline;
    layers.push(`repeating-linear-gradient(to bottom, transparent 0, transparent ${f(b - 1)}px, rgba(0,160,255,.55) ${f(b - 1)}px, rgba(0,160,255,.55) ${f(b)}px) 0 ${f(g.baselineOffset ?? 0)}px / 100% 100%`);
  }
  for (const c of columnEdges(width, g)) {
    layers.push(`linear-gradient(to right, transparent ${f(c.x)}px, rgba(255,0,170,.14) ${f(c.x)}px, rgba(255,0,170,.14) ${f(c.x + c.width)}px, transparent ${f(c.x + c.width)}px)`);
  }
  return layers.join(", ");
}

export function configuredGrid(projectDir: string): GridConfig | undefined {
  const cfg = loadProjectConfig(projectDir) as { grid?: GridConfig };
  return cfg.grid ? validateGrid(cfg.grid) : undefined;
}

export interface GridIssue {
  artboard: string;
  kind: "off-baseline" | "off-column";
  selector: string;
  text: string;
  detail: string;
}

/**
 * Check that text sits on the baseline grid (its line box top, or first-line baseline, is a multiple of the spacing)
 * and that its left edge starts on a column edge. Positions are measured in a real browser.
 */
export async function checkGrid(projectDir: string, grid: GridConfig, tolerance = 1): Promise<{ checked: number; issues: GridIssue[] }> {
  validateGrid(grid);
  const config = loadProjectConfig(projectDir);
  const entry = path.join(projectDir, config.entry);
  if (!fs.existsSync(entry)) throw new Error(`Entry file not found: ${entry}`);
  const artboards = parseArtboardsFromHtml(fs.readFileSync(entry, "utf-8"));
  for (const ab of artboards) if (grid.columns) validateGrid(grid, ab.width);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { ...DEFAULT_VIEWPORT } })).newPage();
    await page.goto(pathToFileURL(entry).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const widths = artboards.map((a) => a.width);
    const ids = artboards.map((a) => a.id);
    return await page.evaluate(
      ({ grid, tol, widths, ids }) => {
        const issues: { artboard: string; kind: "off-baseline" | "off-column"; selector: string; text: string; detail: string }[] = [];
        let checked = 0;
        const label = (el: Element): string => {
          const bits: string[] = [];
          let n: Element | null = el;
          while (n && !n.classList.contains("artboard") && bits.length < 3) {
            const cls = Array.from(n.classList).slice(0, 2).join(".");
            bits.unshift(n.tagName.toLowerCase() + (n.id ? `#${n.id}` : cls ? `.${cls}` : ""));
            n = n.parentElement;
          }
          return bits.join(" > ");
        };
        document.querySelectorAll(".artboard").forEach((ab, i) => {
          const abRect = ab.getBoundingClientRect();
          const w = widths[i];
          const cols: number[] = [];
          if (grid.columns) {
            const gutter = grid.gutter ?? 0;
            const margin = grid.margin ?? 0;
            const colW = (w - 2 * margin - (grid.columns - 1) * gutter) / grid.columns;
            for (let c = 0; c < grid.columns; c++) cols.push(margin + c * (colW + gutter));
          }
          const seen = new Set<Element>();
          const walker = document.createTreeWalker(ab, NodeFilter.SHOW_TEXT);
          for (let t = walker.nextNode(); t; t = walker.nextNode()) {
            const el = t.parentElement;
            const text = (t.textContent ?? "").trim();
            if (!el || !text || seen.has(el) || ["SCRIPT", "STYLE"].includes(el.tagName)) continue;
            seen.add(el);
            checked++;
            const range = document.createRange();
            range.selectNodeContents(t);
            const r = range.getClientRects()[0];
            if (!r) continue;
            const left = r.left - abRect.left;
            if (cols.length) {
              const nearest = cols.reduce((a, b) => (Math.abs(b - left) < Math.abs(a - left) ? b : a));
              if (Math.abs(nearest - left) > tol) {
                issues.push({ artboard: ids[i], kind: "off-column", selector: label(el), text: text.slice(0, 40), detail: `left edge ${Math.round(left * 10) / 10}px, nearest column starts at ${Math.round(nearest * 10) / 10}px` });
              }
            }
            if (grid.baseline) {
              const lh = parseFloat(getComputedStyle(el).lineHeight);
              const fs = parseFloat(getComputedStyle(el).fontSize);
              // Use the line box top (rect.top corrected for half-leading) so line-height-based layouts compare fairly.
              const lineTop = Number.isFinite(lh) ? r.top - abRect.top - (lh - r.height) / 2 : r.top - abRect.top;
              void fs;
              const b = grid.baseline;
              const rem = (((lineTop - (grid.baselineOffset ?? 0)) % b) + b) % b;
              const off = Math.min(rem, b - rem);
              if (off > tol) {
                issues.push({ artboard: ids[i], kind: "off-baseline", selector: label(el), text: text.slice(0, 40), detail: `line top at ${Math.round(lineTop * 10) / 10}px is ${Math.round(off * 10) / 10}px off the ${b}px baseline grid` });
              }
            }
          }
        });
        return { checked, issues };
      },
      { grid, tol: tolerance, widths, ids }
    );
  } finally {
    await browser.close();
  }
}
