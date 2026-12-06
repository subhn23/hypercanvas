# Vector Recipes

Hypercanvas artboards are plain HTML/CSS/SVG, so the SVG features you know from Inkscape and Illustrator
already work. This guide shows the common ones and how they combine with Hypercanvas's vector commands.

**Every recipe below is in a runnable project: [`examples/vector-recipes`](../examples/vector-recipes).**
It is covered by the test suite (it must pass `check` and `preflight`, render real artwork, and export
to native SVG that matches the HTML render).

```bash
hypercanvas preview examples/vector-recipes                         # live studio
hypercanvas render examples/vector-recipes -o out --all --format png
hypercanvas render examples/vector-recipes -o out --all --format svg  # clean, editable vector SVG
```

## Ground rules

1. **Make the artboard a single inline `<svg>`** if you want a clean vector export. Then `render --format svg`
   extracts it natively (editable in Inkscape/Illustrator). Anything else is exported with `<foreignObject>`
   (renders in browsers only — you get a warning).
2. **SVG ids are global to the whole page**, not per artboard. Prefix them (`sym-`, `grad-`, `clip-`, `fx-`…).
   `hypercanvas check` warns about duplicate ids and errors on `<use href="#x">` / `url(#x)` pointing nowhere.
3. Use `viewBox` and let CSS size the `<svg>` (`width: 100%; height: 100%`) so it scales cleanly at any `--scale`.

## 1. Symbols (`<symbol>` + `<use>`)

Define a shape once, stamp it many times. The color comes from `fill` on the `<use>`.

```html
<svg viewBox="0 0 480 300">
  <defs>
    <symbol id="sym-star" viewBox="0 0 100 100"><path d="M50 4L61.76 35.82…Z"/></symbol>
  </defs>
  <use href="#sym-star" x="30"  y="60" width="120" height="120" fill="#c62828"/>
  <use href="#sym-star" x="180" y="60" width="120" height="120" fill="#254065"/>
</svg>
```

Generate the path with `hypercanvas shape star --points 5 --outer 48 --inner 20 --cx 50 --cy 52`.
For a shared icon sheet across files use `<use href="sprite.svg#icon">`; `check` verifies the file exists.

## 2. Gradients

`linearGradient`, `radialGradient`, and gradients work as `stroke` too — see the `gradients` artboard.
Use `stop-opacity` for glows (white → transparent radial).

## 3. Clip-path and mask

`clipPath` is a hard edge; `mask` is soft (luminance — white shows, black hides), so a white→black
gradient gives a fade. See the `clip-mask` artboard.

## 4. Filters

`feDropShadow`, `feGaussianBlur`, `feColorMatrix` (e.g. `type="saturate" values="0"` for grayscale).
Note: filters are **rasterized in PDF output** (they stay crisp as PNG/WebP and in SVG).

## 5. Patterns

`<pattern patternUnits="userSpaceOnUse">` tiles a motif; add `patternTransform="rotate(45)"` for diagonal
stripes. See the `patterns` artboard.

## 6. Text

`<text>` and `<textPath>` render with your bundled fonts (`hypercanvas fonts add "Mukta"`), including Hindi.
For **print-safe lettering with no font dependency** (logos), convert text to outlines:

```bash
hypercanvas outline-text "प्रथमेश अस्पताल" --family Mukta --size 72 --fill "#254065" -o logo-text.svg
```

Devanagari conjuncts and matras are shaped correctly (verified against Chromium's own text rendering).

## Combining the vector commands

| Goal | Command |
| :--- | :--- |
| Basic shapes (star, polygon, rounded/chamfered rect, arrow, circle, ellipse) | `hypercanvas shape star --points 6 --outer 80 -o star.svg` |
| Cut one shape out of another | `hypercanvas path subtract @badge.svg @hole.svg -o badge-cut.svg` |
| Merge shapes | `hypercanvas path union @a.svg @b.svg` |
| Overlap only / everything except overlap | `path intersect …` / `path exclude …` |
| Grow / shrink a shape (offset) | `hypercanvas path offset @shape.svg --distance 8` (negative shrinks) |
| Outline a stroke ("stroke to path") | `hypercanvas path stroke "M10 10 C…" --width 12 --cap round` |
| Dashed line as real geometry | `hypercanvas path dash "M0 0H300" --on 12 --off 8` |
| Bitmap logo → vector | `hypercanvas trace logo.png -o logo.svg --threshold 128` |
| Shrink an SVG file | `hypercanvas svg-optimize assets/ -r` |
| Center / align elements | `hypercanvas align "#badge" --h center --v middle` |
| Even spacing | `hypercanvas distribute ".card" --axis x` |

Path-operation results render **identically under `nonzero` and `evenodd`** fill rules (holes are wound
correctly), so you can paste the data straight into a `<path d="…">`.
