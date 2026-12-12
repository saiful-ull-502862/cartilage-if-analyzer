# Cartilage IF — Depth-Profile Analyzer

A browser app for measuring immunofluorescence intensity against depth from the articular surface in cartilage sections. Typical uses are drug or nanocarrier penetration and depth-dependent marker expression. It started from the approach in Geiger et al., *Sci. Transl. Med.* 2018 (Fig. 4), and works with any image, scale bar and ROI.

> Everything runs on your computer. Images are never uploaded, and the app loads nothing from third-party servers (all libraries are bundled).

![screenshot](docs/screenshot.png)

**Live app:** `https://<user>.github.io/cartilage-if-analyzer/`. To run it locally:

```bash
python3 -m http.server 8080      # then open http://localhost:8080
```

The page must be served over http(s), not opened as `file://`, because the analysis runs in a Web Worker.

## What's new in v2

| Area | v1 | v2 |
|---|---|---|
| Which pixels are averaged | Only pixels brighter than a threshold. Dim deep tissue was dropped, so deep values read high and the profile stopped early. | Every pixel between the surface and the depth limit (or a counter-stain mask such as DAPI). No brightness bias. |
| Subchondral bone | Included if it was inside the ROI | **Depth range**: start and end limits, presets up to 1000 µm and beyond, "click where bone starts", or a drawn bone boundary. The excluded area is shaded red. |
| Depth | Straight down the column | Perpendicular to the surface (exact distance transform) or straight down |
| Thickness-normalized depth | Divided by the end of the averaged curve | Divided by the local thickness: to the drawn boundary, the depth limit, or the deepest tissue in that column |
| Surface detection | First pixel above threshold | Sub-pixel half-maximum edge, rejects debris, can be drawn by hand |
| Images | 8-bit, browser colour-managed; TIFF did not load in Chrome, Edge or Firefox | Raw values; 8/16/32-bit, multi-channel, tiled, BigTIFF and compressed TIFF, 16-bit PNG; pixel size read from ImageJ, OME or TIFF metadata |
| Normalization | Min–max only | Raw, background-subtracted, I/I₀ (surface), I/peak, min–max |
| Statistics | Mean only | Mean ± SD and pixel count per bin; background median ± robust SD |
| Metrics | Peak, half-max, area | Plus 1/e depth, detection-limit depth, exponential λ, erfc fit → D_eff, zone means |
| Workflow | Two separate pages | One app with Profile, 3D and Batch & compare tabs, zoom/pan, polygon ROI, exclusion areas, undo/redo, saved sessions |
| Batch | Not available | Many images, groups, mean ± SD/SEM across samples, tidy Excel/CSV output |

## What's new in v2.2

- **Graph data → Excel** for the depth-profile and comparison graphs. The download holds exactly what is plotted, with names, normalisation, smoothing and axis limits as on screen. Its first sheet is a **native Excel chart** in the same colours and line styles, ready to edit; the x/y values are on the next sheet.
- **Edit graphs directly:** click a title, axis title or legend entry to rename it, drag the legend, and drag across the graph to zoom (the axis-range boxes follow; double-click resets). Edits are kept and appear in the PNG, SVG and Excel exports. The comparison graph also gets a Figure style panel (title, labels, font, font size, line width, legend position, grid, axis ranges), and both graphs have **Reset graph edits**.
- **Batch comparison colours each sample separately.** *Colour by: Sample* gives every sample its own colour-blind-safe colour (after 12 samples the line style changes as well), and the swatch in each row is a colour picker. *Colour by: Group* draws group mean ± SD/SEM. *Auto* colours by sample when no groups are set or each group has one sample, and by group otherwise. The colours are saved with the batch.

## What's new in v2.1 (tested on real lab images)

- **Fit ROI to surface:** the rectangle becomes a polygon whose top edge follows the articular surface. You can drag its points, depth is measured from that edge, and the slide strip above becomes the background region.
- **Ruler scale bars** ("0 µm 500" with tick marks), horizontal or vertical: measured centre-to-centre between the end ticks. The black label box behind the ruler is **excluded automatically**, so it no longer counts as dark tissue.
- **Rotate / flip** so the surface is at the top. The orientation is saved in sessions.
- **More reliable surface detection:** the threshold is set relative to the slide, so dim surfaces and bright bone no longer confuse it. Columns where the surface is hidden (e.g. under a label box) are left out instead of being given a false surface.
- **Deep-rise warning:** a sharp signal jump at depth (bone or calcified cartilage) is flagged, with a one-click **Set End**. Half-max, 1/e and the decay fits stop at the onset of the jump.
- **Images that would not load now do:** TIFF decoding moved from UTIF to geotiff.js, which adds BigTIFF, planar, Zstd, LERC and very large files, and fixes 16-bit LZW predictor values. 16-bit PNGs keep their full values. You can drop a file anywhere on the page, and Zeiss/Nikon/Leica/Olympus files get instructions for exporting a TIFF.

## Workflow

1. **Open** an image: TIFF straight from the microscope is best. PNG and JPEG load as 8-bit. **Try a demo image** loads a synthetic section with leftover bone.
2. **Calibrate.** The pixel size comes from file metadata, a detected white scale bar, a two-point measurement, or by typing it in. Without calibration, depths are shown in px and the app warns you.
3. **Draw the ROI** (rectangle or polygon) over the cartilage. Include a strip of empty slide above it; that strip is used for the background. Use **Exclude area** to remove cracks, folds or debris.
4. **Check the yellow surface line.** Adjust the threshold or smoothing, or draw the line by hand.
5. **Set the depth range** to keep subchondral bone out:
   - drag the two-handle slider, or type **Start** and **End** in µm;
   - use the presets (500 / 700 / 800 / 1000), or raise **Slider max** for thicker cartilage;
   - **Click where bone starts**: the depth at that point becomes End;
   - **Draw bone boundary**: trace the tidemark or bone front. Pixels below it are excluded and the line defines 100 % thickness;
   - hover over the image to read the depth at the cursor in the status bar.
   Everything excluded is shaded red, and a bold red line marks the cut. The plot's **= depth range** button sets the x-axis to the analysed range, and **Axis range** sets any x/y limits.
6. **Read and export.** Then **Add to batch** with a group name to compare conditions.

Keyboard shortcuts: R rectangle · P polygon · X exclude · B bone boundary · E pick end · Enter finish · Esc cancel · ⌫ remove last point · Ctrl/⌘ Z undo · Ctrl/⌘ ⇧ Z redo · + / − / 0 zoom · Space + drag to pan · arrow keys nudge the ROI (Shift ×10).

## Method

For an ROI with articular surface curve σ(x):

1. **Surface.** The surface channel is blurred (σ = 1.5 px) and thresholded (Otsu by default). In each column, the first run of 5 tissue pixels marks the edge, which is refined to where intensity crosses half-way between slide and tissue. Columns that jump away from a running median are replaced, short gaps are interpolated, and the curve is Gaussian-smoothed.
2. **Depth.** Perpendicular mode uses d(p) = Euclidean distance from pixel p to the surface curve (exact Felzenszwalb–Huttenlocher distance transform), counting only pixels below the surface. Straight-down mode uses d = y − σ(x). Depths are in µm (px if uncalibrated).
3. **Included pixels.** A pixel is used when it is inside the ROI and not in an exclusion, below the surface, above the drawn bone boundary (if any), and start ≤ d ≤ end. The default mask counts all of these pixels. The optional counter-stain mask thresholds another channel, then closes it and fills holes. The legacy signal-threshold mask is kept only to reproduce v1 numbers, and is flagged as biased.
4. **Profile.** Pixels are binned by depth (default bin = 1 px). Each bin gives a mean, an SD across pixels and a pixel count n, and bins with n < *min pixels / bin* are blank. Thickness-normalized depth is ξ = d / T, where T is d + distance to the bone boundary, or the depth limit, or the deepest included tissue in that column. ξ is binned into 100 bins.
5. **Background.** By default this is the median of the slide inside the ROI above the surface, more than 3 px from it, with SD = 1.4826 × MAD. It can also come from a drawn region, a fixed value, or be turned off.
6. **Metrics** use the background-subtracted µm profile:
   - surface I₀ (mean of the first *n* µm), peak and its depth;
   - half-max and 1/e depths (first depth after the peak where the smoothed profile falls below 50 % or 37 % of the peak);
   - detection-limit depth (signal < background + 3 SD);
   - I = A·e^(−x/λ) + C fitted from the peak down;
   - I = C₀·erfc(x/L) + C, where L = 2√(D·t), giving **D_eff = L²/4t** once the incubation time is entered;
   - area under the profile;
   - zone means at configurable % of thickness (default 0–20 / 20–60 / 60–100 %).
7. **Batch.** Each image gives one profile, n = samples. Group curves are the mean ± SD (or SEM) across samples, on % thickness or on a common µm grid.

The analysis code (`assets/js/core/`) has no dependencies and is covered by tests on synthetic images with known answers: `node --test tests/*.test.mjs`. The tests check an unbiased deep zone, bone exclusion by depth limit and by drawn boundary, narrow ROIs, debris rejection, perpendicular depth on a tilted surface, recovery of the erfc and exponential lengths, the scale-bar length, and polygon rasterization.

## Exports

- **Excel**, with four sheets:
  - `profile_depth`: depth, raw mean, SD, n, background-subtracted, I/I₀, I/peak, min–max;
  - `profile_thickness`: the same columns on % of thickness;
  - `metrics`;
  - `settings`: file name, SHA-256, calibration, ROI, lines, every parameter.
- **CSV** of the current x-axis view.
- **Plot PNG/SVG** at a chosen size in mm and dpi.
- **Annotated image**: the image with the mask, ROI, surface and boundary drawn on.
- **Session (.json)**: reload it to reproduce the analysis exactly.
- **3D** tab: PNG, interactive HTML, matrix CSV/Excel.
- **Batch**: tidy long-format profiles, per-sample metrics, group summary (Excel/CSV), plus a batch file you can save and reload.

## Files

```
index.html                 app shell (single page, three tabs)
surface3d.html             redirect to index.html#3d (old link)
assets/css/app.css         styles
assets/js/main.js          UI wiring, results, exports, sessions, undo
assets/js/viewer.js        zoom/pan canvas + annotation tools
assets/js/plots.js         Plotly figures
assets/js/batch.js         batch analysis + group comparison
assets/js/decode.js        PNG/JPEG/TIFF decoding (raw values, metadata)
assets/js/xlsx.js          dependency-free .xlsx/.csv writer
assets/js/worker.js        analysis Web Worker
assets/js/demo.js          synthetic demo image
assets/js/core/            analysis core (DOM-free, unit-tested)
assets/vendor/             Plotly 4.3.1, geotiff.js 3.0.5, fflate 0.8.4 (MIT)
tests/core.test.mjs        synthetic-image tests (run in CI)
```

## Limitations

- JPEG compression changes intensities, and screenshots or exported PNGs are 8-bit. Use the original TIFF for quantification when you have it.
- Proprietary microscope formats (.czi, .nd2, .lif, .oib, …) cannot be read in a browser. Save them as TIFF from Fiji/ImageJ first.
- The articular surface must face up in the ROI. Use the rotate/flip buttons in step 1 if it doesn't.
- For Z-stacks, only the first slice of each channel is used. Export a projection or a single slice.
- The erfc fit assumes diffusion into a thick tissue from a constant surface concentration. With binding or carrier-mediated uptake, treat D_eff as an effective, comparative value.

## License and citation

MIT, see `LICENSE`. If this tool helped your work, please cite the method it builds on:

> Geiger, B. C. *et al.* Cartilage-penetrating nanocarriers improve delivery and efficacy of growth factor treatment of osteoarthritis. *Sci. Transl. Med.* **10**, eaat8800 (2018). https://doi.org/10.1126/scitranslmed.aat8800
