import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "parse5";
import { chromium } from "playwright";
import { type P5Node, type SourceEdit, applyEdits, collectElements, mergeStyle } from "./align.js";
import { DEFAULT_VIEWPORT, loadProjectConfig, parseArtboardsFromHtml } from "./project.js";

function entryOf(projectDir: string): { path: string; rel: string; html: string } {
  const config = loadProjectConfig(projectDir);
  const p = path.join(projectDir, config.entry);
  if (!fs.existsSync(p)) throw new Error(`Entry file not found: ${p}`);
  return { path: p, rel: config.entry, html: fs.readFileSync(p, "utf-8") };
}

const SAFE_VALUE = /^[^;{}<>\\]*$/;
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** CSS properties the studio / agents may write inline. */
export const EDITABLE_STYLE_PROPS = new Set([
  "color", "background-color", "background", "font-size", "font-weight", "font-family", "font-style", "letter-spacing", "line-height",
  "text-align", "text-transform", "text-decoration", "opacity", "left", "top", "right", "bottom", "width", "height", "border-radius",
  "padding", "margin", "border", "box-shadow", "transform",
]);

export interface ElementRef {
  /** Document-order index among all elements (what the studio inspector sends). */
  docIndex: number;
  /** Expected tag name: guards against a stale index after the file changed. */
  tag?: string;
}

function resolve(html: string, ref: ElementRef): { el: P5Node; doc: P5Node } {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as P5Node;
  const els = collectElements(doc);
  const el = els[ref.docIndex];
  if (!el) throw new Error(`No element at index ${ref.docIndex} (the file may have changed; reselect it).`);
  if (ref.tag && el.nodeName !== ref.tag.toLowerCase()) {
    throw new Error(`Element ${ref.docIndex} is <${el.nodeName}>, not <${ref.tag.toLowerCase()}> (the file changed or the page builds it with JavaScript).`);
  }
  return { el, doc };
}

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  tag: string;
}

export function locateElement(projectDir: string, ref: ElementRef): SourceLocation {
  const e = entryOf(projectDir);
  const { el } = resolve(e.html, ref);
  const loc = el.sourceCodeLocation;
  if (!loc || !loc.startLine) throw new Error("No source location for this element (it is probably created by JavaScript).");
  return { file: e.rel, line: loc.startLine, column: loc.startCol ?? 1, tag: el.nodeName };
}

export interface EditRequest extends ElementRef {
  /** New text content: only for elements that contain just text. */
  text?: string;
  /** Inline style declarations to set (property -> value). An empty string removes the declaration. */
  style?: Record<string, string>;
  /** Add/remove CSS classes on the element (class names only: letters, digits, - and _). */
  classes?: { add?: string[]; remove?: string[] };
}

export interface EditResult {
  file: string;
  line: number;
  changed: string[];
}

export function editElement(projectDir: string, req: EditRequest): EditResult {
  const e = entryOf(projectDir);
  const { el } = resolve(e.html, req);
  const loc = el.sourceCodeLocation;
  if (!loc?.startTag) throw new Error("No source location for this element.");
  const edits: SourceEdit[] = [];
  const changed: string[] = [];

  if (req.text !== undefined) {
    if (VOID.has(el.nodeName) || ["script", "style", "html", "head", "body"].includes(el.nodeName)) throw new Error(`Cannot set text on <${el.nodeName}>.`);
    if ((el.childNodes ?? []).some((c) => !c.nodeName.startsWith("#"))) {
      throw new Error("This element contains other elements; select the inner text element instead.");
    }
    if (!loc.endTag) throw new Error("Element has no closing tag in the source.");
    edits.push({ start: loc.startTag.endOffset, end: loc.endTag.startOffset, text: escapeText(req.text) });
    changed.push("text");
  }

  if (req.style && Object.keys(req.style).length) {
    const clean: Record<string, string> = {};
    for (const [rawProp, value] of Object.entries(req.style)) {
      const prop = rawProp.trim().toLowerCase();
      if (!EDITABLE_STYLE_PROPS.has(prop)) throw new Error(`Style property "${rawProp}" cannot be edited (allowed: ${[...EDITABLE_STYLE_PROPS].join(", ")}).`);
      if (typeof value !== "string" || !SAFE_VALUE.test(value)) throw new Error(`Invalid value for ${prop}: "${value}".`);
      if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(value)) throw new Error(`External URLs are not allowed in ${prop}.`);
      clean[prop] = value.trim();
    }
    const existing = el.attrs?.find((a) => a.name === "style")?.value ?? "";
    const toSet = Object.fromEntries(Object.entries(clean).filter(([, v]) => v !== ""));
    let merged = mergeStyle(existing, toSet);
    const removals = Object.keys(clean).filter((k) => clean[k] === "");
    if (removals.length) {
      merged = merged.split(";").filter((d) => !removals.includes(d.slice(0, d.indexOf(":")).trim().toLowerCase())).join(";");
    }
    const attrLoc = loc.attrs?.style;
    const attr = merged ? `style="${merged.replace(/"/g, "&quot;")}"` : "";
    if (attrLoc) edits.push({ start: attrLoc.startOffset, end: attrLoc.endOffset, text: attr });
    else if (attr) {
      const at = loc.startTag.startOffset + 1 + el.nodeName.length;
      edits.push({ start: at, end: at, text: ` ${attr}` });
    }
    changed.push(...Object.keys(clean).map((k) => `style:${k}`));
  }
  if (req.classes && ((req.classes.add?.length ?? 0) + (req.classes.remove?.length ?? 0)) > 0) {
    const valid = /^[A-Za-z_][\w-]*$/;
    const add = req.classes.add ?? [];
    const remove = req.classes.remove ?? [];
    for (const c of [...add, ...remove]) if (typeof c !== "string" || !valid.test(c)) throw new Error(`Invalid class name "${c}".`);
    const existing = (el.attrs?.find((a) => a.name === "class")?.value ?? "").split(/\s+/).filter(Boolean);
    const next = existing.filter((c) => !remove.includes(c));
    for (const c of add) if (!next.includes(c)) next.push(c);
    if (next.join(" ") !== existing.join(" ")) {
      const attrLoc = loc.attrs?.class;
      const attr = next.length ? `class="${next.join(" ")}"` : "";
      if (attrLoc) {
        // dropping the whole attribute: also drop the whitespace before it
        let start = attrLoc.startOffset;
        if (!attr) while (start > 0 && /\s/.test(e.html[start - 1])) start--;
        edits.push({ start, end: attrLoc.endOffset, text: attr });
      } else if (attr) {
        const at = loc.startTag.startOffset + 1 + el.nodeName.length;
        edits.push({ start: at, end: at, text: ` ${attr}` });
      }
      changed.push(...add.map((c) => `class:+${c}`), ...remove.map((c) => `class:-${c}`));
    }
  }
  if (edits.length === 0) throw new Error("Nothing to change: provide text, style and/or classes.");
  fs.writeFileSync(e.path, applyEdits(e.html, edits));
  return { file: e.rel, line: loc.startLine ?? 0, changed };
}

// ---------- CSS variables ----------

function cssSources(projectDir: string): { file: string; abs: string; kind: "css" | "html" }[] {
  const e = entryOf(projectDir);
  const out: { file: string; abs: string; kind: "css" | "html" }[] = [{ file: e.rel, abs: e.path, kind: "html" }];
  for (const m of e.html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+\.css)(?:\?[^"']*)?["'][^>]*>/gi)) {
    if (/^(?:https?:)?\/\//.test(m[1])) continue;
    const abs = path.resolve(projectDir, m[1]);
    if (fs.existsSync(abs)) out.push({ file: path.relative(projectDir, abs), abs, kind: "css" });
  }
  return out;
}

export interface CssVariableResult {
  name: string;
  value: string;
  updated: { file: string; count: number; previous: string[] }[];
}

/** Set a CSS custom property everywhere it is declared (linked CSS and inline <style>). Never invents a declaration. */
export function updateCssVariable(projectDir: string, name: string, value: string): CssVariableResult {
  const n = name.trim();
  if (!/^--[A-Za-z_][\w-]*$/.test(n)) throw new Error(`Invalid custom property name "${name}" (use --my-name).`);
  const v = value.trim();
  if (!v || !SAFE_VALUE.test(v)) throw new Error(`Invalid value "${value}".`);
  if (/url\(\s*["']?\s*(?:https?:)?\/\//i.test(v)) throw new Error("External URLs are not allowed.");
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${esc}\\s*:\\s*)([^;}]*)(;|(?=\\}))`, "g");
  const updated: CssVariableResult["updated"] = [];
  for (const src of cssSources(projectDir)) {
    const text = fs.readFileSync(src.abs, "utf-8");
    const previous: string[] = [];
    let next: string;
    if (src.kind === "css") {
      next = text.replace(re, (_a, pre: string, old: string, end: string) => { previous.push(old.trim()); return `${pre}${v}${end}`; });
    } else {
      // only inside <style> blocks of the HTML, never in attributes or text
      next = text.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) =>
        open + css.replace(re, (_a, pre: string, old: string, end: string) => { previous.push(old.trim()); return `${pre}${v}${end}`; }) + close);
    }
    if (previous.length) {
      fs.writeFileSync(src.abs, next);
      updated.push({ file: src.file, count: previous.length, previous });
    }
  }
  if (updated.length === 0) throw new Error(`${n} is not declared in the project's CSS. Declare it first (e.g. :root { ${n}: ...; }).`);
  return { name: n, value: v, updated };
}

// ---------- artboard size ----------

export interface ArtboardSizeResult {
  artboard: string;
  width: number;
  height: number;
  file: string;
  warnings: string[];
}

/** Set an artboard's size: data-width/data-height plus inline width/height so it also wins over class CSS. */
export function setArtboardSize(projectDir: string, id: string, width: number, height: number): ArtboardSizeResult {
  for (const [k, v] of [["width", width], ["height", height]] as const) {
    if (!Number.isFinite(v) || !Number.isInteger(v) || v < 1 || v > 20000) throw new Error(`Invalid ${k}: ${v} (whole pixels, 1-20000).`);
  }
  const e = entryOf(projectDir);
  const doc = parse(e.html, { sourceCodeLocationInfo: true }) as unknown as P5Node;
  const el = collectElements(doc).find((n) => {
    const cls = n.attrs?.find((a) => a.name === "class")?.value.split(/\s+/) ?? [];
    if (!cls.includes("artboard")) return false;
    return (n.attrs?.find((a) => a.name === "data-artboard")?.value ?? n.attrs?.find((a) => a.name === "id")?.value) === id;
  });
  if (!el?.sourceCodeLocation?.startTag) {
    const known = parseArtboardsFromHtml(e.html).map((a) => a.id);
    throw new Error(`Artboard "${id}" not found. Available: ${known.join(", ") || "(none)"}.`);
  }
  const loc = el.sourceCodeLocation;
  const edits: SourceEdit[] = [];
  const set = (name: string, value: string) => {
    const a = loc.attrs?.[name];
    if (a) edits.push({ start: a.startOffset, end: a.endOffset, text: `${name}="${value}"` });
    else {
      const at = loc.startTag!.startOffset + 1 + el.nodeName.length;
      edits.push({ start: at, end: at, text: ` ${name}="${value}"` });
    }
  };
  const warnings: string[] = [];
  set("data-width", String(width));
  set("data-height", String(height));
  const existing = el.attrs?.find((a) => a.name === "style")?.value ?? "";
  const merged = mergeStyle(existing, { width: `${width}px`, height: `${height}px` });
  const styleLoc = loc.attrs?.style;
  if (styleLoc) edits.push({ start: styleLoc.startOffset, end: styleLoc.endOffset, text: `style="${merged.replace(/"/g, "&quot;")}"` });
  else {
    const at = loc.startTag!.startOffset + 1 + el.nodeName.length;
    edits.push({ start: at, end: at, text: ` style="${merged}"` });
  }
  // Edits that insert at the same offset must keep a stable order: applyEdits sorts by start (desc), equal starts keep insertion order reversed.
  fs.writeFileSync(e.path, applyEdits(e.html, edits));
  if (/\bposition\s*:\s*absolute/i.test(existing)) warnings.push("The artboard is absolutely positioned; children keep their coordinates.");
  return { artboard: id, width, height, file: e.rel, warnings };
}

// ---------- computed styles (browser) ----------

const DEFAULT_PROPS = ["color", "background-color", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align", "opacity", "display", "position", "width", "height", "margin", "padding", "border-radius"];

export interface ElementStyles {
  selector: string;
  matches: number;
  tag: string;
  rect: { x: number; y: number; width: number; height: number };
  /** Rect relative to its artboard, when inside one. */
  artboardRect?: { artboard: string; x: number; y: number; width: number; height: number };
  text: string;
  styles: Record<string, string>;
}

export async function getElementStyles(projectDir: string, selector: string, props: string[] = DEFAULT_PROPS): Promise<ElementStyles> {
  const e = entryOf(projectDir);
  if (props.some((p) => !/^[a-z-]+$/.test(p))) throw new Error("Invalid property name.");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await browser.newContext({ viewport: { ...DEFAULT_VIEWPORT } })).newPage();
    await page.goto(pathToFileURL(e.path).href, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const r = await page.evaluate(
      ({ selector, props }) => {
        let list: Element[];
        try { list = Array.from(document.querySelectorAll(selector)); } catch { return { error: `Invalid selector: ${selector}` }; }
        if (list.length === 0) return { error: `No element matches ${selector}` };
        const el = list[0];
        const b = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const ab = el.closest(".artboard");
        const abr = ab?.getBoundingClientRect();
        return {
          matches: list.length, tag: el.tagName.toLowerCase(),
          rect: { x: b.x, y: b.y, width: b.width, height: b.height },
          artboardRect: ab && abr ? { artboard: ab.getAttribute("data-artboard") ?? ab.id ?? "", x: b.x - abr.x, y: b.y - abr.y, width: b.width, height: b.height } : undefined,
          text: (el.textContent ?? "").trim().slice(0, 200),
          styles: Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)])),
        };
      },
      { selector, props }
    );
    if ("error" in r) throw new Error(r.error as string);
    return { selector, ...(r as Omit<ElementStyles, "selector">) };
  } finally {
    await browser.close();
  }
}
