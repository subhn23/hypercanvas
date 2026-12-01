import fs from "node:fs";
import path from "node:path";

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

export function parseArtboardsFromHtml(html: string): ArtboardInfo[] {
  const artboards: ArtboardInfo[] = [];
  const regex = /<[^>]*class=["'][^"']*\bartboard\b[^"']*["'][^>]*>/gi;
  let match: RegExpExecArray | null;

  let index = 1;
  while ((match = regex.exec(html)) !== null) {
    const tag = match[0];
    const idMatch = tag.match(/data-artboard=["']([^"']+)["']/i) ?? tag.match(/id=["']([^"']+)["']/i);
    const widthMatch = tag.match(/data-width=["'](\d+)["']/i);
    const heightMatch = tag.match(/data-height=["'](\d+)["']/i);

    artboards.push({
      id: idMatch ? idMatch[1] : `artboard-${index}`,
      width: widthMatch ? Number(widthMatch[1]) : 1080,
      height: heightMatch ? Number(heightMatch[1]) : 1080,
    });
    index++;
  }

  return artboards;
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

  const html = fs.readFileSync(entryPath, "utf-8");
  const artboards = parseArtboardsFromHtml(html);

  if (artboards.length === 0) {
    issues.push({
      level: "warning",
      message: 'No elements with class="artboard" found in index.html.',
    });
  }

  // Check local src/href references
  const refRegex = /(?:src|href)=["']([^"']+)["']/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = refRegex.exec(html)) !== null) {
    const ref = refMatch[1];
    if (
      ref.startsWith("http://") ||
      ref.startsWith("https://") ||
      ref.startsWith("data:") ||
      ref.startsWith("#")
    ) {
      continue;
    }
    const resolved = path.resolve(projectDir, ref);
    if (!fs.existsSync(resolved)) {
      issues.push({ level: "error", message: `Broken local asset reference: ${ref}` });
    }
  }

  const hasErrors = issues.some((i) => i.level === "error");
  return { ok: !hasErrors, artboards, issues };
}
