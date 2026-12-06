import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import {
  booleanOp, dashPath, extractPathData, offsetPath, pathToSvg, simplifyPath, strokeToPath,
} from "../dist/core/pathops.js";
import { generateShape } from "../dist/core/shapes.js";

/** Rasterized area (px²) of path data, independent of PathKit's own geometry. */
async function area(d, { rule = "nonzero", size = 600, offset = 100 } = {}) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-offset} ${-offset} ${size} ${size}"><path fill="#000" fill-rule="${rule}" d="${d}"/></svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 3; i < data.length; i += info.channels) sum += data[i] / 255;
  return sum;
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} ${a.toFixed(1)} vs ${b.toFixed(1)} (±${tol})`);

const SQ_A = "M0 0H100V100H0Z";
const SQ_B = "M50 50H150V150H50Z";
const CIRCLE = generateShape({ type: "circle", cx: 100, cy: 100, outer: 50 });
const BAR = "M60 20H140V180H60Z";

// ---------- boolean ops ----------
test("boolean ops satisfy inclusion-exclusion on rasterized areas (squares)", async () => {
  const [aA, aB] = [await area(SQ_A), await area(SQ_B)];
  const u = await booleanOp("union", SQ_A, SQ_B);
  const i = await booleanOp("intersect", SQ_A, SQ_B);
  const s = await booleanOp("subtract", SQ_A, SQ_B);
  const x = await booleanOp("exclude", SQ_A, SQ_B);
  const [aU, aI, aS, aX] = [await area(u.d), await area(i.d), await area(s.d), await area(x.d)];
  near(aA, 10000, 50, "area A");
  near(aU, 17500, 80, "union");
  near(aI, 2500, 60, "intersect");
  near(aS, 7500, 70, "subtract");
  near(aX, 15000, 80, "exclude");
  near(aU + aI, aA + aB, 120, "union + intersect = A + B");
});

test("boolean ops work on curves (circle vs bar)", async () => {
  const aC = await area(CIRCLE);
  near(aC, Math.PI * 2500, 150, "circle area");
  const u = await booleanOp("union", CIRCLE, BAR);
  const i = await booleanOp("intersect", CIRCLE, BAR);
  const aBar = await area(BAR);
  near((await area(u.d)) + (await area(i.d)), aC + aBar, 250, "union + intersect = A + B");
  assert.deepEqual(i.bounds, { x: 60, y: 50, width: 80, height: 100 });
});

// ---------- holes must render correctly under the DEFAULT (nonzero) fill rule ----------
const OUTER = "M0 0H200V200H0Z";
const HOLE = "M50 50H150V150H50Z";
const ISLAND = "M80 80H120V120H80Z";

test("subtract that leaves a hole renders as a ring under nonzero AND evenodd", async () => {
  const ring = await booleanOp("subtract", OUTER, HOLE);
  near(await area(ring.d, { rule: "nonzero" }), 30000, 150, "nonzero");
  near(await area(ring.d, { rule: "evenodd" }), 30000, 150, "evenodd");
});

test("exclude (XOR) renders correctly under nonzero", async () => {
  const x = await booleanOp("exclude", SQ_A, SQ_B);
  near(await area(x.d, { rule: "nonzero" }), 15000, 100, "xor area");
  near(await area(x.d, { rule: "evenodd" }), 15000, 100, "xor area (evenodd)");
});

test("island inside a hole is filled again (3 nesting levels)", async () => {
  const ring = await booleanOp("subtract", OUTER, HOLE);
  const withIsland = await booleanOp("union", ring.d, ISLAND);
  const expected = 30000 + 1600;
  near(await area(withIsland.d, { rule: "nonzero" }), expected, 150, "nonzero");
  near(await area(withIsland.d, { rule: "evenodd" }), expected, 150, "evenodd");
});

test("offsetPath shrinking a shape with a hole keeps the hole open (grows the hole)", async () => {
  const ring = await booleanOp("subtract", OUTER, HOLE);
  const shrunk = await offsetPath(ring.d, -10, { join: "miter" });
  // outer 200 -> 180, hole 100 -> 120
  near(await area(shrunk.d, { rule: "nonzero" }), 180 * 180 - 120 * 120, 300, "nonzero");
  const grown = await offsetPath(ring.d, 10, { join: "miter" });
  near(await area(grown.d, { rule: "nonzero" }), 220 * 220 - 80 * 80, 300, "grown");
});

test("simplify turns an even-odd donut into data that is correct under nonzero", async () => {
  const donut = await simplifyPath("M0 0H200V200H0ZM50 50H150V150H50Z", { fillRule: "evenodd" });
  near(await area(donut.d, { rule: "nonzero" }), 30000, 150);
});

test("curved holes (donut from two circles) are correct under nonzero", async () => {
  const big = generateShape({ type: "circle", cx: 100, cy: 100, outer: 80 });
  const small = generateShape({ type: "circle", cx: 100, cy: 100, outer: 40 });
  const donut = await booleanOp("subtract", big, small);
  near(await area(donut.d, { rule: "nonzero" }), Math.PI * (80 * 80 - 40 * 40), 250);
});

test("subtract is not commutative; bounds reflect the result", async () => {
  const ab = await booleanOp("subtract", SQ_A, SQ_B);
  const ba = await booleanOp("subtract", SQ_B, SQ_A);
  assert.deepEqual(ab.bounds, { x: 0, y: 0, width: 100, height: 100 });
  assert.deepEqual(ba.bounds, { x: 50, y: 50, width: 100, height: 100 });
});

test("boolean ops accept relative commands and arcs, and report bad input", async () => {
  const rel = await booleanOp("union", "m0 0h100v100h-100z", "M50 50A25 25 0 1 0 100 50A25 25 0 1 0 50 50Z");
  assert.ok(rel.bounds.width >= 100);
  await assert.rejects(booleanOp("union", "", SQ_A), /Empty path data/);
  await assert.rejects(booleanOp("union", SQ_A, "this is not a path"), /Invalid SVG path data|Boolean/);
});

test("fill rule changes how overlapping same-direction contours behave", async () => {
  const nested = "M0 0H100V100H0ZM25 25H75V75H25Z"; // same winding: nonzero fills the hole, evenodd keeps it
  const nz = await simplifyPath(nested, { fillRule: "nonzero" });
  const eo = await simplifyPath(nested, { fillRule: "evenodd" });
  near(await area(nz.d), 10000, 60, "nonzero: hole filled");
  near(await area(eo.d, { rule: "evenodd" }), 7500, 60, "evenodd: hole kept");
});

// ---------- stroke / offset / dash ----------
test("strokeToPath outlines a line with the right thickness and caps", async () => {
  const butt = await strokeToPath("M20 50H120", { width: 10, cap: "butt" });
  assert.deepEqual(butt.bounds, { x: 20, y: 45, width: 100, height: 10 });
  const square = await strokeToPath("M20 50H120", { width: 10, cap: "square" });
  assert.deepEqual(square.bounds, { x: 15, y: 45, width: 110, height: 10 });
  const round = await strokeToPath("M20 50H120", { width: 10, cap: "round" });
  assert.deepEqual(round.bounds, { x: 15, y: 45, width: 110, height: 10 });
  near(await area(butt.d), 1000, 20, "butt stroke area");
  await assert.rejects(strokeToPath(SQ_A, { width: 0 }), /Invalid stroke width/);
});

test("offsetPath grows and shrinks (circle and square)", async () => {
  const grown = await offsetPath(CIRCLE, 10);
  near(grown.bounds.width, 120, 0.6, "grown width");
  near(await area(grown.d), Math.PI * 60 * 60, 250, "grown area");
  const shrunk = await offsetPath(CIRCLE, -10);
  near(shrunk.bounds.width, 80, 0.6, "shrunk width");
  near(await area(shrunk.d), Math.PI * 40 * 40, 200, "shrunk area");

  const sq = await offsetPath(SQ_A, 10, { join: "miter" });
  assert.deepEqual(sq.bounds, { x: -10, y: -10, width: 120, height: 120 });
  const rounded = await offsetPath(SQ_A, 10, { join: "round" });
  near(await area(rounded.d), 10000 + 4 * 100 * 10 + Math.PI * 100, 200, "round-join area");
  await assert.rejects(offsetPath(SQ_A, 0), /Invalid offset distance/);
});

test("dashPath splits a line into the expected number of segments", async () => {
  const r = await dashPath("M0 0H100", 10, 10);
  assert.equal(r.segments, 5);
  const phased = await dashPath("M0 0H100", 10, 10, 5);
  assert.ok(phased.segments >= 5);
  await assert.rejects(dashPath("M0 0H100", 0, 5), /Invalid dash pattern/);
});

// ---------- helpers ----------
test("pathToSvg wraps path data with a viewBox from the bounds", () => {
  const svg = pathToSvg("M0 0H10V10Z", { x: 5, y: 6, width: 10, height: 20 }, { fill: "#f00", padding: 2 });
  assert.match(svg, /viewBox="3 4 14 24"/);
  assert.match(svg, /fill="#f00"/);
});

test("extractPathData reads raw data or <path d> from SVG", () => {
  assert.equal(extractPathData("  M0 0H1  "), "M0 0H1");
  assert.equal(extractPathData(`<svg><path fill="x" d="M0 0H1"/><path d='M2 2H3'/></svg>`), "M0 0H1 M2 2H3");
  assert.throws(() => extractPathData("<svg><rect/></svg>"), /No <path/);
});

// ---------- shapes ----------
test("star has 2n vertices at the right radii", async () => {
  const d = generateShape({ type: "star", points: 5, outer: 100, inner: 40 });
  assert.equal((d.match(/L/g) ?? []).length + 1, 10);
  const first = d.slice(1).split("L")[0].split(" ").map(Number);
  near(first[0], 0, 0.01); near(first[1], -100, 0.01); // first point straight up
  const u = await booleanOp("union", d, d);
  near(u.bounds.height, 100 + 100 * Math.cos(Math.PI / 5), 0.2, "star height");
  assert.throws(() => generateShape({ type: "star", outer: 50, inner: 60 }), /inner radius/);
  assert.throws(() => generateShape({ type: "star", points: 1 }), /Invalid points/);
});

test("polygon: regular n-gon with the requested radius and rotation", async () => {
  const hex = generateShape({ type: "polygon", sides: 6, outer: 100 });
  assert.equal((hex.match(/L/g) ?? []).length + 1, 6);
  near(await area(hex), (3 * Math.sqrt(3) / 2) * 100 * 100, 200, "hexagon area");
  const rotated = generateShape({ type: "polygon", sides: 4, outer: 100, angle: 45 });
  const b = (await simplifyPath(rotated)).bounds;
  near(b.width, 141.421, 0.01); near(b.height, 141.421, 0.01); // a 4-gon rotated 45deg is an axis-aligned square (side = r*sqrt2)
  assert.throws(() => generateShape({ type: "polygon", sides: 2 }), /Invalid sides/);
});

test("rounded-rect has the right bounds and corner area; clamps oversized radii", async () => {
  const d = generateShape({ type: "rounded-rect", cx: 100, cy: 100, width: 200, height: 100, rx: 20 });
  const b = (await simplifyPath(d)).bounds;
  assert.deepEqual(b, { x: 0, y: 50, width: 200, height: 100 });
  near(await area(d), 200 * 100 - (4 - Math.PI) * 400, 120, "rounded-rect area");
  const pill = generateShape({ type: "rounded-rect", width: 200, height: 100, rx: 999 });
  near((await simplifyPath(pill)).bounds.height, 100, 0.01);
  assert.equal(generateShape({ type: "rounded-rect", width: 10, height: 10, rx: 0 }).includes("C"), false);
});

test("chamfer-rect cuts the corners", async () => {
  const d = generateShape({ type: "chamfer-rect", cx: 100, cy: 100, width: 200, height: 100, chamfer: 20 });
  assert.equal((d.match(/L/g) ?? []).length + 1, 8);
  near(await area(d), 200 * 100 - 4 * (20 * 20) / 2, 100, "chamfer area");
});

test("circle and ellipse areas", async () => {
  near(await area(generateShape({ type: "circle", cx: 100, cy: 100, outer: 50 })), Math.PI * 2500, 150);
  near(await area(generateShape({ type: "ellipse", cx: 100, cy: 100, width: 200, height: 100 })), Math.PI * 100 * 50, 200);
});

test("arrow points in the requested direction", async () => {
  const right = (await simplifyPath(generateShape({ type: "arrow", length: 200, headLength: 60, headWidth: 80, shaftWidth: 20 }))).bounds;
  assert.deepEqual([right.x, right.width, right.height], [-100, 200, 80]);
  const down = (await simplifyPath(generateShape({ type: "arrow", length: 200, headLength: 60, headWidth: 80, shaftWidth: 20, angle: 90 }))).bounds;
  near(down.width, 80, 0.01); near(down.height, 200, 0.01);
  assert.throws(() => generateShape({ type: "arrow", length: 100, headLength: 100 }), /shorter than the arrow/);
  assert.throws(() => generateShape({ type: "arrow", headWidth: 10, shaftWidth: 20 }), /cannot exceed head width/);
});

test("unknown shape type is rejected", () => {
  assert.throws(() => generateShape({ type: "blob" }), /Unknown shape/);
});
