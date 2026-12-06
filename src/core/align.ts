import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "parse5";
import { chromium, type Page } from "playwright";
import { DEFAULT_VIEWPORT, loadProjectConfig } from "./project.js";

export type HAlign = "left" | "center" | "right";
export type VAlign = "top" | "middle" | "bottom";
export type AlignTarget = "artboard" | "selection" | "first";

export interface AlignOptions {
  projectDir: string;
  /** CSS selectors; every matching element is an item. */
  selectors: string[];
  to?: AlignTarget;
  horizontal?: HAlign;
  vertical?: VAlign;
  /** Position static elements as `relative` instead of failing. */
  force?: boolean;
  dryRun?: boolean;
}

export interface DistributeOptions {
  projectDir: string;
  selectors: string[];
  axis: "x" | "y";
  /** Fixed gap in px between items (first item stays put). Default: equal gaps between the outermost items. */
  gap?: number;
  force?: boolean;
  dryRun?: boolean;
}

export interface ElementChange {
  element: string;
  dx: number;
  dy: number;
  /** The inline style properties written. */
  style: Record<string, string>;
}

export interface LayoutResult {
  file: string;
  changes: ElementChange[];
  written: boolean;
}

interface Item {
  docIndex: number;
  tag: string;
  label: string;
  rect: { x: number; y: number; width: number; height: number };
  artboardRect: { x: number; y: number; width: number; height: number } | null;
  position: string;
  left: string;
  top: string;
  right: string;
  bottom: string;
  offsetLeft: number;
  offsetTop: number;
  marginLeft: number;
  marginTop: number;
  /** Which offsets the author actually specified (computed style reports used values, so these are probed). */
  specified: { left: boolean; right: boolean; top: boolean; bottom: boolean };
}

interface Move {
  item: Item;
  dx: number;
  dy: number;
}

async function measure(page: Page, selectors: string[]): Promise<Item[]> {
  const items: Item[] = [];
  const seen = new Set<number>();
  for (const selector of selectors) {
    let found: Item[];
    try {
      found = (await page.evaluate((sel) => {
        const all = Array.from(document.querySelectorAll("*"));
        return Array.from(document.querySelectorAll(sel)).map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          const ab = el.closest(".artboard");
          const abr = ab?.getBoundingClientRect();
          const h = el as HTMLElement;
          const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
          // getComputedStyle reports *used* values for positioned elements, so find out which
          // offsets are really declared by setting each to `auto` and seeing whether the box moves.
          const specified = { left: false, right: false, top: false, bottom: false };
          if (cs.position === "absolute" || cs.position === "fixed") {
            for (const prop of ["left", "right", "top", "bottom"] as const) {
              const prevValue = h.style.getPropertyValue(prop);
              const prevPriority = h.style.getPropertyPriority(prop);
              const before = el.getBoundingClientRect();
              h.style.setProperty(prop, "auto", "important");
              const after = el.getBoundingClientRect();
              specified[prop] =
                Math.abs(after.left - before.left) > 0.01 ||
                Math.abs(after.top - before.top) > 0.01 ||
                Math.abs(after.width - before.width) > 0.01 ||
                Math.abs(after.height - before.height) > 0.01;
              if (prevValue) h.style.setProperty(prop, prevValue, prevPriority);
              else h.style.removeProperty(prop);
            }
          }
          return {
            docIndex: all.indexOf(el),
            tag: el.tagName.toLowerCase(),
            label:
              el.tagName.toLowerCase() +
              (el.id ? `#${el.id}` : typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : "") +
              (text && el.children.length === 0 ? ` "${text.slice(0, 20)}"` : ""),
            rect: { x: r.left, y: r.top, width: r.width, height: r.height },
            artboardRect: abr ? { x: abr.left, y: abr.top, width: abr.width, height: abr.height } : null,
            position: cs.position,
            left: cs.left,
            top: cs.top,
            right: cs.right,
            bottom: cs.bottom,
            offsetLeft: h.offsetLeft ?? 0,
            offsetTop: h.offsetTop ?? 0,
            marginLeft: parseFloat(cs.marginLeft) || 0,
            marginTop: parseFloat(cs.marginTop) || 0,
            specified,
          };
        });
      }, selector)) as Item[];
    } catch (err) {
      throw new Error(`Invalid selector "${selector}": ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    }
    if (found.length === 0) throw new Error(`No elements match "${selector}".`);
    for (const f of found) {
      if (!seen.has(f.docIndex)) {
        seen.add(f.docIndex);
        items.push(f);
      }
    }
  }
  return items;
}

const round2 = (n: number) => Number(n.toFixed(2));

/** Translate a pixel delta into inline style properties for one element. */
function styleFor(m: Move, force: boolean): Record<string, string> {
  const { item, dx, dy } = m;
  const out: Record<string, string> = {};
  const isAuto = (v: string) => v === "auto" || v === "";
  let position = item.position;
  if (position === "static") {
    if (!force) {
      throw new Error(
        `"${item.label}" is not positioned (position: static), so it can't be moved. ` +
          `Give it position: absolute or relative in your CSS, or pass force to make it relative.`
      );
    }
    position = "relative";
    out.position = "relative";
  }
  const px = (n: number) => `${round2(n)}px`;
  const num = (v: string) => parseFloat(v) || 0;
  if (position === "relative" || position === "sticky") {
    out.left = px((isAuto(item.left) ? 0 : num(item.left)) + dx);
    out.top = px((isAuto(item.top) ? 0 : num(item.top)) + dy);
    return out;
  }
  // absolute / fixed: move along whichever offset the author specified
  const sp = item.specified;
  if (sp.left) out.left = px(num(item.left) + dx);
  else if (sp.right) out.right = px(num(item.right) - dx);
  else out.left = px(item.offsetLeft - item.marginLeft + dx);
  if (sp.top) out.top = px(num(item.top) + dy);
  else if (sp.bottom) out.bottom = px(num(item.bottom) - dy);
  else out.top = px(item.offsetTop - item.marginTop + dy);
  return out;
}

// ---------- inline style editing ----------

/** Split a style attribute into declarations, respecting url(...) and quotes. */
export function splitDeclarations(style: string): [string, string][] {
  const decls: [string, string][] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  const flush = () => {
    const i = cur.indexOf(":");
    if (i > 0) decls.push([cur.slice(0, i).trim(), cur.slice(i + 1).trim()]);
    cur = "";
  };
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return decls;
}

export function mergeStyle(existing: string, changes: Record<string, string>): string {
  const decls = splitDeclarations(existing);
  for (const [prop, value] of Object.entries(changes)) {
    const at = decls.findIndex(([p]) => p.toLowerCase() === prop);
    if (at >= 0) decls[at] = [prop, value];
    else decls.push([prop, value]);
  }
  return decls.map(([p, v]) => `${p}:${v}`).join(";");
}

export interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

export type P5Node = {
  nodeName: string;
  childNodes?: P5Node[];
  attrs?: { name: string; value: string }[];
  sourceCodeLocation?: {
    startTag?: { startOffset: number; endOffset: number };
    attrs?: Record<string, { startOffset: number; endOffset: number }>;
    endTag?: { startOffset: number; endOffset: number };
    startLine?: number;
    startCol?: number;
  } | null;
};

export function collectElements(node: P5Node, out: P5Node[] = []): P5Node[] {
  for (const child of node.childNodes ?? []) {
    if (!child.nodeName.startsWith("#")) {
      out.push(child);
      collectElements(child, out);
    }
  }
  return out;
}

function buildEdits(html: string, moves: Move[], force: boolean): { edits: SourceEdit[]; changes: ElementChange[] } {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as P5Node;
  const elements = collectElements(doc);
  const edits: SourceEdit[] = [];
  const changes: ElementChange[] = [];

  for (const m of moves) {
    const el = elements[m.item.docIndex];
    if (!el || el.nodeName !== m.item.tag) {
      throw new Error(
        `Could not map "${m.item.label}" back to the HTML source (the page may build this element with JavaScript).`
      );
    }
    const style = styleFor(m, force);
    const loc = el.sourceCodeLocation;
    const existingStyle = el.attrs?.find((a) => a.name === "style")?.value ?? "";
    const merged = mergeStyle(existingStyle, style);
    const attrLoc = loc?.attrs?.style;
    if (attrLoc) {
      edits.push({ start: attrLoc.startOffset, end: attrLoc.endOffset, text: `style="${merged.replace(/"/g, "&quot;")}"` });
    } else if (loc?.startTag) {
      const at = loc.startTag.startOffset + 1 + el.nodeName.length;
      edits.push({ start: at, end: at, text: ` style="${merged}"` });
    } else {
      throw new Error(`No source location for "${m.item.label}".`);
    }
    changes.push({ element: m.item.label, dx: round2(m.dx), dy: round2(m.dy), style });
  }
  return { edits, changes };
}

export function applyEdits(html: string, edits: SourceEdit[]): string {
  let out = html;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

async function withPage<T>(projectDir: string, fn: (page: Page, entryPath: string, html: string) => Promise<T>): Promise<T> {
  const config = loadProjectConfig(projectDir);
  const entryPath = path.join(projectDir, config.entry);
  if (!fs.existsSync(entryPath)) throw new Error(`Entry file not found: ${entryPath}`);
  const html = fs.readFileSync(entryPath, "utf-8");
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { ...DEFAULT_VIEWPORT } });
    const page = await context.newPage();
    await page.goto(pathToFileURL(entryPath).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    return await fn(page, entryPath, html);
  } finally {
    await browser.close();
  }
}

function commit(entryPath: string, html: string, moves: Move[], force: boolean, dryRun: boolean): LayoutResult {
  const movable = moves.filter((m) => Math.abs(m.dx) > 0.005 || Math.abs(m.dy) > 0.005);
  const { edits, changes } = buildEdits(html, movable, force);
  if (!dryRun && edits.length > 0) fs.writeFileSync(entryPath, applyEdits(html, edits));
  return { file: entryPath, changes, written: !dryRun && edits.length > 0 };
}

export async function alignElements(opts: AlignOptions): Promise<LayoutResult> {
  if (!opts.horizontal && !opts.vertical) {
    throw new Error("Choose at least one of horizontal (left|center|right) or vertical (top|middle|bottom).");
  }
  if (opts.horizontal && !["left", "center", "right"].includes(opts.horizontal)) throw new Error(`Invalid horizontal alignment: ${opts.horizontal}`);
  if (opts.vertical && !["top", "middle", "bottom"].includes(opts.vertical)) throw new Error(`Invalid vertical alignment: ${opts.vertical}`);
  const to = opts.to ?? "artboard";
  if (!["artboard", "selection", "first"].includes(to)) throw new Error(`Invalid alignment target: ${to}`);

  return withPage(opts.projectDir, async (page, entryPath, html) => {
    const items = await measure(page, opts.selectors);
    if ((to === "selection" || to === "first") && items.length < 2) {
      throw new Error(`Aligning to the ${to} needs at least two elements (got ${items.length}).`);
    }
    const union = {
      left: Math.min(...items.map((i) => i.rect.x)),
      top: Math.min(...items.map((i) => i.rect.y)),
      right: Math.max(...items.map((i) => i.rect.x + i.rect.width)),
      bottom: Math.max(...items.map((i) => i.rect.y + i.rect.height)),
    };
    const moves: Move[] = items.map((item) => {
      let box: { left: number; top: number; right: number; bottom: number };
      if (to === "artboard") {
        if (!item.artboardRect) throw new Error(`"${item.label}" is not inside an .artboard.`);
        const a = item.artboardRect;
        box = { left: a.x, top: a.y, right: a.x + a.width, bottom: a.y + a.height };
      } else if (to === "first") {
        const f = items[0].rect;
        box = { left: f.x, top: f.y, right: f.x + f.width, bottom: f.y + f.height };
      } else box = union;
      const r = item.rect;
      let dx = 0;
      let dy = 0;
      if (opts.horizontal === "left") dx = box.left - r.x;
      else if (opts.horizontal === "center") dx = (box.left + box.right) / 2 - (r.x + r.width / 2);
      else if (opts.horizontal === "right") dx = box.right - (r.x + r.width);
      if (opts.vertical === "top") dy = box.top - r.y;
      else if (opts.vertical === "middle") dy = (box.top + box.bottom) / 2 - (r.y + r.height / 2);
      else if (opts.vertical === "bottom") dy = box.bottom - (r.y + r.height);
      return { item, dx, dy };
    });
    return commit(entryPath, html, moves, opts.force ?? false, opts.dryRun ?? false);
  });
}

export async function distributeElements(opts: DistributeOptions): Promise<LayoutResult> {
  if (!["x", "y"].includes(opts.axis)) throw new Error(`Invalid axis: ${opts.axis} (use x or y)`);
  return withPage(opts.projectDir, async (page, entryPath, html) => {
    const items = await measure(page, opts.selectors);
    const min = opts.gap === undefined ? 3 : 2;
    if (items.length < min) {
      throw new Error(
        opts.gap === undefined
          ? `Distributing with equal gaps needs at least 3 elements (got ${items.length}); pass a gap to space 2.`
          : `Distributing needs at least 2 elements (got ${items.length}).`
      );
    }
    const horizontal = opts.axis === "x";
    const start = (i: Item) => (horizontal ? i.rect.x : i.rect.y);
    const size = (i: Item) => (horizontal ? i.rect.width : i.rect.height);
    const sorted = [...items].sort((a, b) => start(a) - start(b));

    let gap: number;
    if (opts.gap !== undefined) {
      if (!Number.isFinite(opts.gap)) throw new Error(`Invalid gap: ${opts.gap}`);
      gap = opts.gap;
    } else {
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const total = start(last) + size(last) - start(first);
      gap = (total - sorted.reduce((n, i) => n + size(i), 0)) / (sorted.length - 1);
    }

    const moves: Move[] = [];
    let cursor = start(sorted[0]);
    for (const item of sorted) {
      const delta = cursor - start(item);
      moves.push(horizontal ? { item, dx: delta, dy: 0 } : { item, dx: 0, dy: delta });
      cursor += size(item) + gap;
    }
    return commit(entryPath, html, moves, opts.force ?? false, opts.dryRun ?? false);
  });
}
