# Cartilage IF — Depth-Profile Analyzer

A modern, fully client-side web app for extracting **red-channel intensity-vs-depth profiles** from immunofluorescence images of articular cartilage. Designed to reproduce the methodology in Geiger et al., *Sci. Transl. Med.* 2018 (Fig. 4), but generalized: any image, any scale bar, any ROI.

> No server. No upload. No tracking. Your images stay on your machine.

![screenshot](docs/screenshot.png)

## Features

- **Drag-and-drop image upload** (PNG, JPG, TIFF)
- **Automatic scale-bar detection** for the standard 500 µm overlay, plus a **two-point manual calibration** for any image
- **Interactive ROI** — draw, drag, resize from any of the eight handles, or auto-detect the cartilage region
- **Per-column articular surface detection** (depth = 0 follows the curve of the surface, not a flat line)
- **Live profile recomputation** as the ROI moves
- **Editable plot** — title, axis labels, font size, smoothing, line color, log/linear y-axis, grid, area fill
- **Quantitative metrics** — surface intensity, peak intensity & depth, half-max depth, area under profile (AUP)
- **Exports** — Excel (.xlsx with profile + metadata sheets), CSV, plot PNG, plot SVG, ROI-annotated image, JSON metadata
- **Zero dependencies on a backend** — everything runs in the browser via vanilla JS, Plotly.js, SheetJS, and Tailwind CDN

## Quick start (local)

```bash
# any static-file server works
python3 -m http.server 8080
# or
npx serve .
```

Open `http://localhost:8080` and load an image.

## Deploying to GitHub Pages (one click)

1. Create a new GitHub repository, then push this folder:

   ```bash
   cd cartilage-if-analyzer
   git init -b main
   git add .
   git commit -m "Initial commit: cartilage IF depth-profile analyzer"
   git remote add origin https://github.com/<your-username>/cartilage-if-analyzer.git
   git push -u origin main
   ```

2. In **Settings → Pages**, set **Source = GitHub Actions**.
3. The included workflow (`.github/workflows/pages.yml`) will publish `index.html` automatically on every push to `main`.
4. The site appears at `https://<your-username>.github.io/cartilage-if-analyzer/`.

That's it — no build step, no Node, no Docker.

## How the intensity is calculated — the full background process

This section walks through every step of the pipeline that turns an immunofluorescence image into a normalized depth profile. Read it once and the analyzer becomes transparent — there is no black box.

### Step 1 — image decoding

When you drop a PNG / JPG / TIFF onto the page, the browser decodes it into an HTML5 canvas. From that canvas we read an `ImageData` object: a flat byte array `data[ ]` of length 4·W·H where every pixel `(r, c)` occupies four entries — its red value at index `i = (r·W + c)·4`, its green at `i+1`, its blue at `i+2`, and its alpha at `i+3`. Each value is an 8-bit integer in `[0, 255]`. The analyzer reads only the red channel `R(r, c) = data[i]`; the green and blue channels are ignored.

### Step 2 — scale-bar calibration (µm per pixel)

Most confocal microscopes burn a 500 µm white scale bar into the bottom-right of the image. We find it automatically.

We first build a near-white binary mask:

> M(r, c) = 1   if   R(r, c) > 220   ∧   G(r, c) > 220   ∧   B(r, c) > 220   (else 0)

Then we look for the **longest contiguous run of M = 1** along a single row in the bottom 15 % of the image, and along a single column in the right-most 15 %. Whichever produces the longest run is taken as the scale-bar spine; let its endpoints be at indices `p₀` and `p₁`. Because that bar represents 500 µm by default,

> µ = 500 / (p₁ − p₀)        [µm per pixel]

If your image has no scale bar — or has one of a different length — click **"Pick two points…"** and click the two endpoints of any feature whose physical length you know. Type that length into the *Bar length (µm)* field; the same equation gives µ.

### Step 3 — region of interest (ROI)

The ROI is a rectangle in pixel coordinates: `ROI = {x, y, w, h}`. You can draw it by dragging on the image, drag any of the eight handles to resize, or drag inside to move. Clicking **"Auto-detect cartilage"** builds a tissue mask

> T(r, c) = 1   if   R + G + B > Tbg   ∧   ¬M(r, c)

and returns the bounding box of all pixels with `T = 1` (excluding a 60-pixel safety strip around the scale bar). `Tbg` is the *Background threshold* slider; default 25.

### Step 4 — articular-surface detection

Cartilage has a wavy articular surface, so a flat horizontal line at the top of the ROI is not a good "depth = 0". For every column `c` inside the ROI we therefore find the topmost tissue row:

> σ(c) = min { r : T(r, c) = 1, r ∈ ROI }      (or undefined if the column has no tissue)

The raw σ trace is jagged because of single-pixel noise, so we smooth it across columns with a 1-D Gaussian kernel of standard deviation σ_smooth (default 15 px ≈ 16 µm — adjustable from the *Smoothness* slider). The result is the yellow curve drawn on top of the ROI.

### Step 5 — depth alignment

After the surface curve is known, every column is re-anchored so that its depth axis `d` is measured *downward from the surface*. For column `c`,

> R̃(d, c) = R(σ(c) + d, c)
>
> ROĨ(d, c) = T(σ(c) + d, c)

This is the key step. It removes the geometry of the surface entirely: every column now starts at d = 0 at its own surface and runs into the tissue.

### Step 6 — averaging across columns at each depth

The depth-averaged red profile is the masked column-wise mean:

> **P(d) = Σ_c R̃(d, c) · ROĨ(d, c)   /   Σ_c ROĨ(d, c)**

Read in plain language: at every depth *d*, take all the columns inside the ROI that still have tissue at that depth, and average their red values. Columns where tissue ended above depth *d* contribute nothing — they are excluded by the mask.

The denominator `N(d) = Σ_c ROĨ(d, c)` — the **number of columns that contribute at depth d** — is also stored. Depth points whose `N(d)` falls below max(50, 0.25·Nₘₐₓ) are trimmed from the output, because thin tails averaged over only a handful of columns are noisy and not representative.

`P(d)` is in 8-bit units — between 0 and 255 — because that is what the camera recorded. It is the column labelled **`red_raw_mean`** in the CSV / Excel export, and the curve shown in the heatmap colorbar.

### Step 7 — 0–1 normalization (the curve in the chart)

The chart's red curve is a min–max-scaled version of `P(d)`:

> **Pₙ(d) = (P(d) − Pmin) / (Pmax − Pmin)**

where `Pmin` and `Pmax` are the minimum and maximum of `P(d)` *for the current image and ROI*. A normalized value of 0 corresponds to the depth that is darkest in this image; 1 corresponds to the depth that is brightest. The Excel / CSV column is **`red_norm_0_1`**.

A second, lightly smoothed copy `Pₙ,ₛ(d) = Gaussian(Pₙ, σ = 3 px)` is also kept (column **`red_norm_smoothed`**) — purely cosmetic, to suppress shot noise in the displayed curve. Toggle the *Smoothing σ* slider to change it. The raw and 0–1 series are never overwritten.

### Step 8 — depth-axis options (absolute µm or thickness-normalized)

The x-axis of the plot can be displayed in three modes:

- **Absolute depth (µm)** — `d` itself, in micrometers (this is the default).
- **Normalized depth (0–1)** — `d / d_max`, useful for comparing profiles across samples whose cartilage has different thicknesses.
- **Normalized depth (0–100 %)** — same thing, expressed as a percentage.

All three columns are written to the Excel and CSV exports (`depth_um`, `depth_normalized_0_1`, `depth_percent`), so you can switch between representations later in any analysis tool.

### What the colorbar shows vs. the line plot

These two scales coexist but mean different things — they are deliberately not the same:

- The **inferno colorbar** in the heatmap panel of the per-image figure shows the raw 8-bit red value of every individual pixel (0–255). Hotter colours = brighter pixels.
- The **red curve** in the line plot shows `Pₙ(d)`, the *depth-averaged* red signal scaled to 0–1.

Concretely, if `Pmin ≈ 30` and `Pmax ≈ 235`, then a normalized value of 1.0 corresponds to a depth-averaged raw value of 235 / 255 ≈ 92 % of the camera's full scale. The `Raw min` and `Raw max` columns in the metadata export anchor the two scales to each other.

### Reproducibility & exports

- **Excel** — two sheets: a wide profile sheet (`depth_um`, `depth_normalized_0_1`, `depth_percent`, `red_raw_mean`, `red_norm_0_1`, `red_norm_smoothed`, `n_columns`) and a metadata sheet (filename, image size, calibration, ROI bounds, smoothing values, summary metrics).
- **CSV** — same columns as the profile sheet.
- **PNG / SVG** — vector or raster of the current Plotly chart at 2× scale.
- **ROI image** — the original image with the ROI rectangle, surface line, and scale-bar overlay rendered on top.
- **Metadata JSON** — every parameter used to compute the profile, including the image dimensions, µm/pixel, scale-bar location, ROI box in both pixels and µm, smoothing settings, and the summary metrics (peak intensity, peak depth, half-max depth, AUP).

The exports give you everything needed to reproduce the analysis from scratch in another tool (Python, R, ImageJ) or to verify that the analyzer is doing what it claims.

## Algorithm summary (one-line per step)

| # | Step | Equation |
|---|------|----------|
| 1 | Image decode | `R(r, c) = data[(r·W + c)·4]` |
| 2 | Calibration | `µ = 500 / (p₁ − p₀)` |
| 3 | Tissue mask | `T = (R+G+B > Tbg) ∧ ¬M` |
| 4 | Surface | `σ(c) = min{ r : T(r, c) = 1 }`, smoothed |
| 5 | Depth align | `R̃(d, c) = R(σ(c) + d, c)` |
| 6 | Profile | `P(d) = Σ_c R̃(d, c)·ROĨ(d, c) / Σ_c ROĨ(d, c)` |
| 7 | Normalize | `Pₙ(d) = (P(d) − Pmin) / (Pmax − Pmin)` |
| 8 | X-axis options | `d_norm = d / d_max` (or `100 · d_norm`) |

## File layout

```
cartilage-if-analyzer/
├── index.html               – UI shell
├── assets/
│   ├── app.js               – application logic
│   └── style.css            – custom styles on top of Tailwind
├── .github/workflows/
│   └── pages.yml            – auto-deploy to GitHub Pages
├── README.md
├── LICENSE
└── .gitignore
```

## Browser support

Tested on current Chrome, Edge, Firefox, and Safari. Requires HTML5 Canvas + ES2015. No polyfills needed.

## Limitations

- Designed for IF images where signal is in the red channel. To analyze a different channel, change the `data[i]` index in `recomputeProfile()` (0 = R, 1 = G, 2 = B).
- Assumes the articular surface is at the top of the ROI. For inverted geometries, flip the y-axis before drawing the ROI.
- Single-image analysis. For batch processing, see the included Python implementation in [`/scripts/analyze.py`](scripts/analyze.py) (linked in the source repository).

## License

MIT — see `LICENSE`.

## Citation

If this tool helped your work, please cite:

> Geiger, B. C. *et al.* Cartilage-penetrating nanocarriers improve delivery and efficacy of growth factor treatment of osteoarthritis. *Sci. Transl. Med.* **10**, eaat8800 (2018). https://doi.org/10.1126/scitranslmed.aat8800
