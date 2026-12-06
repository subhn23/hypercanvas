import fs from "node:fs";
import path from "node:path";
import type { RenderPreset } from "./presets.js";

/**
 * The browser viewport every command lays the page out in. It is Playwright's default,
 * which is what `render` uses, so measurements (preflight, align) and exports (svg)
 * always see exactly the layout that gets rendered. (Layout can depend on viewport
 * width, e.g. flex-wrap bodies, so this must be shared.)
 */
export const DEFAULT_VIEWPORT = { width: 1280, height: 720 } as const;

export interface ArtboardInfo {
  id: string;
  width: number;
  height: number;
}

export interface ProjectConfig {
  name: string;
  version: string;
  entry: string;
  defaultScale?: number;
  preflight?: PreflightConfig;
  /** Custom render presets, merged over the built-ins. */
  presets?: Record<string, RenderPreset>;
}

export interface PreflightConfig {
  /** Warn when an image's effective DPI (natural px per 96 CSS px) is below this. Off by default. */
  minDpi?: number;
  /** Warn when text is closer than this many px to the artboard edge. Default 16, 0 disables. */
  safeMargin?: number;
  /** Minimum contrast ratio for normal text (default 4.5). Large text uses 3. */
  minContrast?: number;
}

export interface CheckIssue {
  level: "error" | "warning";
  message: string;
}

export function resolveProjectDir(dir?: string): string {
  return path.resolve(dir ?? process.cwd());
}

export function loadProjectConfig(projectDir: string): ProjectConfig {
  const configPath = path.join(projectDir, "hypercanvas.json");
  if (!fs.existsSync(configPath)) {
    return {
      name: path.basename(projectDir),
      version: "1.0.0",
      entry: "index.html",
      defaultScale: 1,
    };
  }
  return JSON.parse(fs.readFileSync(configPath, "utf-8")) as ProjectConfig;
}

/** Remove HTML comments so commented-out markup is never treated as real. */
export function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

export function parseArtboardsFromHtml(rawHtml: string): ArtboardInfo[] {
  const html = stripHtmlComments(rawHtml);
  const artboards: ArtboardInfo[] = [];
  const regex =
    /<[a-z0-9-]+\b[^>]*\bclass\s*=\s*(?:"[^"]*\bartboard\b[^"]*"|'[^']*\bartboard\b[^']*')[^>]*>/gi;
  let match: RegExpExecArray | null;

  let index = 1;
  while ((match = regex.exec(html)) !== null) {
    const tag = match[0];
    const idMatch =
      tag.match(/\bdata-artboard\s*=\s*["']([^"']+)["']/i) ??
      tag.match(/\bid\s*=\s*["']([^"']+)["']/i);
    const widthMatch = tag.match(/\bdata-width\s*=\s*["']([^"']+)["']/i);
    const heightMatch = tag.match(/\bdata-height\s*=\s*["']([^"']+)["']/i);

    const width = widthMatch ? Number(widthMatch[1]) : 1080;
    const height = heightMatch ? Number(heightMatch[1]) : 1080;

    artboards.push({
      id: idMatch ? idMatch[1] : `artboard-${index}`,
      width,
      height,
    });
    index++;
  }

  return artboards;
}

function isIgnoredRef(ref: string): boolean {
  const trimmed = ref.trim();
  return (
    trimmed === "" ||
    trimmed.startsWith("#") ||
    /^(?:data|blob|mailto|tel|javascript):/i.test(trimmed)
  );
}

function isExternalUrl(ref: string): boolean {
  return /^(?:https?:)?\/\//i.test(ref.trim());
}

function stripQueryAndHash(ref: string): string {
  return ref.trim().split(/[?#]/)[0];
}

function checkCssContent(
  css: string,
  baseDir: string,
  sourceLabel: string,
  issues: CheckIssue[],
  visitedCss: Set<string>
): void {
  // Check @import "..." or @import url(...)
  const importRegex =
    /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|"([^"]*)"|'([^']*)')/gi;
  let impMatch: RegExpExecArray | null;
  while ((impMatch = importRegex.exec(css)) !== null) {
    const ref = impMatch[1] ?? impMatch[2] ?? impMatch[3] ?? impMatch[4] ?? impMatch[5] ?? "";
    if (isIgnoredRef(ref)) continue;
    if (isExternalUrl(ref)) {
      issues.push({
        level: "error",
        message: `External CSS @import is not allowed (must be local) in ${sourceLabel}: ${ref}`,
      });
      continue;
    }
    const cleanRef = stripQueryAndHash(ref);
    if (!cleanRef) continue;
    const resolved = path.resolve(baseDir, cleanRef);
    if (!fs.existsSync(resolved)) {
      issues.push({
        level: "error",
        message: `Broken local CSS @import in ${sourceLabel}: ${ref}`,
      });
    } else if (!visitedCss.has(resolved) && fs.statSync(resolved).isFile()) {
      visitedCss.add(resolved);
      checkCssContent(
        fs.readFileSync(resolved, "utf-8"),
        path.dirname(resolved),
        cleanRef,
        issues,
        visitedCss
      );
    }
  }

  // Check url(...) references
  const urlRegex = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlRegex.exec(css)) !== null) {
    const ref = urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "";
    if (isIgnoredRef(ref)) continue;
    if (isExternalUrl(ref)) {
      issues.push({
        level: "error",
        message: `External CSS asset URL is not allowed (must be local) in ${sourceLabel}: ${ref}`,
      });
      continue;
    }
    const cleanRef = stripQueryAndHash(ref);
    if (!cleanRef) continue;
    const resolved = path.resolve(baseDir, cleanRef);
    if (!fs.existsSync(resolved)) {
      issues.push({
        level: "error",
        message: `Broken local CSS asset reference in ${sourceLabel}: ${ref}`,
      });
    }
  }
}

export function checkProject(projectDir: string): {
  ok: boolean;
  artboards: ArtboardInfo[];
  issues: CheckIssue[];
} {
  const config = loadProjectConfig(projectDir);
  const entryPath = path.join(projectDir, config.entry);
  const issues: CheckIssue[] = [];

  if (!fs.existsSync(entryPath)) {
    issues.push({ level: "error", message: `Missing entry file: ${config.entry}` });
    return { ok: false, artboards: [], issues };
  }

  const html = stripHtmlComments(fs.readFileSync(entryPath, "utf-8"));
  const artboards = parseArtboardsFromHtml(html);

  if (artboards.length === 0) {
    issues.push({
      level: "error",
      message: `No elements with class="artboard" found in ${config.entry}.`,
    });
  }

  const seenIds = new Set<string>();
  for (const ab of artboards) {
    if (seenIds.has(ab.id)) {
      issues.push({
        level: "error",
        message: `Duplicate artboard ID "${ab.id}" in ${config.entry}.`,
      });
    }
    seenIds.add(ab.id);

    if (!Number.isFinite(ab.width) || ab.width <= 0 || !Number.isFinite(ab.height) || ab.height <= 0) {
      issues.push({
        level: "error",
        message: `Invalid dimensions on artboard "${ab.id}": ${ab.width}x${ab.height}.`,
      });
    }
  }

  const visitedCss = new Set<string>();

  // Check HTML tag src/href references
  const tagRegex = /<([a-z0-9:-]+)\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    const tagName = tagMatch[1].toLowerCase();
    const attrs = tagMatch[2];
    const attrRegex = /\b(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let attrMatch: RegExpExecArray | null;

    while ((attrMatch = attrRegex.exec(attrs)) !== null) {
      const attrName = attrMatch[1].toLowerCase();
      const ref = attrMatch[2] ?? attrMatch[3] ?? "";
      if (isIgnoredRef(ref)) continue;

      if (isExternalUrl(ref)) {
        // Allow external hyperlinks on <a> tags, reject external assets everywhere else
        if (!(tagName === "a" && attrName === "href")) {
          issues.push({
            level: "error",
            message: `External network asset URL is not allowed (must be local): ${ref}`,
          });
        }
        continue;
      }

      const cleanRef = stripQueryAndHash(ref);
      if (!cleanRef) continue;

      const resolved = path.resolve(projectDir, cleanRef);
      if (!fs.existsSync(resolved)) {
        issues.push({ level: "error", message: `Broken local asset reference: ${ref}` });
        continue;
      }

      if (
        tagName === "link" &&
        attrName === "href" &&
        cleanRef.toLowerCase().endsWith(".css") &&
        !visitedCss.has(resolved) &&
        fs.statSync(resolved).isFile()
      ) {
        visitedCss.add(resolved);
        checkCssContent(
          fs.readFileSync(resolved, "utf-8"),
          path.dirname(resolved),
          cleanRef,
          issues,
          visitedCss
        );
      }
    }
  }

  // Check same-document SVG references: <use href="#id"> and url(#id) (fill, clip-path, mask, filter, ...)
  const ids = new Map<string, number>();
  for (const m of html.matchAll(/<[a-z0-9:-]+\b[^>]*?\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const id = m[1] ?? m[2];
    ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  for (const [id, count] of ids) {
    if (count > 1 && id) {
      issues.push({
        level: "warning",
        message: `Duplicate id "${id}" (${count} elements): SVG references like #${id} resolve to the first one only.`,
      });
    }
  }
  const reported = new Set<string>();
  const missingRef = (id: string, how: string) => {
    if (!id || ids.has(id) || reported.has(`${how}:${id}`)) return;
    reported.add(`${how}:${id}`);
    issues.push({ level: "error", message: `Broken SVG reference: ${how} points to #${id}, but no element has id="${id}".` });
  };
  for (const m of html.matchAll(/<use\b[^>]*?\s(?:xlink:)?href\s*=\s*(?:"#([^"]*)"|'#([^']*)')/gi)) {
    missingRef(m[1] ?? m[2], "<use>");
  }
  for (const m of html.matchAll(/url\(\s*["']?#([^)"'\s]+)["']?\s*\)/gi)) {
    missingRef(m[1], "url(#…)");
  }

  // Check inline <style> blocks
  const styleBlockRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = styleBlockRegex.exec(html)) !== null) {
    checkCssContent(styleMatch[1], projectDir, `${config.entry} <style>`, issues, visitedCss);
  }

  const hasErrors = issues.some((i) => i.level === "error");
  return { ok: !hasErrors, artboards, issues };
}
