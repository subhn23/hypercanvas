import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Focus, load } from "./image.js";

export interface Face {
  /** Bounding box as fractions of the (EXIF-oriented) image, origin top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
}

// Apple's Vision framework does the detection: no model download, runs fully offline.
const SWIFT_SOURCE = `
import Foundation
import Vision
import ImageIO

guard CommandLine.arguments.count > 1 else {
  FileHandle.standardError.write("usage: faces <image>\\n".data(using: .utf8)!)
  exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
  FileHandle.standardError.write("cannot read image\\n".data(using: .utf8)!)
  exit(3)
}
let request = VNDetectFaceRectanglesRequest()
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do { try handler.perform([request]) } catch {
  FileHandle.standardError.write("vision failed: \\(error)\\n".data(using: .utf8)!)
  exit(4)
}
var out: [[String: Double]] = []
for r in request.results ?? [] {
  let b = r.boundingBox
  out.append(["x": b.origin.x, "y": 1.0 - b.origin.y - b.size.height, "width": b.size.width, "height": b.size.height, "confidence": Double(r.confidence)])
}
let data = try JSONSerialization.data(withJSONObject: out)
print(String(data: data, encoding: .utf8)!)
`;

export function faceDetectionAvailable(): boolean {
  if (process.platform !== "darwin") return false;
  try {
    execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Compile the detector once and cache the binary. */
function detectorBinary(onStatus?: (m: string) => void): string {
  if (process.platform !== "darwin") {
    throw new Error("Face detection uses Apple's Vision framework and is only available on macOS.");
  }
  const hash = crypto.createHash("sha1").update(SWIFT_SOURCE).digest("hex").slice(0, 10);
  const dir = path.join(os.homedir(), ".cache", "hypercanvas", "bin");
  const bin = path.join(dir, `faces-${hash}`);
  if (fs.existsSync(bin)) return bin;
  if (!faceDetectionAvailable()) {
    throw new Error("Face detection needs the Swift compiler (install Xcode Command Line Tools: xcode-select --install).");
  }
  onStatus?.("Compiling the face detector (one-time, ~20s)…");
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, `faces-${hash}.swift`);
  fs.writeFileSync(src, SWIFT_SOURCE);
  try {
    execFileSync("swiftc", ["-O", src, "-o", bin], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (err) {
    fs.rmSync(bin, { force: true });
    const stderr = (err as { stderr?: Buffer }).stderr?.toString().trim().split("\n").slice(-3).join("\n");
    throw new Error(`Could not compile the face detector: ${stderr ?? String(err)}`);
  }
  return bin;
}

export async function detectFaces(input: string, onStatus?: (m: string) => void): Promise<Face[]> {
  const bin = detectorBinary(onStatus);
  // Vision ignores EXIF orientation on a raw CGImage, so hand it the oriented pixels.
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hc-faces-")), "in.png");
  try {
    const longest = 1600; // detection doesn't need full resolution
    await load(input).resize(longest, longest, { fit: "inside", withoutEnlargement: true }).png().toFile(tmp);
    const out = execFileSync(bin, [tmp], { encoding: "utf-8" });
    const faces = JSON.parse(out) as Face[];
    return faces.sort((a, b) => b.width * b.height - a.width * a.height);
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

/** The focal point that keeps all detected faces in frame: the center of their union. */
export function facesFocus(faces: Face[]): Focus | undefined {
  if (faces.length === 0) return undefined;
  const left = Math.min(...faces.map((f) => f.x));
  const top = Math.min(...faces.map((f) => f.y));
  const right = Math.max(...faces.map((f) => f.x + f.width));
  const bottom = Math.max(...faces.map((f) => f.y + f.height));
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

/** Resolve a `--focus faces` request; throws a clear error when nothing is found. */
export async function focusOnFaces(input: string, onStatus?: (m: string) => void): Promise<{ focus: Focus; faces: Face[] }> {
  const faces = await detectFaces(input, onStatus);
  const focus = facesFocus(faces);
  if (!focus) throw new Error(`No faces detected in ${path.basename(input)}. Use --focus x,y instead.`);
  return { focus, faces };
}
