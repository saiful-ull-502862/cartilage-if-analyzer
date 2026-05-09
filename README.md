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

## Algorithm summary

For an RGB image with height *H* rows and width *W* columns, with red channel *R(r, c)* in 8 bits:

1. **Calibration.** Detect the longest run of near-white pixels (R > 220 ∧ G > 220 ∧ B > 220) in either a row near the bottom of the image or a column near the right edge. The pixel length of that bar represents 500 µm by default (configurable). µ = 500 / lengthPx.

2. **ROI.** A user-drawn rectangle, or the bounding box of all pixels that satisfy R + G + B > T (default T = 25) and are not part of the scale-bar overlay strip.

3. **Surface detection.** For each column *c* inside the ROI, σ(c) = the smallest row *r* with (R + G + B)(r, c) > T. Smooth σ across columns with a Gaussian kernel (default σ = 15 px ≈ 16 µm).

4. **Depth-aligned profile.**
   ```
   P(d) = Σ_c R̃(d, c) · ROĨ(d, c)  /  Σ_c ROĨ(d, c)
   R̃(d, c) = R(σ(c) + d, c)
   ```
   Depth points whose support count drops below max(50, 0.25·Nₘₐₓ) are trimmed.

5. **Normalization.** Min–max scaling per image:
   ```
   Pₙ(d) = (P(d) - Pmin) / (Pmax - Pmin)
   ```
   A second, lightly Gaussian-smoothed copy Pₙ,ₛ(d) is also kept (cosmetic; raw values unchanged).

The Plotly chart shows Pₙ(d) and/or Pₙ,ₛ(d). The Excel/CSV exports include all four series: depth (µm), raw mean (8-bit), Pₙ, Pₙ,ₛ, plus support count *N(d)*.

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
