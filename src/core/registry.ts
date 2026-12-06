import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "parse5";
import { loadProjectConfig, stripHtmlComments } from "./project.js";

export interface Block {
  name: string;
  kind: "template" | "component";
  description: string;
  files: string[];
  dir: string;
}

export function registryDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "registry");
}

export function listBlocks(root = registryDir()): Block[] {
  const blocks: Block[] = [];
  for (const kind of ["templates", "components"]) {
    const base = path.join(root, kind);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base).sort()) {
      const dir = path.join(base, name);
      const meta = path.join(dir, "block.json");
      if (!fs.existsSync(meta)) continue;
      const j = JSON.parse(fs.readFileSync(meta, "utf-8")) as Omit<Block, "dir">;
      blocks.push({ ...j, dir });
    }
  }
  return blocks;
}

export function findBlock(name: string, root?: string): Block {
  const blocks = listBlocks(root);
  const b = blocks.find((x) => x.name === name);
  if (!b) throw new Error(`Unknown block "${name}". Available: ${blocks.map((x) => x.name).join(", ")}.`);
  return b;
}

export interface AddResult {
  block: string;
  kind: Block["kind"];
  written: string[];
  inserted?: { artboard: string; entry: string };
  snippet?: string;
}

/**
 * Templates create a new project directory (it must not already contain an index.html).
 * Components copy their CSS into <dir>/blocks/ and either return the HTML snippet or, with `insertInto`,
 * add the snippet at the end of that artboard and link the stylesheet in <head>.
 */
export function addBlock(name: string, dir: string, opts: { insertInto?: string; force?: boolean } = {}, root?: string): AddResult {
  const block = findBlock(name, root);
  const target = path.resolve(dir);
  if (block.kind === "template") {
    if (opts.insertInto) throw new Error(`"${name}" is a template; --insert only applies to components.`);
    const entry = path.join(target, "index.html");
    if (fs.existsSync(entry) && !opts.force) throw new Error(`${entry} already exists. Pick an empty directory or pass --force.`);
    fs.mkdirSync(target, { recursive: true });
    const written: string[] = [];
    for (const f of block.files) {
      const dest = path.join(target, f);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(block.dir, f), dest);
      written.push(dest);
    }
    return { block: name, kind: block.kind, written };
  }

  const htmlFile = block.files.find((f) => f.endsWith(".html"));
  const cssFile = block.files.find((f) => f.endsWith(".css"));
  if (!htmlFile) throw new Error(`Block "${name}" has no HTML file.`);
  const snippet = fs.readFileSync(path.join(block.dir, htmlFile), "utf-8").trim();
  // Validate the insertion target before touching the disk, so a failure leaves nothing behind.
  let entryPath: string | undefined;
  if (opts.insertInto) {
    const config = loadProjectConfig(target);
    entryPath = path.join(target, config.entry);
    if (!fs.existsSync(entryPath)) throw new Error(`Entry file not found: ${entryPath}`);
    if (!findArtboard(fs.readFileSync(entryPath, "utf-8"), opts.insertInto)) {
      throw new Error(`Artboard "${opts.insertInto}" not found in ${config.entry}.`);
    }
  }
  const written: string[] = [];
  const cssRel = cssFile ? `blocks/${cssFile}` : undefined;
  if (cssFile && cssRel) {
    const dest = path.join(target, cssRel);
    if (fs.existsSync(dest) && !opts.force) {
      if (fs.readFileSync(dest, "utf-8") !== fs.readFileSync(path.join(block.dir, cssFile), "utf-8")) {
        throw new Error(`${dest} already exists and differs. Pass --force to overwrite it.`);
      }
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(block.dir, cssFile), dest);
      written.push(dest);
    }
  }
  if (!opts.insertInto) return { block: name, kind: block.kind, written, snippet };

  let html = fs.readFileSync(entryPath!, "utf-8");
  const ids = findArtboard(html, opts.insertInto)!;
  // Insert the snippet right before the artboard's closing tag (later offset first so the earlier one stays valid).
  html = html.slice(0, ids.closeStart) + `  ${snippet}\n` + html.slice(ids.closeStart);
  if (cssRel && !stripHtmlComments(html).includes(`href="${cssRel}"`)) {
    const head = html.search(/<\/head>/i);
    if (head < 0) throw new Error(`${path.basename(entryPath!)} has no </head> to add the stylesheet link to.`);
    html = html.slice(0, head) + `  <link rel="stylesheet" href="${cssRel}" />\n` + html.slice(head);
  }
  fs.writeFileSync(entryPath!, html);
  return { block: name, kind: block.kind, written, inserted: { artboard: opts.insertInto, entry: entryPath! }, snippet };
}

interface Loc { startOffset: number; endOffset: number; endTag?: { startOffset: number } }
interface Node5 { nodeName: string; attrs?: { name: string; value: string }[]; childNodes?: Node5[]; sourceCodeLocation?: Loc }

function findArtboard(html: string, id: string): { closeStart: number } | undefined {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as Node5;
  let found: { closeStart: number } | undefined;
  const walk = (n: Node5) => {
    if (found) return;
    const cls = n.attrs?.find((a) => a.name === "class")?.value.split(/\s+/) ?? [];
    if (cls.includes("artboard")) {
      const aid = n.attrs?.find((a) => a.name === "data-artboard")?.value ?? n.attrs?.find((a) => a.name === "id")?.value;
      if (aid === id && n.sourceCodeLocation?.endTag) found = { closeStart: n.sourceCodeLocation.endTag.startOffset };
    }
    n.childNodes?.forEach(walk);
  };
  walk(doc);
  return found;
}
