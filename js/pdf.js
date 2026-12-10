/* Small PDF writer for printing the list straight to a PDF file (no library needed).
   Standard fonts Helvetica / Helvetica-Bold with WinAnsi encoding: Portuguese and the other
   western European letters print correctly; other characters become "?". */
(function () {
  "use strict";
  const W = { H: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 761, 556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500], HB: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 761, 556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556] };
  const SPECIAL = {"€": 128, "‚": 130, "ƒ": 131, "„": 132, "…": 133, "†": 134, "‡": 135, "ˆ": 136, "‰": 137, "Š": 138, "‹": 139, "Œ": 140, "Ž": 142, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "˜": 152, "™": 153, "š": 154, "›": 155, "œ": 156, "ž": 158, "Ÿ": 159};   // characters of WinAnsi codes 128-159
  const code = ch => { const c = ch.charCodeAt(0); return c < 128 || (c >= 160 && c < 256) ? c : (SPECIAL[ch] || 63); };
  const enc = s => Array.from(String(s == null ? "" : s).replace(/[\t\r\n]+/g, " ")).map(code);
  const width = (s, bold, size) => enc(s).reduce((t, c) => t + (W[bold ? "HB" : "H"][c] || 500), 0) * size / 1000;
  const pdfStr = s => "(" + enc(s).map(c => c === 40 || c === 41 || c === 92 ? "\\" + String.fromCharCode(c) : String.fromCharCode(c)).join("") + ")";

  // break a text into lines no wider than w
  function wrap(s, w, bold, size) {
    s = String(s == null ? "" : s);
    if (width(s, bold, size) <= w) return [s];
    const lines = [];
    let line = "";
    for (const word of s.split(/\s+/)) {
      const t = line ? line + " " + word : word;
      if (width(t, bold, size) <= w) { line = t; continue; }
      if (line) lines.push(line);
      line = word;
      while (width(line, bold, size) > w && line.length > 1) {      // a word longer than the column
        let k = line.length - 1;
        while (k > 1 && width(line.slice(0, k), bold, size) > w) k--;
        lines.push(line.slice(0, k));
        line = line.slice(k);
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  /* table({title, meta: [lines], cols: [{label, num, bold}], rows: [[text…]], landscape, size, footer(page, pages)}) -> Blob */
  function table(o) {
    const size = o.size || 9.5;
    const [PW, PH] = o.landscape ? [841.89, 595.28] : [595.28, 841.89];
    const M = { l: 31, r: 31, t: 34, b: 38 };
    const avail = PW - M.l - M.r;
    const pad = 3.2, lh = size * 1.25, hs = size * 0.82;
    // column widths: natural width, then shrink the wide columns (their text wraps)
    const nat = o.cols.map((c, i) => Math.max(width(c.label.toUpperCase(), true, hs),
      ...o.rows.map(r => width(r[i], !!c.bold, size))) + 2 * pad);
    let cw = nat.slice();
    const total = nat.reduce((a, b) => a + b, 0);
    if (total <= avail) cw = nat.map(w => w + (avail - total) * w / total);
    else {
      const small = nat.map((w, i) => o.cols[i].num || w <= 64);
      const fixed = nat.reduce((t, w, i) => t + (small[i] ? w : 0), 0);
      const flex = nat.reduce((t, w, i) => t + (small[i] ? 0 : w), 0);
      const room = Math.max(avail - fixed, avail * 0.3);
      cw = nat.map((w, i) => small[i] ? w : Math.max(40, w * room / flex));
      const sum = cw.reduce((a, b) => a + b, 0);
      if (sum > avail) cw = cw.map(w => w * avail / sum);
    }
    const xs = [];
    cw.reduce((x, w, i) => (xs[i] = x, x + w), M.l);

    // lay the rows out on pages
    const pages = [];
    let page = null, y = 0;
    const headH = lh + 2 * pad;
    const newPage = first => {
      page = [];
      pages.push(page);
      y = PH - M.t;
      if (first) {
        const ts = size * 1.45, ms = size * 0.85;
        const meta = o.meta || [];
        const mw = Math.max(0, ...meta.map(m => width(m, false, ms)));
        const tl = wrap(o.title || "", avail - mw - 14, true, ts);
        tl.forEach((s, k) => page.push({ t: "text", x: M.l, y: y - ts - k * ts * 1.2, s, b: true, size: ts }));
        meta.forEach((m, k) => page.push({ t: "text", x: PW - M.r - width(m, false, ms), y: y - ms - k * ms * 1.25, s: m, b: false, size: ms, gray: 0.27 }));
        y -= Math.max(ts * 1.2 * tl.length, meta.length * ms * 1.25) + 4;
        page.push({ t: "line", x1: M.l, x2: PW - M.r, y, w: 1.4 });
        y -= 6;
      }
      // column headings (on every page)
      o.cols.forEach((c, i) => {
        const s = c.label.toUpperCase();
        const lw = cw[i] - 2 * pad;
        const txt = wrap(s, lw, true, hs)[0];
        const x = c.num ? xs[i] + cw[i] - pad - width(txt, true, hs) : xs[i] + pad;
        page.push({ t: "text", x, y: y - pad - hs, s: txt, b: true, size: hs, gray: 0.2 });
      });
      y -= headH;
      page.push({ t: "line", x1: M.l, x2: PW - M.r, y: y + 1, w: 0.8 });
    };
    newPage(true);
    o.rows.forEach((r, ri) => {
      const cells = o.cols.map((c, i) => wrap(r[i], cw[i] - 2 * pad, !!c.bold, size));
      const h = Math.max(...cells.map(l => l.length)) * lh + 2 * pad - 1;
      if (y - h < M.b + 14) newPage(false);
      if (ri % 2) page.push({ t: "rect", x: M.l, y: y - h, w: avail, h, gray: 0.95 });
      cells.forEach((lines, i) => lines.forEach((s, k) => {
        const x = o.cols[i].num ? xs[i] + cw[i] - pad - width(s, false, size) : xs[i] + pad;
        page.push({ t: "text", x, y: y - pad - size * 0.95 - k * lh, s, b: !!o.cols[i].bold, size });
      }));
      y -= h;
      page.push({ t: "line", x1: M.l, x2: PW - M.r, y, w: 0.3, gray: 0.78 });
    });

    // write the file
    const objs = [];
    const add = s => (objs.push(s), objs.length);
    const fontH = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const fontB = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const pagesId = add(null);
    const kids = [];
    const n = (v) => (Math.round(v * 100) / 100).toString();
    pages.forEach((items, pi) => {
      const ops = [];
      for (const it of items) {
        if (it.t === "rect") ops.push(`${n(it.gray)} g ${n(it.x)} ${n(it.y)} ${n(it.w)} ${n(it.h)} re f 0 g`);
        else if (it.t === "line") ops.push(`${n(it.gray || 0)} G ${n(it.w)} w ${n(it.x1)} ${n(it.y)} m ${n(it.x2)} ${n(it.y)} l S 0 G`);
        else ops.push(`${n(it.gray || 0)} g BT /${it.b ? "F2" : "F1"} ${n(it.size)} Tf ${n(it.x)} ${n(it.y)} Td ${pdfStr(it.s)} Tj ET 0 g`);
      }
      const foot = o.footer ? o.footer(pi + 1, pages.length) : "";
      if (foot) {
        const fs = size * 0.8;
        ops.push(`0.35 g BT /F1 ${n(fs)} Tf ${n(PW - M.r - width(foot, false, fs))} ${n(M.b - 18)} Td ${pdfStr(foot)} Tj ET 0 g`);
        if (o.footerLeft) ops.push(`0.35 g BT /F1 ${n(fs)} Tf ${n(M.l)} ${n(M.b - 18)} Td ${pdfStr(o.footerLeft)} Tj ET 0 g`);
      }
      const stream = ops.join("\n");
      const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(PW)} ${n(PH)}] /Resources << /Font << /F1 ${fontH} 0 R /F2 ${fontB} 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + " 0 R").join(" ")}] /Count ${kids.length} >>`;
    const info = add(`<< /Title ${pdfStr(o.title || "")} /Producer (Library) >>`);
    const cat = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
    const offs = [];
    objs.forEach((s, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${s}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("");
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
    return new Blob([bytes], { type: "application/pdf" });
  }

  window.PDF = { table, width };
})();
