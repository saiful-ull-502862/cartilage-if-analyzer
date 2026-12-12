// Minimal .xlsx writer (no third-party spreadsheet library) with native, editable Excel charts.
// Sheets are arrays of rows; a sheet may carry charts that reference its own columns.
import { zipSync, strToU8 } from "../vendor/fflate.mjs";

const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
export const colName = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = (i - m - 1) / 26; } return s; };
const sheetRef = (name) => `'${name.replace(/'/g, "''")}'`;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function sheetXml(sheet, hasDrawing) {
  const rows = sheet.rows;
  let x = XML + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
  if (sheet.colWidths && sheet.colWidths.length) x += "<cols>" + sheet.colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("") + "</cols>";
  x += "<sheetData>";
  rows.forEach((row, r) => {
    x += `<row r="${r + 1}">`;
    row.forEach((v, c) => {
      const ref = colName(c) + (r + 1);
      if (v == null || v === "" || (typeof v === "number" && !Number.isFinite(v))) return;
      if (typeof v === "number") x += `<c r="${ref}"${r === 0 ? ' s="1"' : ""}><v>${v}</v></c>`;
      else x += `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="1"' : ""}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    });
    x += "</row>";
  });
  x += "</sheetData>";
  if (hasDrawing) x += '<drawing r:id="rId1"/>';
  return x + "</worksheet>";
}

// ---------------------------------------------------------------- charts (DrawingML)
const DASH = { solid: "solid", dash: "dash", dot: "sysDot", dashdot: "dashDot", longdash: "lgDash", longdashdot: "lgDashDot" };
const hex = (c) => {
  if (!c) return "444444";
  if (c.startsWith("#")) { let h = c.slice(1); if (h.length === 3) h = h.split("").map(ch => ch + ch).join(""); return h.slice(0, 6).toUpperCase(); }
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (m) return m[1].split(",").slice(0, 3).map(v => (+v).toString(16).padStart(2, "0")).join("").toUpperCase();
  return "444444";
};
function rich(text, sz, font, bold = false) {
  return `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${bold ? 1 : 0}"><a:latin typeface="${esc(font)}"/></a:defRPr></a:pPr>` +
    `<a:r><a:rPr lang="en-US" sz="${sz}" b="${bold ? 1 : 0}"><a:latin typeface="${esc(font)}"/></a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx>`;
}
const txPr = (sz, font) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}"><a:latin typeface="${esc(font)}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

function axisXml(id, cross, pos, title, opts, font, base) {
  const sc = `<c:scaling>${opts.log ? '<c:logBase val="10"/>' : ""}<c:orientation val="minMax"/>${opts.max != null ? `<c:max val="${opts.max}"/>` : ""}${opts.min != null ? `<c:min val="${opts.min}"/>` : ""}</c:scaling>`;
  return `<c:valAx><c:axId val="${id}"/>${sc}<c:delete val="0"/><c:axPos val="${pos}"/>` +
    (opts.grid ? '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>' : "") +
    (title ? `<c:title>${rich(title, base * 100, font)}<c:overlay val="0"/></c:title>` : "") +
    `<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>` +
    `<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="334155"/></a:solidFill></a:ln></c:spPr>${txPr((base - 1) * 100, font)}` +
    `<c:crossAx val="${cross}"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`;
}

/**
 * chart = { title, xTitle, yTitle, font, fontSize, legend: "r"|"t"|"b"|"l"|"none", grid,
 *   x: {min,max}, y: {min,max,log}, series: [{ name, col (x col index), ycol, r0, r1, color, dash, width, alpha }] }
 */
function chartXml(chart, ownSheet) {
  const sheetName = chart.dataSheet || ownSheet;
  const font = chart.font || "Arial", base = chart.fontSize || 11;
  const sers = chart.series.map((s, i) => {
    const xf = `${sheetRef(sheetName)}!$${colName(s.col)}$${s.r0 + 1}:$${colName(s.col)}$${s.r1 + 1}`;
    const yf = `${sheetRef(sheetName)}!$${colName(s.ycol)}$${s.r0 + 1}:$${colName(s.ycol)}$${s.r1 + 1}`;
    const w = Math.round((s.width || 2) * 12700);
    const alpha = s.alpha != null && s.alpha < 1 ? `<a:alpha val="${Math.round(s.alpha * 100000)}"/>` : "";
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${esc(s.name)}</c:v></c:tx>` +
      `<c:spPr><a:ln w="${w}" cap="rnd"><a:solidFill><a:srgbClr val="${hex(s.color)}">${alpha}</a:srgbClr></a:solidFill><a:prstDash val="${DASH[s.dash] || "solid"}"/><a:round/></a:ln></c:spPr>` +
      `<c:marker><c:symbol val="none"/></c:marker>` +
      `<c:xVal><c:numRef><c:f>${esc(xf)}</c:f></c:numRef></c:xVal><c:yVal><c:numRef><c:f>${esc(yf)}</c:f></c:numRef></c:yVal><c:smooth val="0"/></c:ser>`;
  }).join("");
  const legend = chart.legend === "none" ? "" :
    `<c:legend><c:legendPos val="${chart.legend || "r"}"/>${chart.hideLegendFor ? chart.hideLegendFor.map(i => `<c:legendEntry><c:idx val="${i}"/><c:delete val="1"/></c:legendEntry>`).join("") : ""}<c:overlay val="0"/>${txPr((base - 1) * 100, font)}</c:legend>`;
  return XML + '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<c:roundedCorners val="0"/><c:chart>' +
    (chart.title ? `<c:title>${rich(chart.title, (base + 1) * 100, font)}<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>` : '<c:autoTitleDeleted val="1"/>') +
    `<c:plotArea><c:layout/><c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${sers}<c:axId val="5001"/><c:axId val="5002"/></c:scatterChart>` +
    axisXml(5001, 5002, "b", chart.xTitle, { ...(chart.x || {}), grid: false }, font, base) +
    axisXml(5002, 5001, "l", chart.yTitle, { ...(chart.y || {}), grid: chart.grid !== false }, font, base) +
    `</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    '<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr></c:chartSpace>';
}

function drawingXml(anchors) {
  return XML + '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    anchors.map((a, i) => `<xdr:twoCellAnchor><xdr:from><xdr:col>${a.from.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.from.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
      `<xdr:to><xdr:col>${a.to.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${a.to.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
      `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
      '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
      `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId${i + 1}"/>` +
      "</a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>").join("") + "</xdr:wsDr>";
}
const rels = (items) => XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  items.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("") + "</Relationships>";

/**
 * @param {{name:string, rows:any[][], colWidths?:number[],
 *          charts?: {anchor:{from:{col,row},to:{col,row}}, ...chart}[]}[]} sheets
 * @returns {Blob}
 */
export function makeXlsx(sheets) {
  const names = sheets.map((s, i) => (s.name.replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || `Sheet${i + 1}`));
  const files = {};
  const overrides = [];
  let chartNo = 0, drawingNo = 0;
  sheets.forEach((s, i) => {
    const charts = s.charts || [];
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s, charts.length > 0));
    overrides.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    if (!charts.length) return;
    const d = ++drawingNo;
    files[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] = strToU8(rels([["rId1", "drawing", `../drawings/drawing${d}.xml`]]));
    files[`xl/drawings/drawing${d}.xml`] = strToU8(drawingXml(charts.map(c => c.anchor)));
    overrides.push(`<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    const drel = [];
    charts.forEach((c, k) => {
      const n = ++chartNo;
      files[`xl/charts/chart${n}.xml`] = strToU8(chartXml(c, names[i]));
      overrides.push(`<Override PartName="/xl/charts/chart${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      drel.push([`rId${k + 1}`, "chart", `../charts/chart${n}.xml`]);
    });
    files[`xl/drawings/_rels/drawing${d}.xml.rels`] = strToU8(rels(drel));
  });
  files["[Content_Types].xml"] = strToU8(XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + overrides.join("") + "</Types>");
  files["_rels/.rels"] = strToU8(rels([["rId1", "officeDocument", "xl/workbook.xml"]]));
  files["xl/workbook.xml"] = strToU8(XML + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + "</sheets></workbook>");
  files["xl/_rels/workbook.xml.rels"] = strToU8(rels([...sheets.map((_, i) => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]), [`rId${sheets.length + 1}`, "styles", "styles.xml"]]));
  files["xl/styles.xml"] = strToU8(XML + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  return new Blob([zipSync(files, { level: 6 })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/**
 * Turn Plotly-style traces into two sheets: "chart" (a native, editable Excel chart) and
 * "graph data" (x/y column pairs, one pair per line). traces: [{ name, x[], y[], color, dash, width, alpha, legend:false }]
 */
export function graphSheets(traces, fig) {
  const dataName = "graph data";
  const maxLen = Math.max(0, ...traces.map(t => t.x.length));
  const head = [], rows = [];
  traces.forEach(t => { head.push(`${t.name} — ${fig.xTitle || "x"}`, `${t.name} — ${fig.yTitle || "y"}`); });
  rows.push(head);
  for (let k = 0; k < maxLen; k++) {
    const r = [];
    traces.forEach(t => {
      const x = t.x[k], y = t.y[k];
      r.push(Number.isFinite(x) ? +(+x).toPrecision(7) : null, Number.isFinite(y) ? +(+y).toPrecision(7) : null);
    });
    rows.push(r);
  }
  const series = traces.map((t, i) => ({ name: t.name, col: 2 * i, ycol: 2 * i + 1, r0: 1, r1: Math.max(1, t.x.length), color: t.color, dash: t.dash, width: t.width, alpha: t.alpha }));
  const chartSheet = {
    name: "chart", colWidths: [12],
    rows: [["Editable Excel chart of the graph. Its data are on the 'graph data' sheet (one pair of x/y columns per line)."]],
    charts: [{ ...fig, series, dataSheet: dataName, hideLegendFor: traces.map((t, i) => t.legend === false ? i : -1).filter(i => i >= 0),
      anchor: { from: { col: 0, row: 2 }, to: { col: 10, row: 30 } } }],
  };
  return [chartSheet, { name: dataName, rows, colWidths: Array(2 * traces.length).fill(16) }];
}

export function makeCsv(rows) {
  const q = (v) => v == null || (typeof v === "number" && !Number.isFinite(v)) ? "" :
    typeof v === "number" ? String(v) : /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  return new Blob([rows.map(r => r.map(q).join(",")).join("\n") + "\n"], { type: "text/csv" });
}

export function download(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
