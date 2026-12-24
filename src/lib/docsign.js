// Ecliptr Document Suite:
//   1. Full-Scale PDF Editor (edit existing PDF text in-place, AcroForm fill, free text,
//      highlights, whiteout/redaction, shapes, freehand pen, stamps, images, drawn/typed/uploaded
//      signatures & initials, page rotate/reorder/delete/blank/merge, zoom, undo/redo)
//   2. Full-Scale Rich Text / Word Editor (headings, fonts, sizes, colors, alignment, lists,
//      checklists, tables, links, images, signatures, find & replace, business templates,
//      Word/.html export, and multi-page vector PDF export)
//   3. Self-Hosted DocuSign Envelope Designer (multi-signer field placement for Signature,
//      Initials, Full Name, Date Signed, Text, and Checkbox + instant copyable signing links)
/* global window, document, navigator, Image, Blob, URL, FileReader, TextEncoder, DOMParser, getComputedStyle, setTimeout */
//
// BYTE-IDENTICAL in two places:
//   - clienthub/src/lib/docsign.js (desktop, bundled by Vite)
//   - clienthub-api/www/docsign.js (phone & web PWA, loaded as an ES module)
// Change both together. Plain DOM, no framework, no external imports.

const CSS = `
.dse-ov{position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;background:var(--dse-bg);color:var(--dse-fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:13.5px}
.dse-bar{display:flex;align-items:center;gap:6px;padding:8px 12px;padding-top:max(8px,env(safe-area-inset-top));border-bottom:1px solid var(--dse-line);flex-wrap:wrap;background:var(--dse-bg)}
.dse-subbar{display:flex;align-items:center;gap:6px;padding:6px 12px;border-bottom:1px solid var(--dse-line);flex-wrap:wrap;background:var(--dse-soft);font-size:12.5px}
.dse-title{font-weight:600;font-size:14.5px;flex:1 1 150px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dse-title-inp{font:inherit;font-weight:600;font-size:14.5px;border:1px solid transparent;background:transparent;color:inherit;padding:4px 8px;border-radius:7px;min-width:160px;flex:1 1 180px;max-width:360px}
.dse-title-inp:hover,.dse-title-inp:focus{border-color:var(--dse-line);background:var(--dse-soft);outline:none}
.dse-btn{appearance:none;border:1px solid var(--dse-line);background:var(--dse-bg);color:inherit;font:inherit;font-size:12.5px;font-weight:500;padding:6px 10px;border-radius:8px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;line-height:1.2}
.dse-btn:hover{background:var(--dse-soft)}
.dse-btn.on{background:#0066FF;color:#fff;border-color:#0066FF}
.dse-btn.pri{background:var(--dse-fg);color:var(--dse-bg);border-color:var(--dse-fg);font-weight:600}
.dse-btn.blue{background:#0066FF;color:#fff;border-color:#0066FF;font-weight:600}
.dse-btn.danger{color:#dc2626;border-color:rgba(220,38,38,.35)}
.dse-btn:disabled{opacity:.45;cursor:default}
.dse-sel{appearance:auto;border:1px solid var(--dse-line);background:var(--dse-bg);color:inherit;font:inherit;font-size:12.5px;padding:5px 8px;border-radius:8px;cursor:pointer}
.dse-sep{width:1px;height:20px;background:var(--dse-line);margin:0 2px;flex-shrink:0}
.dse-body{flex:1;min-height:0;display:flex;overflow:hidden}
.dse-side{width:240px;border-right:1px solid var(--dse-line);background:var(--dse-bg);overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px;flex-shrink:0}
.dse-side-r{width:290px;border-right:1px solid var(--dse-line);background:var(--dse-bg);overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;flex-shrink:0}
@media (max-width:760px){.dse-side{width:190px}.dse-side-r{width:100%;max-height:42vh;border-right:0;border-bottom:1px solid var(--dse-line)}.dse-body.env-layout{flex-direction:column}}
.dse-scroll{flex:1;overflow:auto;background:var(--dse-soft);padding:18px 12px 72px;-webkit-overflow-scrolling:touch;position:relative}
.dse-page{position:relative;margin:0 auto 18px;box-shadow:0 2px 10px rgba(0,0,0,.16);background:#fff;user-select:none}
.dse-page canvas.dse-bg-cv{display:block;width:100%;height:100%}
.dse-layer{position:absolute;inset:0;overflow:hidden}
.dse-draw-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
/* Form inputs */
.dse-f{position:absolute;box-sizing:border-box;border:0!important;margin:0!important;padding:0 3px!important;min-height:0!important;background:rgba(0,102,255,.10)!important;color:#111!important;font-family:Helvetica,Arial,sans-serif!important;line-height:1.15!important;outline:none;border-radius:2px!important;box-shadow:none!important}
.dse-f:focus{background:rgba(0,102,255,.18)!important;box-shadow:0 0 0 1.5px #0066FF!important}
textarea.dse-f{resize:none;line-height:1.15}
input[type=checkbox].dse-f,input[type=radio].dse-f{accent-color:#0066FF;background:transparent!important;cursor:pointer;-webkit-appearance:auto!important;appearance:auto!important}
.dse-sig{position:absolute;box-sizing:border-box;border:1.5px dashed #0066FF;background:rgba(0,102,255,.07);color:#0066FF;font-size:11px;font-weight:600;display:flex;align-items:center;justify-content:center;cursor:pointer;border-radius:3px}
/* Existing PDF text runs */
.dse-orig{position:absolute;box-sizing:border-box;border:1px dashed transparent;border-radius:2px;cursor:text;transition:border-color .12s,background .12s}
.dse-mode-edit .dse-orig{border-color:rgba(0,102,255,.38);background:rgba(0,102,255,.04);pointer-events:auto}
.dse-mode-edit .dse-orig:hover,.dse-orig.edited,.dse-orig.on{border-color:#0066FF;border-style:solid}
.dse-orig.edited{display:flex;align-items:center}
.dse-orig input{width:100%!important;height:100%!important;min-height:0!important;border:0!important;margin:0!important;padding:0 1px!important;background:transparent!important;outline:none!important;box-shadow:none!important}
/* Placed annotations & objects */
.dse-item{position:absolute;box-sizing:border-box;border:1.5px dashed transparent;touch-action:none;cursor:move}
.dse-item:hover,.dse-item.on{border-color:#0066FF}
.dse-item img{width:100%;height:100%;display:block;pointer-events:none;user-select:none;-webkit-user-drag:none;object-fit:contain}
.dse-item textarea,.dse-item input{width:100%!important;height:100%!important;min-height:0!important;box-sizing:border-box;border:0!important;margin:0!important;border-radius:0!important;box-shadow:none!important;background:transparent!important;outline:none;padding:2px 4px!important;cursor:text;resize:none;line-height:1.2}
.dse-x,.dse-rs{position:absolute;width:22px;height:22px;border-radius:50%;background:#0066FF;color:#fff;display:none;align-items:center;justify-content:center;font-size:14px;line-height:1;touch-action:none;z-index:5}
.dse-item.on .dse-x,.dse-item.on .dse-rs,.dse-item:hover .dse-x,.dse-item:hover .dse-rs,.dse-orig.on .dse-x{display:flex}
.dse-x{top:-11px;right:-11px;cursor:pointer}
.dse-rs{bottom:-11px;right:-11px;cursor:nwse-resize}
/* Modals */
.dse-mask{position:fixed;inset:0;z-index:2147483005;background:rgba(0,0,0,.48);display:flex;align-items:center;justify-content:center;padding:16px}
.dse-card{background:var(--dse-bg);color:var(--dse-fg);border-radius:15px;padding:18px;width:min(560px,100%);max-height:90vh;overflow-y:auto;box-shadow:0 14px 44px rgba(0,0,0,.32);border:1px solid var(--dse-line)}
.dse-card h3{margin:0 0 4px;font-size:16.5px;font-weight:600}
.dse-card p{margin:0 0 12px;font-size:12.5px;opacity:.75}
.dse-pad{width:100%;height:190px;max-width:100%;border:1px solid var(--dse-line);border-radius:10px;background:#fff;touch-action:none;display:block;cursor:crosshair}
.dse-row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap}
.dse-inp{width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--dse-line);border-radius:8px;background:var(--dse-bg);color:inherit;font:inherit;font-size:13px}
.dse-lbl{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:500}
.dse-pg-card{border:1px solid var(--dse-line);border-radius:9px;padding:8px;display:flex;flex-direction:column;gap:6px;background:var(--dse-soft)}
.dse-pg-card.cur{border-color:#0066FF}
/* Rich Text Word Editor */
.dse-rte-wrap{flex:1;overflow-y:auto;background:var(--dse-soft);padding:24px 14px 80px}
.dse-rte-sheet{background:#ffffff;color:#111827;margin:0 auto;width:min(816px,100%);min-height:1056px;padding:64px 72px;box-shadow:0 3px 16px rgba(0,0,0,.12);border-radius:3px;outline:none;font-family:Helvetica,Arial,sans-serif;font-size:14.5px;line-height:1.62;box-sizing:border-box}
.dse-rte-sheet.wide{width:min(1180px,100%);padding:40px 48px}
@media (max-width:680px){.dse-rte-sheet{padding:28px 22px;min-height:760px}}
.dse-rte-sheet h1{font-size:26px;line-height:1.25;margin:0 0 12px;color:#0f172a}
.dse-rte-sheet h2{font-size:20px;line-height:1.3;margin:18px 0 8px;color:#0f172a}
.dse-rte-sheet h3{font-size:16px;line-height:1.35;margin:14px 0 6px;color:#0f172a}
.dse-rte-sheet p{margin:0 0 10px}
.dse-rte-sheet blockquote{margin:12px 0;padding:8px 14px;border-left:3.5px solid #0066FF;background:#f8fafc;color:#334155}
.dse-rte-sheet pre{background:#f1f5f9;padding:10px 12px;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;overflow-x:auto}
.dse-rte-sheet table{width:100%;border-collapse:collapse;margin:12px 0}
.dse-rte-sheet th,.dse-rte-sheet td{border:1px solid #cbd5e1;padding:7px 10px;text-align:left;vertical-align:top}
.dse-rte-sheet th{background:#f1f5f9;font-weight:600}
.dse-rte-sheet hr{border:0;border-top:1px solid #cbd5e1;margin:16px 0}
.dse-rte-sheet img{max-width:100%;height:auto}
.dse-rte-foot{padding:7px 14px;border-top:1px solid var(--dse-line);background:var(--dse-bg);font-size:12px;opacity:.78;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
/* DocuSign Envelope Field Tags */
.dse-ef{position:absolute;box-sizing:border-box;border:2px solid #0066FF;background:rgba(0,102,255,.14);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:11.5px;font-weight:600;color:#0f172a;cursor:move;touch-action:none;padding:2px 6px;overflow:visible}
.dse-ef.on{box-shadow:0 0 0 3px rgba(0,102,255,.28)}
.dse-ef-badge{position:absolute;top:-17px;left:-2px;font-size:9.5px;font-weight:600;color:#fff;padding:1px 5px;border-radius:4px 4px 4px 0;white-space:nowrap;pointer-events:none}
`;

function ensureStyle() {
  if (document.getElementById("dse-style")) return;
  const s = document.createElement("style");
  s.id = "dse-style";
  s.textContent = CSS;
  document.head.appendChild(s);
}

function themeVars(el) {
  const cs = getComputedStyle(document.body);
  let bg = cs.backgroundColor;
  if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") bg = "#ffffff";
  const fg = cs.color || "#0f172a";
  el.style.setProperty("--dse-bg", bg);
  el.style.setProperty("--dse-fg", fg);
  el.style.setProperty("--dse-line", "color-mix(in srgb, " + fg + " 16%, transparent)");
  el.style.setProperty("--dse-soft", "color-mix(in srgb, " + fg + " 6%, " + bg + ")");
}

function h(tag, attrs, kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of kids || []) {
    if (c == null) continue;
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

function winAnsi(s) {
  return String(s || "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2026]/g, "...")
    .replace(/\u2610/g, "[ ]")
    .replace(/\u2611|\u2713|\u2714/g, "[x]")
    .replace(/\u2717|\u2718/g, "X")
    .replace(/\u2022/g, "*")
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
}

function today() {
  const d = new Date();
  return String(d.getMonth() + 1).padStart(2, "0") + "/" + String(d.getDate()).padStart(2, "0") + "/" + d.getFullYear();
}

function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return [0.07, 0.09, 0.14];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return "#" + c(r) + c(g) + c(b);
}

function triggerDownload(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime || "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename || "document.pdf" });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function renderStampPng(label, colorHex) {
  const cv = document.createElement("canvas");
  cv.width = 420;
  cv.height = 120;
  const c = cv.getContext("2d");
  c.strokeStyle = colorHex;
  c.fillStyle = colorHex;
  c.lineWidth = 6;
  c.strokeRect(10, 10, 400, 100);
  c.lineWidth = 2;
  c.strokeRect(18, 18, 384, 84);
  c.font = "bold 44px Helvetica, Arial, sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(label, 210, 62);
  return cv.toDataURL("image/png");
}

function renderSymbolPng(sym, colorHex) {
  const cv = document.createElement("canvas");
  cv.width = 96;
  cv.height = 96;
  const c = cv.getContext("2d");
  c.strokeStyle = colorHex;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.lineWidth = 11;
  c.beginPath();
  if (sym === "check") {
    c.moveTo(18, 52);
    c.lineTo(40, 74);
    c.lineTo(80, 22);
  } else {
    c.moveTo(22, 22);
    c.lineTo(74, 74);
    c.moveTo(74, 22);
    c.lineTo(22, 74);
  }
  c.stroke();
  return cv.toDataURL("image/png");
}

// ================================================================ 1. Signature & Initials Pad (Draw / Type / Upload)

export function openSignaturePad(opts = {}) {
  ensureStyle();
  const isInitials = opts && opts.kind === "initials";
  const label = isInitials ? "initials" : "signature";
  return new Promise((resolve) => {
    let mode = "draw";
    let inkColor = "#0b1f4b";
    let drawn = false;
    let uploadedUrl = null;

    const pad = h("canvas", { class: "dse-pad" });
    const typeInp = h("input", {
      class: "dse-inp",
      type: "text",
      placeholder: isInitials ? "Type your initials (e.g. JB)" : "Type your full name",
      value: (opts && opts.defaultName) || "",
    });
    const typeCv = h("canvas", { class: "dse-pad", style: { height: "130px", cursor: "default", marginTop: "8px" } });
    const fileInp = h("input", { type: "file", accept: "image/*", style: { display: "none" } });
    const upPreview = h("canvas", { class: "dse-pad", style: { height: "150px", cursor: "default" } });

    const useBtn = h("button", { class: "dse-btn blue", text: "Use this " + label });
    const clearBtn = h("button", { class: "dse-btn", text: "Clear", style: { marginRight: "auto" } });

    const tabDraw = h("button", { class: "dse-btn on", text: "Draw" });
    const tabType = h("button", { class: "dse-btn", text: "Type" });
    const tabUp = h("button", { class: "dse-btn", text: "Upload image" });

    const colorRow = h("div", { style: { display: "flex", gap: "6px", alignItems: "center", marginBottom: "8px" } }, [
      h("span", { text: "Ink:", style: { fontSize: "12px", opacity: "0.75" } }),
      ...[
        ["Navy", "#0b1f4b"],
        ["Black", "#111111"],
        ["Blue", "#0052cc"],
      ].map(([nm, col]) =>
        h("button", {
          class: "dse-btn",
          text: nm,
          onclick: () => {
            inkColor = col;
            if (ctx) ctx.strokeStyle = inkColor;
            renderTyped();
          },
        })
      ),
    ]);

    const paneDraw = h("div", {}, [pad]);
    const paneType = h("div", { style: { display: "none" } }, [typeInp, typeCv]);
    const paneUp = h("div", { style: { display: "none" } }, [
      h("div", { style: { marginBottom: "8px" } }, [
        h("button", { class: "dse-btn", text: "Choose signature image…", onclick: () => fileInp.click() }),
      ]),
      fileInp,
      upPreview,
    ]);

    const done = (v) => {
      mask.remove();
      resolve(v);
    };

    const card = h("div", { class: "dse-card" }, [
      h("h3", { text: isInitials ? "Adopt your initials" : "Adopt your signature" }),
      h("p", { text: "Draw, type in script, or upload a photo of your signature (white paper background is removed automatically)." }),
      h("div", { style: { display: "flex", gap: "6px", marginBottom: "10px" } }, [tabDraw, tabType, tabUp]),
      colorRow,
      paneDraw,
      paneType,
      paneUp,
      h("div", { class: "dse-row" }, [
        clearBtn,
        h("button", { class: "dse-btn", text: "Cancel", onclick: () => done(null) }),
        useBtn,
      ]),
    ]);
    const mask = h("div", { class: "dse-mask" }, [card]);
    themeVars(mask);
    document.body.appendChild(mask);

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const r = pad.getBoundingClientRect();
    pad.width = Math.max(320, Math.round(r.width * dpr));
    pad.height = Math.max(150, Math.round(r.height * dpr));
    const ctx = pad.getContext("2d");
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = 2.5 * dpr;

    function renderTyped() {
      const w = Math.max(420, Math.round((typeCv.clientWidth || 440) * dpr));
      const hh = Math.max(130, Math.round((typeCv.clientHeight || 130) * dpr));
      typeCv.width = w;
      typeCv.height = hh;
      const c = typeCv.getContext("2d");
      c.clearRect(0, 0, w, hh);
      const txt = (typeInp.value || "").trim();
      if (!txt) return;
      c.fillStyle = inkColor;
      c.textAlign = "center";
      c.textBaseline = "middle";
      let sz = Math.round(46 * dpr);
      const stack = '"Snell Roundhand", "Apple Chancery", "Segoe Script", "Brush Script MT", Georgia, cursive';
      c.font = "italic " + sz + "px " + stack;
      while (sz > 18 * dpr && c.measureText(txt).width > w * 0.88) {
        sz -= 2;
        c.font = "italic " + sz + "px " + stack;
      }
      c.fillText(txt, w / 2, hh / 2);
    }

    typeInp.addEventListener("input", renderTyped);

    fileInp.addEventListener("change", () => {
      const f = fileInp.files && fileInp.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const im = new Image();
        im.onload = () => {
          const w = Math.min(700, im.naturalWidth || 400);
          const hh = Math.round(w * ((im.naturalHeight || 150) / (im.naturalWidth || 400)));
          upPreview.width = w;
          upPreview.height = hh;
          const c = upPreview.getContext("2d");
          c.clearRect(0, 0, w, hh);
          c.drawImage(im, 0, 0, w, hh);
          const id = c.getImageData(0, 0, w, hh);
          const d = id.data;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            if (lum > 228) d[i + 3] = 0;
            else if (lum > 195) d[i + 3] = Math.round(((228 - lum) / 33) * d[i + 3]);
          }
          c.putImageData(id, 0, 0);
          uploadedUrl = trimCanvas(upPreview);
        };
        im.src = String(reader.result);
      };
      reader.readAsDataURL(f);
    });

    function setMode(m) {
      mode = m;
      tabDraw.classList.toggle("on", m === "draw");
      tabType.classList.toggle("on", m === "type");
      tabUp.classList.toggle("on", m === "upload");
      paneDraw.style.display = m === "draw" ? "" : "none";
      paneType.style.display = m === "type" ? "" : "none";
      paneUp.style.display = m === "upload" ? "" : "none";
      colorRow.style.display = m === "upload" ? "none" : "flex";
      if (m === "type") renderTyped();
    }
    tabDraw.onclick = () => setMode("draw");
    tabType.onclick = () => setMode("type");
    tabUp.onclick = () => setMode("upload");

    let last = null;
    let mid = null;
    const pt = (e) => {
      const b = pad.getBoundingClientRect();
      return [(e.clientX - b.left) * (pad.width / b.width), (e.clientY - b.top) * (pad.height / b.height)];
    };
    pad.addEventListener("pointerdown", (e) => {
      pad.setPointerCapture(e.pointerId);
      ctx.strokeStyle = inkColor;
      last = pt(e);
      mid = last;
      ctx.beginPath();
      ctx.arc(last[0], last[1], ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fillStyle = inkColor;
      ctx.fill();
      drawn = true;
    });
    pad.addEventListener("pointermove", (e) => {
      if (!last) return;
      const p = pt(e);
      const m = [(last[0] + p[0]) / 2, (last[1] + p[1]) / 2];
      ctx.beginPath();
      ctx.moveTo(mid[0], mid[1]);
      ctx.quadraticCurveTo(last[0], last[1], m[0], m[1]);
      ctx.stroke();
      last = p;
      mid = m;
      drawn = true;
    });
    const end = () => {
      if (last && mid) {
        ctx.beginPath();
        ctx.moveTo(mid[0], mid[1]);
        ctx.lineTo(last[0], last[1]);
        ctx.stroke();
      }
      last = null;
    };
    pad.addEventListener("pointerup", end);
    pad.addEventListener("pointercancel", end);

    clearBtn.onclick = () => {
      if (mode === "draw") {
        ctx.clearRect(0, 0, pad.width, pad.height);
        drawn = false;
      } else if (mode === "type") {
        typeInp.value = "";
        renderTyped();
      } else {
        upPreview.getContext("2d").clearRect(0, 0, upPreview.width, upPreview.height);
        uploadedUrl = null;
      }
    };

    function trimCanvas(cv) {
      const c = cv.getContext("2d");
      const { data, width, height } = c.getImageData(0, 0, cv.width, cv.height);
      let x0 = width;
      let y0 = height;
      let x1 = -1;
      let y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] > 8) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) return null;
      const margin = Math.round(5 * dpr);
      x0 = Math.max(0, x0 - margin);
      y0 = Math.max(0, y0 - margin);
      x1 = Math.min(width - 1, x1 + margin);
      y1 = Math.min(height - 1, y1 + margin);
      const out = document.createElement("canvas");
      out.width = x1 - x0 + 1;
      out.height = y1 - y0 + 1;
      out.getContext("2d").drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
      return out.toDataURL("image/png");
    }

    useBtn.addEventListener("click", () => {
      if (mode === "draw") {
        if (!drawn) return;
        done(trimCanvas(pad));
      } else if (mode === "type") {
        renderTyped();
        const res = trimCanvas(typeCv);
        if (res) done(res);
      } else if (uploadedUrl) {
        done(uploadedUrl);
      }
    });
  });
}

// ================================================================ 2. Full-Scale PDF Editor

export async function openDocEditor({
  bytes,
  filename,
  PDFLib,
  pdfjsLib,
  getSignature,
  drawSignature,
  getInitials,
  drawInitials,
  onSendForSignature,
}) {
  ensureStyle();
  let workingBytes = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
  let pdfDoc = await PDFLib.PDFDocument.load(workingBytes, { ignoreEncryption: true });
  let view = await pdfjsLib.getDocument({ data: workingBytes.slice() }).promise;

  return new Promise((resolve) => {
    let fields = [];
    let items = [];
    let origRuns = [];
    let strokes = [];
    let pageViews = [];
    let closed = false;
    let mode = "select"; // "select" | "edit-text" | "add-text" | "highlight" | "redact" | "draw" | "rect"
    let zoomPct = 100;
    let pagesSidebarOpen = false;
    let selectedObj = null; // { kind: 'item'|'orig', ref }
    let activeColor = "#111111";
    let highlightColor = "#FFE600";
    let redactColor = "#FFFFFF";
    let drawWidth = 2.4;
    const undoStack = [];
    const redoStack = [];
    const byteUndoStack = [];

    const saveBtn = h("button", { class: "dse-btn pri", text: "Save PDF" });
    const undoBtn = h("button", { class: "dse-btn", text: "Undo", disabled: "disabled", onclick: () => doUndo() });
    const redoBtn = h("button", { class: "dse-btn", text: "Redo", disabled: "disabled", onclick: () => doRedo() });
    undoBtn.disabled = true;
    redoBtn.disabled = true;

    const modeBtns = {};
    function makeModeBtn(key, label, title) {
      const b = h("button", {
        class: "dse-btn" + (mode === key ? " on" : ""),
        text: label,
        title: title || label,
        onclick: () => setMode(key),
      });
      modeBtns[key] = b;
      return b;
    }

    const stampSel = h(
      "select",
      {
        class: "dse-sel",
        onchange: (e) => {
          const v = e.target.value;
          e.target.value = "";
          if (!v) return;
          if (v === "date") addText(today());
          else if (v === "check") addStampImage(renderSymbolPng("check", "#059669"), 28, 28);
          else if (v === "cross") addStampImage(renderSymbolPng("cross", "#dc2626"), 28, 28);
          else if (v === "APPROVED") addStampImage(renderStampPng("APPROVED", "#059669"), 150, 44);
          else if (v === "PAID") addStampImage(renderStampPng("PAID", "#0066FF"), 150, 44);
          else if (v === "VOID") addStampImage(renderStampPng("VOID", "#dc2626"), 150, 44);
          else if (v === "CONFIDENTIAL") addStampImage(renderStampPng("CONFIDENTIAL", "#7c3aed"), 170, 46);
          else if (v === "image") imgInput.click();
        },
      },
      [
        h("option", { value: "", text: "Stamps & Image…" }),
        h("option", { value: "date", text: "Today's Date (" + today() + ")" }),
        h("option", { value: "check", text: "Checkmark" }),
        h("option", { value: "cross", text: "Cross (X)" }),
        h("option", { value: "APPROVED", text: "APPROVED Stamp" }),
        h("option", { value: "PAID", text: "PAID Stamp" }),
        h("option", { value: "VOID", text: "VOID Stamp" }),
        h("option", { value: "CONFIDENTIAL", text: "CONFIDENTIAL Stamp" }),
        h("option", { value: "image", text: "Insert Image / Logo…" }),
      ]
    );

    const imgInput = h("input", {
      type: "file",
      accept: "image/png,image/jpeg,image/webp",
      style: { display: "none" },
      onchange: () => {
        const f = imgInput.files && imgInput.files[0];
        imgInput.value = "";
        if (!f) return;
        const r = new FileReader();
        r.onload = () => {
          const im = new Image();
          im.onload = () => {
            const cv = document.createElement("canvas");
            cv.width = im.naturalWidth || 300;
            cv.height = im.naturalHeight || 150;
            cv.getContext("2d").drawImage(im, 0, 0);
            const png = cv.toDataURL("image/png");
            const ratio = cv.height / Math.max(1, cv.width);
            const w = 180;
            addStampImage(png, w, Math.max(28, Math.round(w * ratio)));
          };
          im.src = String(r.result);
        };
        r.readAsDataURL(f);
      },
    });

    const mergeInput = h("input", {
      type: "file",
      accept: "application/pdf",
      style: { display: "none" },
      onchange: async () => {
        const f = mergeInput.files && mergeInput.files[0];
        mergeInput.value = "";
        if (!f) return;
        try {
          const ab = new Uint8Array(await f.arrayBuffer());
          await applyPageStructureOp(async (doc) => {
            const other = await PDFLib.PDFDocument.load(ab, { ignoreEncryption: true });
            const copied = await doc.copyPages(other, other.getPageIndices());
            for (const p of copied) doc.addPage(p);
          });
        } catch (err) {
          window.alert("Could not merge PDF: " + ((err && err.message) || err));
        }
      },
    });

    const pagesBtn = h("button", {
      class: "dse-btn",
      text: "Pages (" + view.numPages + ")",
      onclick: () => {
        pagesSidebarOpen = !pagesSidebarOpen;
        pagesBtn.classList.toggle("on", pagesSidebarOpen);
        sideEl.style.display = pagesSidebarOpen ? "flex" : "none";
        if (pagesSidebarOpen) rebuildPagesSidebar();
      },
    });

    const zoomLbl = h("span", { text: "100%", style: { minWidth: "42px", textAlign: "center", fontSize: "12px" } });
    const inspectorBar = h("div", { class: "dse-subbar" });

    const topBar = h("div", { class: "dse-bar" }, [
      h("div", { class: "dse-title", text: filename || "PDF Editor" }),
      pagesBtn,
      h("div", { class: "dse-sep" }),
      makeModeBtn("select", "Select / Form", "Fill form fields and move items"),
      makeModeBtn("edit-text", "Edit PDF Text", "Click any existing text on the PDF to edit or delete it"),
      makeModeBtn("add-text", "+ Text", "Click anywhere to add new text"),
      makeModeBtn("highlight", "Highlight", "Drag to highlight text"),
      makeModeBtn("redact", "Whiteout", "Drag to whiteout or redact sensitive text"),
      makeModeBtn("draw", "Draw", "Freehand pen annotation"),
      makeModeBtn("rect", "Box", "Draw rectangle box"),
      h("div", { class: "dse-sep" }),
      h("button", { class: "dse-btn", text: "Sign", onclick: () => addSignature(false, "signature") }),
      h("button", { class: "dse-btn", text: "Initials", onclick: () => addSignature(false, "initials") }),
      stampSel,
      h("div", { class: "dse-sep" }),
      undoBtn,
      redoBtn,
      h("button", { class: "dse-btn", text: "−", title: "Zoom out", onclick: () => changeZoom(-20) }),
      zoomLbl,
      h("button", { class: "dse-btn", text: "+", title: "Zoom in", onclick: () => changeZoom(20) }),
      h("button", {
        class: "dse-btn",
        text: "Export",
        title: "Download edited PDF to your device",
        onclick: async () => {
          const out = await compilePdfBytes();
          if (out) triggerDownload(out, (filename || "document").replace(/\.pdf$/i, "") + ".pdf", "application/pdf");
        },
      }),
      onSendForSignature
        ? h("button", {
            class: "dse-btn blue",
            text: "DocuSign",
            title: "Save edits and prepare fields to send for signature",
            onclick: async () => {
              const out = await compilePdfBytes();
              if (!out) return;
              close({ bytes: out, signed: hasAnySig(), sendForSignature: true });
            },
          })
        : null,
      h("button", { class: "dse-btn", text: "Cancel", onclick: () => close(null) }),
      saveBtn,
      imgInput,
      mergeInput,
    ]);

    const sideEl = h("div", { class: "dse-side", style: { display: "none" } });
    const scroll = h("div", { class: "dse-scroll" });
    const bodyWrap = h("div", { class: "dse-body" }, [sideEl, scroll]);
    const ov = h("div", { class: "dse-ov" }, [topBar, inspectorBar, bodyWrap]);
    themeVars(ov);
    document.body.appendChild(ov);

    function onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        const tag = document.activeElement && document.activeElement.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      }
    }
    window.addEventListener("keydown", onKeyDown);

    function close(v) {
      if (closed) return;
      closed = true;
      window.removeEventListener("keydown", onKeyDown);
      ov.remove();
      try {
        view.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    }

    function hasAnySig() {
      return items.some((it) => it.type === "img" && it.isSignature);
    }

    function pushUndo(action) {
      undoStack.push(action);
      redoStack.length = 0;
      syncUndoBtns();
    }

    function syncUndoBtns() {
      undoBtn.disabled = undoStack.length === 0 && byteUndoStack.length === 0;
      redoBtn.disabled = redoStack.length === 0;
    }

    async function doUndo() {
      if (undoStack.length > 0) {
        const act = undoStack.pop();
        act.undo();
        redoStack.push(act);
        syncUndoBtns();
        renderInspector();
      } else if (byteUndoStack.length > 0) {
        const prev = byteUndoStack.pop();
        await reloadFromBytes(prev);
        syncUndoBtns();
      }
    }

    function doRedo() {
      if (redoStack.length === 0) return;
      const act = redoStack.pop();
      act.redo();
      undoStack.push(act);
      syncUndoBtns();
      renderInspector();
    }

    function setMode(m) {
      mode = m;
      for (const [k, b] of Object.entries(modeBtns)) b.classList.toggle("on", k === m);
      scroll.classList.toggle("dse-mode-edit", m === "edit-text");
      renderInspector();
    }

    function renderInspector() {
      inspectorBar.replaceChildren();
      if (selectedObj && selectedObj.kind === "orig") {
        const run = selectedObj.ref;
        inspectorBar.append(
          h("strong", { text: "Editing PDF Text:" }),
          h(
            "select",
            {
              class: "dse-sel",
              onchange: (e) => {
                run.fontFamily = e.target.value;
                applyOrigStyle(run);
              },
            },
            [
              ["sans", "Sans (Helvetica)"],
              ["serif", "Serif (Times)"],
              ["mono", "Mono (Courier)"],
            ].map(([k, lbl]) => {
              const o = h("option", { value: k, text: lbl });
              if (run.fontFamily === k) o.selected = true;
              return o;
            })
          ),
          h("button", {
            class: "dse-btn" + (run.bold ? " on" : ""),
            text: "B",
            style: { fontWeight: "700" },
            onclick: () => {
              run.bold = !run.bold;
              applyOrigStyle(run);
              renderInspector();
            },
          }),
          h("button", {
            class: "dse-btn",
            text: "A−",
            onclick: () => {
              run.pdfFontSize = Math.max(6, run.pdfFontSize - 1);
              applyOrigStyle(run);
            },
          }),
          h("button", {
            class: "dse-btn",
            text: "A+",
            onclick: () => {
              run.pdfFontSize = Math.min(64, run.pdfFontSize + 1);
              applyOrigStyle(run);
            },
          }),
          h("input", {
            type: "color",
            value: run.colorHex || "#111111",
            title: "Text color",
            onchange: (e) => {
              run.colorHex = e.target.value;
              applyOrigStyle(run);
            },
          }),
          h("button", {
            class: "dse-btn danger",
            text: "Erase text",
            onclick: () => {
              activateOrigRun(run);
              run.input.value = "";
              run.text = "";
              run.dirty = true;
            },
          }),
          h("button", {
            class: "dse-btn",
            text: "Restore original",
            onclick: () => resetOrigRun(run),
          })
        );
        return;
      }

      if (selectedObj && selectedObj.kind === "item" && selectedObj.ref.type === "text") {
        const it = selectedObj.ref;
        inspectorBar.append(
          h("strong", { text: "Text Box:" }),
          h(
            "select",
            {
              class: "dse-sel",
              onchange: (e) => {
                it.fontFamily = e.target.value;
                syncTextItemStyle(it);
              },
            },
            [
              ["sans", "Sans (Helvetica)"],
              ["serif", "Serif (Times)"],
              ["mono", "Mono (Courier)"],
            ].map(([k, lbl]) => {
              const o = h("option", { value: k, text: lbl });
              if (it.fontFamily === k) o.selected = true;
              return o;
            })
          ),
          h("button", {
            class: "dse-btn" + (it.bold ? " on" : ""),
            text: "B",
            style: { fontWeight: "700" },
            onclick: () => {
              it.bold = !it.bold;
              syncTextItemStyle(it);
              renderInspector();
            },
          }),
          h("button", {
            class: "dse-btn",
            text: "A−",
            onclick: () => {
              it.fontPx = Math.max(8, (it.fontPx || 14) - 2);
              syncTextItemStyle(it);
            },
          }),
          h("button", {
            class: "dse-btn",
            text: "A+",
            onclick: () => {
              it.fontPx = Math.min(72, (it.fontPx || 14) + 2);
              syncTextItemStyle(it);
            },
          }),
          h("input", {
            type: "color",
            value: it.colorHex || "#111111",
            title: "Text color",
            onchange: (e) => {
              it.colorHex = e.target.value;
              syncTextItemStyle(it);
            },
          }),
          h("button", {
            class: "dse-btn" + (it.bgWhite ? " on" : ""),
            text: "White background",
            onclick: () => {
              it.bgWhite = !it.bgWhite;
              syncTextItemStyle(it);
              renderInspector();
            },
          })
        );
        return;
      }

      if (mode === "edit-text") {
        inspectorBar.append(
          h("span", {
            text: "Edit PDF Text mode: click any highlighted sentence or number on the PDF to rewrite, resize, recolor, or erase it in place.",
          })
        );
      } else if (mode === "highlight") {
        inspectorBar.append(
          h("span", { text: "Highlight color:" }),
          ...[
            ["Yellow", "#FFE600"],
            ["Green", "#4ADE80"],
            ["Blue", "#60A5FA"],
            ["Pink", "#F472B6"],
          ].map(([nm, col]) =>
            h("button", {
              class: "dse-btn" + (highlightColor === col ? " on" : ""),
              text: nm,
              onclick: () => {
                highlightColor = col;
                renderInspector();
              },
            })
          ),
          h("span", { text: "Drag across any area on a page to highlight.", style: { opacity: "0.75" } })
        );
      } else if (mode === "redact") {
        inspectorBar.append(
          h("span", { text: "Cover color:" }),
          ...[
            ["Whiteout", "#FFFFFF"],
            ["Black Redact", "#000000"],
          ].map(([nm, col]) =>
            h("button", {
              class: "dse-btn" + (redactColor === col ? " on" : ""),
              text: nm,
              onclick: () => {
                redactColor = col;
                renderInspector();
              },
            })
          ),
          h("span", { text: "Drag over sensitive text or numbers to cover permanently.", style: { opacity: "0.75" } })
        );
      } else if (mode === "draw" || mode === "rect") {
        inspectorBar.append(
          h("span", { text: mode === "draw" ? "Pen ink:" : "Box border:" }),
          h("input", {
            type: "color",
            value: activeColor,
            onchange: (e) => {
              activeColor = e.target.value;
            },
          }),
          h("span", { text: "Thickness:" }),
          ...[1.5, 2.5, 4.5].map((w) =>
            h("button", {
              class: "dse-btn" + (drawWidth === w ? " on" : ""),
              text: w + "px",
              onclick: () => {
                drawWidth = w;
                renderInspector();
              },
            })
          )
        );
      } else {
        inspectorBar.append(
          h("span", {
            text: "Tip: double-click any existing text on the PDF (or tap 'Edit PDF Text') to edit it directly. Use Sign, Stamps, Whiteout, or Pages for full control.",
            style: { opacity: "0.78" },
          }),
          h("button", { class: "dse-btn", text: "Redraw my signature", style: { marginLeft: "auto" }, onclick: () => addSignature(true, "signature") })
        );
      }
    }

    async function changeZoom(delta) {
      const next = Math.max(60, Math.min(220, zoomPct + delta));
      if (next === zoomPct) return;
      const baked = await compilePdfBytes();
      if (!baked) return;
      zoomPct = next;
      zoomLbl.textContent = zoomPct + "%";
      await reloadFromBytes(baked);
    }

    async function applyPageStructureOp(mutator) {
      const currentSnap = await compilePdfBytes();
      if (!currentSnap) return;
      byteUndoStack.push(currentSnap);
      const doc = await PDFLib.PDFDocument.load(currentSnap, { ignoreEncryption: true });
      await mutator(doc);
      const nextBytes = await doc.save();
      await reloadFromBytes(nextBytes);
      syncUndoBtns();
    }

    async function reloadFromBytes(nextBytes) {
      workingBytes = nextBytes instanceof Uint8Array ? nextBytes.slice() : new Uint8Array(nextBytes);
      try {
        await view.destroy();
      } catch {
        /* ignore */
      }
      pdfDoc = await PDFLib.PDFDocument.load(workingBytes, { ignoreEncryption: true });
      view = await pdfjsLib.getDocument({ data: workingBytes.slice() }).promise;
      fields = [];
      items = [];
      origRuns = [];
      strokes = [];
      pageViews = [];
      undoStack.length = 0;
      redoStack.length = 0;
      selectedObj = null;
      scroll.replaceChildren();
      pagesBtn.textContent = "Pages (" + view.numPages + ")";
      await renderPages();
      if (!closed) {
        overlayFields();
        if (pagesSidebarOpen) rebuildPagesSidebar();
        renderInspector();
      }
    }

    function rebuildPagesSidebar() {
      sideEl.replaceChildren(
        h("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } }, [
          h("button", {
            class: "dse-btn",
            text: "+ Blank Page",
            onclick: () =>
              applyPageStructureOp((doc) => {
                const first = doc.getPages()[0];
                const sz = first ? first.getSize() : { width: 612, height: 792 };
                doc.addPage([sz.width, sz.height]);
              }),
          }),
          h("button", {
            class: "dse-btn",
            text: "Merge PDF…",
            onclick: () => mergeInput.click(),
          }),
        ])
      );

      pageViews.forEach((pv, idx) => {
        const card = h("div", { class: "dse-pg-card" }, [
          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, [
            h("strong", {
              text: "Page " + (idx + 1),
              style: { cursor: "pointer" },
              onclick: () => pv.wrap.scrollIntoView({ behavior: "smooth", block: "start" }),
            }),
            h("span", { text: Math.round(pv.baseWidth) + "×" + Math.round(pv.baseHeight), style: { fontSize: "11px", opacity: "0.65" } }),
          ]),
          h("div", { style: { display: "flex", gap: "4px", flexWrap: "wrap" } }, [
            h("button", {
              class: "dse-btn",
              text: "↻ 90°",
              title: "Rotate clockwise 90°",
              onclick: () =>
                applyPageStructureOp((doc) => {
                  const pg = doc.getPages()[idx];
                  const cur = pg.getRotation().angle || 0;
                  pg.setRotation(PDFLib.degrees((cur + 90) % 360));
                }),
            }),
            h("button", {
              class: "dse-btn",
              text: "↑",
              disabled: idx === 0 ? "disabled" : null,
              title: "Move page up",
              onclick: () =>
                applyPageStructureOp(async (doc) => {
                  const [copied] = await doc.copyPages(doc, [idx]);
                  doc.removePage(idx);
                  doc.insertPage(idx - 1, copied);
                }),
            }),
            h("button", {
              class: "dse-btn",
              text: "↓",
              disabled: idx === pageViews.length - 1 ? "disabled" : null,
              title: "Move page down",
              onclick: () =>
                applyPageStructureOp(async (doc) => {
                  const [copied] = await doc.copyPages(doc, [idx]);
                  doc.removePage(idx);
                  doc.insertPage(idx + 1, copied);
                }),
            }),
            pageViews.length > 1
              ? h("button", {
                  class: "dse-btn danger",
                  text: "Delete",
                  onclick: () =>
                    applyPageStructureOp((doc) => {
                      doc.removePage(idx);
                    }),
                })
              : null,
          ]),
        ]);
        sideEl.appendChild(card);
      });
    }

    function currentPage() {
      const top = scroll.getBoundingClientRect().top + scroll.clientHeight / 3;
      let best = 0;
      pageViews.forEach((p, i) => {
        if (p.wrap.getBoundingClientRect().top <= top) best = i;
      });
      return best;
    }

    function visibleMiddle(L, w, hh) {
      const s = scroll.getBoundingClientRect();
      const r = L.getBoundingClientRect();
      const top = Math.max(s.top, r.top) - r.top;
      const bottom = Math.min(s.bottom, r.bottom) - r.top;
      const left = Math.max(s.left, r.left) - r.left;
      const right = Math.min(s.right, r.right) - r.left;
      const x = (left + right) / 2 - w / 2;
      const y = (top + bottom) / 2 - hh / 2;
      return {
        left: Math.max(0, Math.min(L.clientWidth - w, x)),
        top: Math.max(0, Math.min(L.clientHeight - hh, y)),
      };
    }

    function selectObject(obj) {
      selectedObj = obj;
      for (const it of items) it.el.classList.toggle("on", obj && obj.kind === "item" && obj.ref === it);
      for (const r of origRuns) r.el.classList.toggle("on", obj && obj.kind === "orig" && obj.ref === r);
      renderInspector();
    }

    function makeDraggable(it) {
      const el = it.el;
      let start = null;
      el.addEventListener("pointerdown", (e) => {
        if (e.target.closest(".dse-x") || e.target.closest(".dse-rs")) return;
        if ((e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") && document.activeElement === e.target) return;
        e.stopPropagation();
        selectObject({ kind: "item", ref: it });
        start = { x: e.clientX, y: e.clientY, l: el.offsetLeft, t: el.offsetTop, moved: false };
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener("pointermove", (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (!start.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        start.moved = true;
        const L = pageViews[it.pageIdx].layer;
        el.style.left = Math.max(0, Math.min(L.clientWidth - el.offsetWidth, start.l + dx)) + "px";
        el.style.top = Math.max(0, Math.min(L.clientHeight - el.offsetHeight, start.t + dy)) + "px";
      });
      el.addEventListener("pointerup", (e) => {
        if (start && start.moved) {
          const prevL = start.l;
          const prevT = start.t;
          const nextL = el.offsetLeft;
          const nextT = el.offsetTop;
          pushUndo({
            undo: () => {
              el.style.left = prevL + "px";
              el.style.top = prevT + "px";
            },
            redo: () => {
              el.style.left = nextL + "px";
              el.style.top = nextT + "px";
            },
          });
        } else if (start && !start.moved && it.input) {
          it.input.focus();
        }
        start = null;
        try {
          el.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      });

      const rs = el.querySelector(".dse-rs");
      let rz = null;
      rs.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        rz = { x: e.clientX, y: e.clientY, w: el.offsetWidth, h: el.offsetHeight };
        rs.setPointerCapture(e.pointerId);
      });
      rs.addEventListener("pointermove", (e) => {
        if (!rz) return;
        const w = Math.max(18, rz.w + (e.clientX - rz.x));
        const hh = it.type === "img" ? Math.max(12, w * (rz.h / Math.max(1, rz.w))) : Math.max(14, rz.h + (e.clientY - rz.y));
        el.style.width = w + "px";
        el.style.height = hh + "px";
      });
      rs.addEventListener("pointerup", () => {
        rz = null;
      });
      el.querySelector(".dse-x").addEventListener("click", (e) => {
        e.stopPropagation();
        removeItem(it);
      });
    }

    function removeItem(it) {
      const L = pageViews[it.pageIdx].layer;
      it.el.remove();
      const idx = items.indexOf(it);
      if (idx >= 0) items.splice(idx, 1);
      if (selectedObj && selectedObj.ref === it) selectObject(null);
      pushUndo({
        undo: () => {
          L.appendChild(it.el);
          items.push(it);
        },
        redo: () => {
          it.el.remove();
          const i = items.indexOf(it);
          if (i >= 0) items.splice(i, 1);
        },
      });
    }

    function placeItem(it, pageIdx, box) {
      const L = pageViews[pageIdx].layer;
      it.pageIdx = pageIdx;
      it.el.style.left = box.left + "px";
      it.el.style.top = box.top + "px";
      it.el.style.width = box.width + "px";
      it.el.style.height = box.height + "px";
      it.el.appendChild(h("div", { class: "dse-x", text: "×", title: "Remove" }));
      it.el.appendChild(h("div", { class: "dse-rs", title: "Resize" }));
      L.appendChild(it.el);
      items.push(it);
      makeDraggable(it);
      selectObject({ kind: "item", ref: it });
      pushUndo({
        undo: () => {
          it.el.remove();
          const i = items.indexOf(it);
          if (i >= 0) items.splice(i, 1);
        },
        redo: () => {
          L.appendChild(it.el);
          items.push(it);
        },
      });
    }

    async function addSignature(fresh, kind = "signature", pageIdx, box) {
      const isInit = kind === "initials";
      const getter = isInit ? getInitials : getSignature;
      const saver = isInit ? drawInitials : drawSignature;
      let png = fresh || !getter ? null : await Promise.resolve(getter()).catch(() => null);
      if (!png) {
        png = await openSignaturePad({ kind });
        if (!png) return;
        if (saver) {
          try {
            await saver(png);
          } catch {
            /* ignore */
          }
        }
      }
      const img = new Image();
      img.src = png;
      await img.decode().catch(() => {});
      const ratio = img.naturalWidth && img.naturalHeight ? img.naturalHeight / img.naturalWidth : 0.35;
      const p = pageIdx ?? currentPage();
      const L = pageViews[p].layer;
      let b = box;
      if (b) {
        let w = b.width;
        let hh = w * ratio;
        if (hh > b.height) {
          hh = b.height;
          w = hh / ratio;
        }
        b = { left: b.left, top: b.top + (b.height - hh) / 2, width: w, height: hh };
      } else {
        const w = Math.min(isInit ? 110 : 210, L.clientWidth * (isInit ? 0.2 : 0.34));
        const hh = Math.max(24, w * ratio);
        b = { ...visibleMiddle(L, w, hh), width: w, height: hh };
      }
      const el = h("div", { class: "dse-item" }, [h("img", { src: png, alt: isInit ? "Initials" : "Signature" })]);
      placeItem({ type: "img", png, el, isSignature: true }, p, b);
    }

    function addStampImage(png, w, hh, pageIdx) {
      const p = pageIdx ?? currentPage();
      const L = pageViews[p].layer;
      const el = h("div", { class: "dse-item" }, [h("img", { src: png, alt: "Stamp" })]);
      placeItem({ type: "img", png, el, isSignature: false }, p, { ...visibleMiddle(L, w, hh), width: w, height: hh });
    }

    function syncTextItemStyle(it) {
      const fam = it.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif" : it.fontFamily === "mono" ? "Consolas, 'Courier New', monospace" : "Helvetica, Arial, sans-serif";
      it.input.style.fontFamily = fam;
      it.input.style.fontWeight = it.bold ? "700" : "400";
      it.input.style.fontSize = (it.fontPx || 14) + "px";
      it.input.style.color = it.colorHex || "#111111";
      it.el.style.background = it.bgWhite ? "#ffffff" : "transparent";
    }

    function addText(value, pageIdx, atPt) {
      const p = pageIdx ?? currentPage();
      const L = pageViews[p].layer;
      const hh = 26;
      const w = Math.min(220, L.clientWidth * 0.42);
      const input = h("textarea", { placeholder: "Type text…" });
      input.value = value || "";
      const el = h("div", { class: "dse-item" }, [input]);
      const it = { type: "text", el, input, fontFamily: "sans", bold: false, fontPx: 14, colorHex: activeColor, bgWhite: false };
      syncTextItemStyle(it);
      const pos = atPt
        ? { left: Math.max(0, Math.min(L.clientWidth - w, atPt.x)), top: Math.max(0, Math.min(L.clientHeight - hh, atPt.y)) }
        : visibleMiddle(L, w, hh);
      placeItem(it, p, { ...pos, width: w, height: hh });
      if (!value) input.focus();
    }

    function addShapeBox(pageIdx, box, kind, colorHex) {
      const el = h("div", { class: "dse-item" });
      if (kind === "highlight") {
        el.style.background = colorHex;
        el.style.opacity = "0.35";
      } else if (kind === "redact") {
        el.style.background = colorHex;
        el.style.border = colorHex.toUpperCase() === "#FFFFFF" ? "1px dashed rgba(0,0,0,.22)" : "0";
      } else if (kind === "rect") {
        el.style.border = "2px solid " + colorHex;
      }
      placeItem({ type: kind, el, colorHex, strokeWidth: drawWidth }, pageIdx, box);
    }

    // ---------------- Existing PDF text detection, color sampling & inline replacement

    function sampleColorsFromCanvas(canvas, dpr, box) {
      try {
        const ctx = canvas.getContext("2d");
        const x = Math.max(0, Math.floor(box.left * dpr) - 2);
        const y = Math.max(0, Math.floor(box.top * dpr) - 2);
        const w = Math.min(canvas.width - x, Math.ceil(box.width * dpr) + 4);
        const hh = Math.min(canvas.height - y, Math.ceil(box.height * dpr) + 4);
        if (w < 3 || hh < 3) return { bgHex: "#ffffff", inkHex: "#111111" };
        const data = ctx.getImageData(x, y, w, hh).data;
        // Sample border pixels for background
        const bgs = [];
        for (let px = 0; px < w; px += 2) {
          const t = px * 4;
          const b = ((hh - 1) * w + px) * 4;
          bgs.push([data[t], data[t + 1], data[t + 2]], [data[b], data[b + 1], data[b + 2]]);
        }
        bgs.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
        const med = bgs[Math.floor(bgs.length * 0.7)] || [255, 255, 255];
        const bgHex = rgbToHex(med[0], med[1], med[2]);
        // Find darkest contrast pixel inside box for original ink color
        let bestDist = -1;
        let ink = [17, 17, 17];
        for (let i = 0; i < data.length; i += 16) {
          const dr = data[i] - med[0];
          const dg = data[i + 1] - med[1];
          const db = data[i + 2] - med[2];
          const dist = dr * dr + dg * dg + db * db;
          if (dist > bestDist) {
            bestDist = dist;
            ink = [data[i], data[i + 1], data[i + 2]];
          }
        }
        const inkHex = bestDist > 900 ? rgbToHex(ink[0], ink[1], ink[2]) : "#111111";
        return { bgHex, inkHex };
      } catch {
        return { bgHex: "#ffffff", inkHex: "#111111" };
      }
    }

    function applyOrigStyle(run) {
      if (!run.input) return;
      const pv = pageViews[run.pageIdx];
      const fam = run.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif" : run.fontFamily === "mono" ? "Consolas, 'Courier New', monospace" : "Helvetica, Arial, sans-serif";
      run.el.style.background = run.bgHex || "#ffffff";
      run.input.style.fontFamily = fam;
      run.input.style.fontWeight = run.bold ? "700" : "400";
      run.input.style.fontSize = Math.max(8, run.pdfFontSize * pv.viewport.scale * 0.96) + "px";
      run.input.style.color = run.colorHex || "#111111";
    }

    function activateOrigRun(run) {
      if (!run.sampled) {
        const pv = pageViews[run.pageIdx];
        const cols = sampleColorsFromCanvas(pv.canvas, pv.dpr, run.vpBox);
        run.bgHex = cols.bgHex;
        run.colorHex = cols.inkHex;
        run.sampled = true;
      }
      if (!run.input) {
        const inp = h("input", { type: "text", value: run.text });
        inp.addEventListener("input", () => {
          run.text = inp.value;
          run.dirty = run.text !== run.origText;
          run.el.classList.toggle("edited", true);
          // Expand visual width automatically if the user types longer replacement text
          const minW = Math.max(run.vpBox.width, (inp.value.length + 2) * run.pdfFontSize * pageViews[run.pageIdx].viewport.scale * 0.56);
          run.el.style.width = Math.min(pageViews[run.pageIdx].layer.clientWidth - run.vpBox.left, minW) + "px";
        });
        run.input = inp;
        run.el.appendChild(inp);
        run.el.classList.add("edited");
        applyOrigStyle(run);
      }
      selectObject({ kind: "orig", ref: run });
      run.input.focus();
    }

    function resetOrigRun(run) {
      run.text = run.origText;
      run.dirty = false;
      if (run.input) {
        run.input.remove();
        run.input = null;
      }
      run.el.style.background = "";
      run.el.style.width = run.vpBox.width + "px";
      run.el.classList.remove("edited");
      selectObject(null);
    }

    async function buildOrigTextLayer(page, pageIdx, pv) {
      let tc;
      try {
        tc = await page.getTextContent();
      } catch {
        return;
      }
      const raw = [];
      for (const item of tc.items || []) {
        if (!item || typeof item.str !== "string" || !item.str.trim()) continue;
        const tr = item.transform;
        if (!tr || tr.length < 6) continue;
        const fontH = Math.max(6, Math.hypot(tr[1], tr[3]) || Math.abs(tr[3]) || item.height || 11);
        const pdfW = Math.max(4, item.width || item.str.length * fontH * 0.52);
        const styleInfo = ((item.fontName || "") + " " + ((tc.styles && tc.styles[item.fontName] && tc.styles[item.fontName].fontFamily) || "")).toLowerCase();
        const fam = styleInfo.includes("serif") || styleInfo.includes("times") ? "serif" : styleInfo.includes("mono") || styleInfo.includes("courier") ? "mono" : "sans";
        const bold = styleInfo.includes("bold") || styleInfo.includes("black") || styleInfo.includes("heavy");
        raw.push({
          str: item.str,
          tx: tr[4],
          ty: tr[5],
          pdfW,
          fontH,
          fam,
          bold,
        });
      }
      raw.sort((a, b) => (Math.abs(b.ty - a.ty) > 2.5 ? b.ty - a.ty : a.tx - b.tx));

      // Cluster adjacent spans on the same baseline into editable lines/phrases
      const clusters = [];
      for (const r of raw) {
        const prev = clusters[clusters.length - 1];
        if (
          prev &&
          Math.abs(prev.ty - r.ty) <= Math.min(prev.fontH, r.fontH) * 0.35 &&
          r.tx - (prev.tx + prev.pdfW) >= -prev.fontH * 0.5 &&
          r.tx - (prev.tx + prev.pdfW) <= prev.fontH * 2.0
        ) {
          const gap = r.tx - (prev.tx + prev.pdfW);
          prev.str += (gap > prev.fontH * 0.16 && !prev.str.endsWith(" ") && !r.str.startsWith(" ") ? " " : "") + r.str;
          prev.pdfW = Math.max(prev.pdfW, r.tx + r.pdfW - prev.tx);
          prev.fontH = Math.max(prev.fontH, r.fontH);
        } else {
          clusters.push({ ...r });
        }
      }

      for (const c of clusters) {
        const x1 = c.tx;
        const y1 = c.ty - c.fontH * 0.22;
        const x2 = c.tx + c.pdfW;
        const y2 = c.ty + c.fontH * 0.96;
        const [vx1, vy1, vx2, vy2] = pv.viewport.convertToViewportRectangle([x1, y1, x2, y2]);
        const vpBox = {
          left: Math.min(vx1, vx2) - 1,
          top: Math.min(vy1, vy2) - 1,
          width: Math.max(14, Math.abs(vx2 - vx1) + 4),
          height: Math.max(12, Math.abs(vy2 - vy1) + 2),
        };
        const el = h("div", {
          class: "dse-orig",
          title: "Click to edit PDF text",
          style: {
            left: vpBox.left + "px",
            top: vpBox.top + "px",
            width: vpBox.width + "px",
            height: vpBox.height + "px",
            pointerEvents: mode === "edit-text" ? "auto" : "auto",
          },
        });
        const run = {
          pageIdx,
          el,
          origText: c.str,
          text: c.str,
          dirty: false,
          tx: c.tx,
          ty: c.ty,
          origPdfRect: { x: x1 - 1, y: y1 - 0.5, width: c.pdfW + 2, height: c.fontH * 1.22 },
          pdfFontSize: c.fontH,
          fontFamily: c.fam,
          bold: c.bold,
          vpBox,
          bgHex: "#ffffff",
          colorHex: "#111111",
          sampled: false,
          input: null,
        };
        el.addEventListener("click", (e) => {
          if (mode === "edit-text" || run.input) {
            e.stopPropagation();
            activateOrigRun(run);
          }
        });
        el.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          activateOrigRun(run);
        });
        pv.layer.appendChild(el);
        origRuns.push(run);
      }
    }

    // ---------------- Interactive drag gestures on page (add-text, highlight, redact, rect, draw)

    function attachPageInteractions(pageIdx, pv) {
      let dragBox = null;
      let activeStroke = null;

      pv.layer.addEventListener("pointerdown", (e) => {
        if (e.target !== pv.layer && !e.target.classList.contains("dse-orig")) return;
        if (mode === "edit-text") return;
        if (mode === "select") {
          selectObject(null);
          return;
        }
        const rect = pv.layer.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;

        if (mode === "add-text") {
          addText("", pageIdx, { x: sx, y: sy - 10 });
          setMode("select");
          return;
        }

        if (mode === "draw") {
          pv.layer.setPointerCapture(e.pointerId);
          const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
          poly.setAttribute("fill", "none");
          poly.setAttribute("stroke", activeColor);
          poly.setAttribute("stroke-width", String(drawWidth));
          poly.setAttribute("stroke-linecap", "round");
          poly.setAttribute("stroke-linejoin", "round");
          pv.svg.appendChild(poly);
          activeStroke = { pageIdx, colorHex: activeColor, width: drawWidth, pts: [[sx, sy]], poly };
          poly.setAttribute("points", sx + "," + sy);
          return;
        }

        if (mode === "highlight" || mode === "redact" || mode === "rect") {
          pv.layer.setPointerCapture(e.pointerId);
          const ghost = h("div", {
            style: {
              position: "absolute",
              left: sx + "px",
              top: sy + "px",
              width: "1px",
              height: "1px",
              border: "1.5px dashed #0066FF",
              background: mode === "highlight" ? highlightColor : mode === "redact" ? redactColor : "transparent",
              opacity: mode === "highlight" ? "0.35" : "0.85",
              pointerEvents: "none",
            },
          });
          pv.layer.appendChild(ghost);
          dragBox = { sx, sy, ghost };
        }
      });

      pv.layer.addEventListener("pointermove", (e) => {
        const rect = pv.layer.getBoundingClientRect();
        const cx = Math.max(0, Math.min(pv.layer.clientWidth, e.clientX - rect.left));
        const cy = Math.max(0, Math.min(pv.layer.clientHeight, e.clientY - rect.top));
        if (activeStroke) {
          activeStroke.pts.push([cx, cy]);
          activeStroke.poly.setAttribute("points", activeStroke.pts.map((p) => p[0] + "," + p[1]).join(" "));
          return;
        }
        if (dragBox) {
          const l = Math.min(dragBox.sx, cx);
          const t = Math.min(dragBox.sy, cy);
          const w = Math.abs(cx - dragBox.sx);
          const hh = Math.abs(cy - dragBox.sy);
          Object.assign(dragBox.ghost.style, { left: l + "px", top: t + "px", width: w + "px", height: hh + "px" });
        }
      });

      pv.layer.addEventListener("pointerup", (e) => {
        try {
          pv.layer.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        if (activeStroke) {
          const finished = activeStroke;
          activeStroke = null;
          if (finished.pts.length > 1) {
            strokes.push(finished);
            pushUndo({
              undo: () => {
                finished.poly.remove();
                const i = strokes.indexOf(finished);
                if (i >= 0) strokes.splice(i, 1);
              },
              redo: () => {
                pv.svg.appendChild(finished.poly);
                strokes.push(finished);
              },
            });
          } else {
            finished.poly.remove();
          }
          return;
        }
        if (dragBox) {
          const l = parseFloat(dragBox.ghost.style.left);
          const t = parseFloat(dragBox.ghost.style.top);
          const w = parseFloat(dragBox.ghost.style.width);
          const hh = parseFloat(dragBox.ghost.style.height);
          dragBox.ghost.remove();
          dragBox = null;
          if (w >= 8 && hh >= 6) {
            const col = mode === "highlight" ? highlightColor : mode === "redact" ? redactColor : activeColor;
            addShapeBox(pageIdx, { left: l, top: t, width: w, height: hh }, mode, col);
          }
        }
      });
    }

    function widgetPage(widget) {
      const libPages = pdfDoc.getPages();
      const pref = widget.P();
      let idx = pref ? libPages.findIndex((pg) => pg.ref === pref) : -1;
      if (idx < 0) {
        const wref = pdfDoc.context.getObjectRef(widget.dict);
        idx = libPages.findIndex((pg) => {
          const annots = pg.node.Annots();
          return !!annots && annots.asArray().some((a) => a === wref);
        });
      }
      return idx;
    }

    function overlayFields() {
      let form;
      try {
        form = pdfDoc.getForm();
      } catch {
        return;
      }
      for (const field of form.getFields()) {
        let ro = false;
        try {
          ro = field.isReadOnly();
        } catch {
          /* ignore */
        }
        const widgets = field.acroField.getWidgets();
        widgets.forEach((widget, wi) => {
          const pi = widgetPage(widget);
          if (pi < 0 || !pageViews[pi]) return;
          const { viewport, layer } = pageViews[pi];
          const r = widget.getRectangle();
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([r.x, r.y, r.x + r.width, r.y + r.height]);
          const box = { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
          if (box.width < 2 || box.height < 2) return;
          const pos = (el) => {
            Object.assign(el.style, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
            return el;
          };
          let el = null;
          if (field instanceof PDFLib.PDFTextField) {
            const multi = field.isMultiline();
            el = h(multi ? "textarea" : "input", multi ? { class: "dse-f" } : { class: "dse-f", type: "text" });
            el.value = field.getText() || "";
            const max = field.getMaxLength();
            if (max) el.maxLength = max;
            el.style.fontSize = Math.max(7, Math.min(multi ? 12 * viewport.scale : box.height * 0.68, 13 * viewport.scale)) + "px";
            el.addEventListener("input", () => {
              for (const f of fields) if (f.field === field && f.el !== el) f.el.value = el.value;
            });
            fields.push({ field, kind: "text", el });
          } else if (field instanceof PDFLib.PDFCheckBox) {
            el = h("input", { class: "dse-f", type: "checkbox" });
            el.checked = field.isChecked();
            fields.push({ field, kind: "check", el });
          } else if (field instanceof PDFLib.PDFRadioGroup) {
            const opt = field.getOptions()[wi];
            el = h("input", { class: "dse-f", type: "radio", name: "dse-r-" + field.getName() });
            el.checked = opt != null && field.getSelected() === opt;
            fields.push({ field, kind: "radio", el, option: opt });
          } else if (field instanceof PDFLib.PDFDropdown) {
            el = h("select", { class: "dse-f" }, [h("option", { value: "", text: "" }), ...field.getOptions().map((o) => h("option", { value: o, text: o }))]);
            el.value = (field.getSelected() || [])[0] || "";
            el.style.fontSize = Math.max(8, box.height * 0.6) + "px";
            fields.push({ field, kind: "select", el });
          } else if (field instanceof PDFLib.PDFSignature) {
            el = h("div", { class: "dse-sig", text: "Sign here" });
            el.addEventListener("click", () => {
              el.remove();
              addSignature(false, "signature", pi, box);
            });
          }
          if (!el) return;
          if (ro && el.tagName !== "DIV") el.disabled = true;
          layer.appendChild(pos(el));
        });
      }
    }

    async function renderPages() {
      const baseTarget = Math.min(900, Math.max(640, scroll.clientWidth - 28));
      const width = Math.round(baseTarget * (zoomPct / 100));
      for (let i = 1; i <= view.numPages; i++) {
        const page = await view.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const canvas = h("canvas", { class: "dse-bg-cv" });
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "dse-draw-svg");
        svg.setAttribute("viewBox", "0 0 " + viewport.width + " " + viewport.height);
        const layer = h("div", { class: "dse-layer" });
        const wrap = h("div", { class: "dse-page" }, [canvas, svg, layer]);
        wrap.style.width = viewport.width + "px";
        wrap.style.height = viewport.height + "px";
        scroll.appendChild(wrap);
        const pv = { viewport, layer, wrap, canvas, svg, dpr, baseWidth: base.width, baseHeight: base.height };
        pageViews.push(pv);
        await page.render({
          canvasContext: canvas.getContext("2d"),
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          annotationMode: pdfjsLib.AnnotationMode.DISABLE,
        }).promise;
        if (closed) return;
        await buildOrigTextLayer(page, i - 1, pv);
        attachPageInteractions(i - 1, pv);
      }
    }

    async function compilePdfBytes() {
      try {
        const outDoc = await PDFLib.PDFDocument.load(workingBytes, { ignoreEncryption: true });
        const outPages = outDoc.getPages();
        const fonts = {
          sans: await outDoc.embedFont(PDFLib.StandardFonts.Helvetica),
          sansBold: await outDoc.embedFont(PDFLib.StandardFonts.HelveticaBold),
          serif: await outDoc.embedFont(PDFLib.StandardFonts.TimesRoman),
          serifBold: await outDoc.embedFont(PDFLib.StandardFonts.TimesRomanBold),
          mono: await outDoc.embedFont(PDFLib.StandardFonts.Courier),
          monoBold: await outDoc.embedFont(PDFLib.StandardFonts.CourierBold),
        };
        const pickFont = (fam, bold) => {
          if (fam === "serif") return bold ? fonts.serifBold : fonts.serif;
          if (fam === "mono") return bold ? fonts.monoBold : fonts.mono;
          return bold ? fonts.sansBold : fonts.sans;
        };

        // 1. Write AcroForm field values
        try {
          const outForm = outDoc.getForm();
          for (const f of fields) {
            if (f.el.disabled) continue;
            const name = f.field.getName();
            if (f.kind === "text") outForm.getTextField(name).setText(winAnsi(f.el.value) || undefined);
            else if (f.kind === "check") {
              const cb = outForm.getCheckBox(name);
              if (f.el.checked) cb.check();
              else cb.uncheck();
            } else if (f.kind === "radio") {
              if (f.el.checked && f.option != null) outForm.getRadioGroup(name).select(f.option);
            } else if (f.kind === "select") {
              const dd = outForm.getDropdown(name);
              if (f.el.value) dd.select(f.el.value);
              else dd.clear();
            }
          }
          outForm.updateFieldAppearances(fonts.sans);
        } catch {
          /* form-less PDFs or non-standard appearances */
        }

        // 2. Apply inline edits to existing PDF text (cover old span with sampled bg + draw vector replacement)
        for (const run of origRuns) {
          if (!run.dirty) continue;
          const page = outPages[run.pageIdx];
          if (!page) continue;
          const [br, bg, bb] = hexToRgb01(run.bgHex || "#ffffff");
          page.drawRectangle({
            x: run.origPdfRect.x,
            y: run.origPdfRect.y,
            width: run.origPdfRect.width,
            height: run.origPdfRect.height,
            color: PDFLib.rgb(br, bg, bb),
          });
          const txt = winAnsi(run.text).replace(/\n/g, " ");
          if (txt.trim()) {
            const [tr, tg, tb] = hexToRgb01(run.colorHex || "#111111");
            page.drawText(txt, {
              x: run.tx,
              y: run.ty,
              size: run.pdfFontSize,
              font: pickFont(run.fontFamily, run.bold),
              color: PDFLib.rgb(tr, tg, tb),
            });
          }
        }

        // 3. Freehand pen strokes
        for (const st of strokes) {
          const pv = pageViews[st.pageIdx];
          const page = outPages[st.pageIdx];
          if (!pv || !page || st.pts.length < 2) continue;
          const [sr, sg, sb] = hexToRgb01(st.colorHex || "#111111");
          const pdfThickness = Math.max(0.75, st.width / pv.viewport.scale);
          for (let i = 1; i < st.pts.length; i++) {
            const [x1, y1] = pv.viewport.convertToPdfPoint(st.pts[i - 1][0], st.pts[i - 1][1]);
            const [x2, y2] = pv.viewport.convertToPdfPoint(st.pts[i][0], st.pts[i][1]);
            page.drawLine({
              start: { x: x1, y: y1 },
              end: { x: x2, y: y2 },
              thickness: pdfThickness,
              color: PDFLib.rgb(sr, sg, sb),
            });
          }
        }

        // 4. Placed items (signatures, stamps, images, free text boxes, highlights, redactions, rectangles)
        const imgs = new Map();
        for (const it of items) {
          const { viewport } = pageViews[it.pageIdx];
          const page = outPages[it.pageIdx];
          const l = it.el.offsetLeft;
          const t = it.el.offsetTop;
          const w = it.el.offsetWidth;
          const hh = it.el.offsetHeight;
          const [ax, ay] = viewport.convertToPdfPoint(l, t + hh);
          const [bx, by] = viewport.convertToPdfPoint(l + w, t);
          const x = Math.min(ax, bx);
          const y = Math.min(ay, by);
          const pw = Math.abs(bx - ax);
          const ph = Math.abs(by - ay);

          if (it.type === "img") {
            if (!imgs.has(it.png)) imgs.set(it.png, await outDoc.embedPng(it.png));
            page.drawImage(imgs.get(it.png), { x, y, width: pw, height: ph });
          } else if (it.type === "highlight") {
            const [hr, hg, hb] = hexToRgb01(it.colorHex || "#FFE600");
            page.drawRectangle({ x, y, width: pw, height: ph, color: PDFLib.rgb(hr, hg, hb), opacity: 0.35 });
          } else if (it.type === "redact") {
            const [rr, rg, rb] = hexToRgb01(it.colorHex || "#FFFFFF");
            page.drawRectangle({ x, y, width: pw, height: ph, color: PDFLib.rgb(rr, rg, rb) });
          } else if (it.type === "rect") {
            const [rr, rg, rb] = hexToRgb01(it.colorHex || "#111111");
            page.drawRectangle({
              x,
              y,
              width: pw,
              height: ph,
              borderColor: PDFLib.rgb(rr, rg, rb),
              borderWidth: Math.max(1, (it.strokeWidth || 2) / viewport.scale),
            });
          } else if (it.type === "text") {
            const rawText = winAnsi(it.input.value);
            if (!rawText.trim() && !it.bgWhite) continue;
            if (it.bgWhite) {
              page.drawRectangle({ x, y, width: pw, height: ph, color: PDFLib.rgb(1, 1, 1) });
            }
            const fnt = pickFont(it.fontFamily, it.bold);
            const size = Math.max(6, (it.fontPx || 14) / viewport.scale);
            const [cr, cg, cb] = hexToRgb01(it.colorHex || "#111111");
            const lines = rawText.split("\n");
            const lh = size * 1.22;
            lines.forEach((ln, idx) => {
              const ly = y + ph - size - 2 / viewport.scale - idx * lh;
              if (ly >= y - 2 && ln.trim()) {
                page.drawText(ln, { x: x + 3 / viewport.scale, y: ly, size, font: fnt, color: PDFLib.rgb(cr, cg, cb) });
              }
            });
          }
        }

        const out = await outDoc.save();
        const check = await pdfjsLib.getDocument({ data: out.slice() }).promise;
        await check.getPage(1);
        check.destroy();
        return out;
      } catch (e) {
        window.alert("This PDF could not be saved with your changes (" + ((e && e.message) || e) + "). The original is unchanged.");
        return null;
      }
    }

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving…";
      const out = await compilePdfBytes();
      if (!out) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save PDF";
        return;
      }
      close({ bytes: out, signed: hasAnySig() });
    });

    renderInspector();
    renderPages()
      .then(() => {
        if (!closed) overlayFields();
      })
      .catch((e) => {
        window.alert("This PDF could not be opened for editing (" + ((e && e.message) || e) + ").");
        close(null);
      });
  });
}

// ================================================================ 3. Full-Scale Rich Text / Word Editor & HTML->PDF Engine

export const TEXT_TEMPLATES = [
  {
    key: "blank",
    label: "Blank Document",
    title: "Untitled Document",
    html: "<h1>Document Title</h1><p>Start writing here…</p>",
  },
  {
    key: "purchase_agreement",
    label: "Wholesale Purchase & Sale Agreement",
    title: "Wholesale Purchase Agreement",
    html: `<h1>WHOLESALE PURCHASE &amp; SALE AGREEMENT</h1>
<p><strong>Date:</strong> ${today()}</p>
<p><strong>Seller:</strong> ________________________ &nbsp;&nbsp; <strong>Buyer:</strong> ________________________</p>
<hr>
<h2>1. Merchandise &amp; Pricing</h2>
<table>
  <tr><th>Lot / Description</th><th>Quantity</th><th>Condition</th><th>Unit Price</th><th>Total</th></tr>
  <tr><td>Manifested Wholesale Inventory</td><td>1 Lot</td><td>As Manifested</td><td>$0.00</td><td>$0.00</td></tr>
</table>
<h2>2. Payment &amp; Release Terms</h2>
<p>Payment is due via wire transfer or ACH prior to freight release unless otherwise agreed in writing. Title transfers upon cleared payment in full.</p>
<h2>3. Inspection &amp; Acceptance</h2>
<p>Buyer acknowledges wholesale/liquidation nature of goods and accepts lot per the attached manifest terms.</p>
<h2>4. Signatures</h2>
<p>Seller Signature: ____________________________ &nbsp;&nbsp; Date: ____________</p>
<p>Buyer Signature: _____________________________ &nbsp;&nbsp; Date: ____________</p>`,
  },
  {
    key: "nda",
    label: "Mutual Non-Disclosure Agreement (NDA)",
    title: "Mutual Non-Disclosure Agreement",
    html: `<h1>MUTUAL NON-DISCLOSURE &amp; NON-CIRCUMVENTION AGREEMENT</h1>
<p>This Agreement is entered into as of <strong>${today()}</strong> between <strong>Party A</strong> and <strong>Party B</strong>.</p>
<h2>1. Confidential Information</h2>
<p>Confidential Information includes supplier identities, manifests, pricing sheets, customer lists, warehouse locations, and proprietary deal terms disclosed between the parties.</p>
<h2>2. Non-Circumvention</h2>
<p>Neither party shall directly or indirectly contact, solicit, or circumvent any supplier, vendor, or buyer introduced by the other party for a period of twenty-four (24) months without prior written consent.</p>
<h2>3. Term &amp; Governing Law</h2>
<p>Obligations remain in force for two (2) years from the date of disclosure.</p>
<hr>
<p>Party A Signature: ____________________________ &nbsp;&nbsp; Date: ____________</p>
<p>Party B Signature: ____________________________ &nbsp;&nbsp; Date: ____________</p>`,
  },
  {
    key: "contractor",
    label: "Sales Rep / Contractor Agreement",
    title: "Independent Contractor Agreement",
    html: `<h1>INDEPENDENT CONTRACTOR &amp; COMMISSION AGREEMENT</h1>
<p><strong>Effective Date:</strong> ${today()}</p>
<h2>1. Scope of Services</h2>
<p>Contractor will source buyers/suppliers and broker wholesale inventory transactions in accordance with Company guidelines.</p>
<h2>2. Compensation &amp; Payouts</h2>
<ul>
  <li>Commission paid on net realized profit after product cost, freight, and approved adjustments.</li>
  <li>Payouts are issued after buyer funds clear in full.</li>
</ul>
<h2>3. Independent Contractor Status</h2>
<p>Contractor operates as an independent business entity and is responsible for all applicable taxes.</p>
<hr>
<p>Company Representative: _______________________ &nbsp;&nbsp; Date: ____________</p>
<p>Contractor Signature: _________________________ &nbsp;&nbsp; Date: ____________</p>`,
  },
  {
    key: "bill_of_sale",
    label: "Bill of Sale & Freight Release",
    title: "Bill of Sale",
    html: `<h1>BILL OF SALE &amp; FREIGHT RELEASE</h1>
<p><strong>Date:</strong> ${today()} &nbsp;&nbsp;|&nbsp;&nbsp; <strong>Reference / Invoice #:</strong> ______________</p>
<p>For value received, Seller hereby sells, transfers, and releases to Buyer the following inventory:</p>
<table>
  <tr><th>Description</th><th>Pallets / Cases</th><th>Pickup Location</th><th>Amount Paid</th></tr>
  <tr><td>Wholesale Merchandise</td><td>____ Pallets</td><td>Warehouse Dock</td><td>$__________</td></tr>
</table>
<blockquote>Carrier is authorized to pick up the pallets listed above upon presentation of BOL.</blockquote>
<p>Authorized Signature: _________________________ &nbsp;&nbsp; Date: ____________</p>`,
  },
];

export async function htmlToPdfBytes(htmlStr, title, PDFLib) {
  const pdfDoc = await PDFLib.PDFDocument.create();
  pdfDoc.setTitle(winAnsi(title || "Document"));
  const fonts = {
    reg: await pdfDoc.embedFont(PDFLib.StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(PDFLib.StandardFonts.HelveticaBold),
    ital: await pdfDoc.embedFont(PDFLib.StandardFonts.HelveticaOblique),
    serif: await pdfDoc.embedFont(PDFLib.StandardFonts.TimesRoman),
    mono: await pdfDoc.embedFont(PDFLib.StandardFonts.Courier),
  };

  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN_X = 56;
  const MARGIN_TOP = 56;
  const MARGIN_BOT = 54;
  const MAX_W = PAGE_W - MARGIN_X * 2;

  let page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN_TOP;

  function nextPage() {
    page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN_TOP;
  }

  function ensureSpace(need) {
    if (y - need < MARGIN_BOT) nextPage();
  }

  function wrapParagraph(text, font, size, maxWidth) {
    const clean = winAnsi(text).replace(/\s+/g, " ").trim();
    if (!clean) return [];
    const words = clean.split(" ");
    const lines = [];
    let cur = "";
    for (const w of words) {
      const cand = cur ? cur + " " + w : w;
      if (!cur || font.widthOfTextAtSize(cand, size) <= maxWidth) {
        cur = cand;
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function drawWrapped(text, opts) {
    const font = opts.font || fonts.reg;
    const size = opts.size || 11;
    const indent = opts.indent || 0;
    const color = opts.color || PDFLib.rgb(0.07, 0.09, 0.15);
    const align = opts.align || "left";
    const lh = size * 1.42;
    const avail = MAX_W - indent;
    const paras = String(text || "").split("\n");
    for (const p of paras) {
      const lines = wrapParagraph(p, font, size, avail);
      if (!lines.length) {
        y -= lh * 0.5;
        continue;
      }
      for (const ln of lines) {
        ensureSpace(lh);
        let dx = MARGIN_X + indent;
        const tw = font.widthOfTextAtSize(ln, size);
        if (align === "center") dx = MARGIN_X + indent + Math.max(0, (avail - tw) / 2);
        else if (align === "right") dx = MARGIN_X + MAX_W - tw;
        page.drawText(ln, { x: dx, y: y - size, size, font, color });
        y -= lh;
      }
    }
    y -= opts.after ?? 6;
  }

  if (typeof DOMParser === "undefined") {
    const plainBlocks = String(htmlStr || "")
      .replace(/<\/(h[1-6]|p|div|li|tr|blockquote|pre)>/gi, "\n")
      .replace(/<hr\s*\/?>/gi, "\n---\n")
      .replace(/<[^>]+>/g, " ");
    for (const blk of plainBlocks.split("\n")) {
      const t = blk.trim();
      if (!t) continue;
      if (t === "---") {
        ensureSpace(14);
        page.drawLine({ start: { x: MARGIN_X, y: y - 5 }, end: { x: PAGE_W - MARGIN_X, y: y - 5 }, thickness: 0.8, color: PDFLib.rgb(0.78, 0.82, 0.87) });
        y -= 14;
      } else {
        drawWrapped(t, { size: 11, after: 6 });
      }
    }
    return pdfDoc.save();
  }

  const parsed = new DOMParser().parseFromString("<div>" + (htmlStr || "") + "</div>", "text/html");
  const root = parsed.body.firstElementChild || parsed.body;

  async function renderNode(node) {
    if (node.nodeType === 3) {
      const t = (node.nodeValue || "").trim();
      if (t) drawWrapped(t, { size: 11 });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toUpperCase();
    const alignStyle = (node.style && node.style.textAlign) || "left";

    if (tag === "H1") {
      y -= 4;
      drawWrapped(node.textContent || "", { font: fonts.bold, size: 19, after: 8, align: alignStyle });
    } else if (tag === "H2") {
      y -= 4;
      drawWrapped(node.textContent || "", { font: fonts.bold, size: 14.5, after: 6, align: alignStyle });
    } else if (tag === "H3" || tag === "H4") {
      y -= 2;
      drawWrapped(node.textContent || "", { font: fonts.bold, size: 12.2, after: 5, align: alignStyle });
    } else if (tag === "BLOCKQUOTE") {
      const lines = wrapParagraph(node.textContent || "", fonts.ital, 11, MAX_W - 22);
      const boxH = Math.max(20, lines.length * 15.5 + 8);
      ensureSpace(boxH + 6);
      page.drawRectangle({ x: MARGIN_X, y: y - boxH, width: 3, height: boxH, color: PDFLib.rgb(0, 0.4, 1) });
      let cy = y - 13;
      for (const ln of lines) {
        page.drawText(ln, { x: MARGIN_X + 12, y: cy, size: 11, font: fonts.ital, color: PDFLib.rgb(0.2, 0.25, 0.33) });
        cy -= 15.5;
      }
      y -= boxH + 8;
    } else if (tag === "PRE") {
      const rawLines = winAnsi(node.textContent || "").split("\n");
      for (const rl of rawLines) {
        drawWrapped(rl || " ", { font: fonts.mono, size: 9.5, indent: 8, after: 1 });
      }
      y -= 6;
    } else if (tag === "HR") {
      ensureSpace(14);
      page.drawLine({
        start: { x: MARGIN_X, y: y - 5 },
        end: { x: PAGE_W - MARGIN_X, y: y - 5 },
        thickness: 0.8,
        color: PDFLib.rgb(0.78, 0.82, 0.87),
      });
      y -= 14;
    } else if (tag === "UL" || tag === "OL") {
      const lis = Array.from(node.children).filter((c) => c.tagName && c.tagName.toUpperCase() === "LI");
      lis.forEach((li, idx) => {
        const prefix = tag === "OL" ? idx + 1 + ". " : "* ";
        drawWrapped(prefix + (li.textContent || ""), { size: 11, indent: 14, after: 3 });
      });
      y -= 4;
    } else if (tag === "TABLE") {
      const trs = Array.from(node.querySelectorAll("tr"));
      if (!trs.length) return;
      const matrix = trs.map((tr) =>
        Array.from(tr.children).map((td) => ({
          isTh: td.tagName.toUpperCase() === "TH",
          text: (td.textContent || "").trim(),
        }))
      );
      const cols = Math.max(1, ...matrix.map((r) => r.length));
      const colW = MAX_W / cols;
      for (const row of matrix) {
        const cellLines = row.map((cell) => wrapParagraph(cell.text, cell.isTh ? fonts.bold : fonts.reg, 9.5, colW - 10));
        const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
        const rowH = maxLines * 13 + 9;
        ensureSpace(rowH + 4);
        const isHeader = row.some((c) => c.isTh);
        if (isHeader) {
          page.drawRectangle({ x: MARGIN_X, y: y - rowH, width: MAX_W, height: rowH, color: PDFLib.rgb(0.94, 0.96, 0.98) });
        }
        row.forEach((cell, ci) => {
          const cx = MARGIN_X + ci * colW;
          page.drawRectangle({
            x: cx,
            y: y - rowH,
            width: colW,
            height: rowH,
            borderColor: PDFLib.rgb(0.78, 0.82, 0.87),
            borderWidth: 0.7,
          });
          const fnt = cell.isTh ? fonts.bold : fonts.reg;
          cellLines[ci].forEach((ln, li) => {
            page.drawText(ln, { x: cx + 5, y: y - 13 - li * 13, size: 9.5, font: fnt, color: PDFLib.rgb(0.08, 0.1, 0.16) });
          });
        });
        y -= rowH;
      }
      y -= 10;
    } else if (tag === "IMG") {
      const src = node.getAttribute("src") || "";
      if (src.startsWith("data:image/png;base64,") || src.startsWith("data:image/jpeg;base64,")) {
        try {
          const emb = src.startsWith("data:image/png") ? await pdfDoc.embedPng(src) : await pdfDoc.embedJpg(src);
          const scale = Math.min(1, 220 / Math.max(1, emb.width), 90 / Math.max(1, emb.height));
          const dw = emb.width * scale;
          const dh = emb.height * scale;
          ensureSpace(dh + 10);
          page.drawImage(emb, { x: MARGIN_X, y: y - dh, width: dw, height: dh });
          y -= dh + 8;
        } catch {
          /* skip unreadable inline image */
        }
      }
    } else if (tag === "P" || tag === "DIV") {
      const imgs = node.querySelectorAll ? Array.from(node.querySelectorAll("img")) : [];
      const txt = (node.textContent || "").trim();
      const onlyBold = node.children.length === 1 && (node.children[0].tagName === "STRONG" || node.children[0].tagName === "B") && node.children[0].textContent.trim() === txt;
      if (txt) {
        drawWrapped(txt, { font: onlyBold ? fonts.bold : fonts.reg, size: 11, after: 7, align: alignStyle });
      }
      for (const im of imgs) await renderNode(im);
      if (!txt && !imgs.length) y -= 6;
    } else {
      for (const child of Array.from(node.childNodes)) {
        await renderNode(child);
      }
    }
  }

  for (const child of Array.from(root.childNodes)) {
    await renderNode(child);
  }

  const allPages = pdfDoc.getPages();
  if (allPages.length > 1) {
    allPages.forEach((pg, idx) => {
      const lbl = "Page " + (idx + 1) + " of " + allPages.length;
      const w = fonts.reg.widthOfTextAtSize(lbl, 8.5);
      pg.drawText(lbl, { x: (PAGE_W - w) / 2, y: 24, size: 8.5, font: fonts.reg, color: PDFLib.rgb(0.45, 0.5, 0.58) });
    });
  }

  return pdfDoc.save();
}

export function openTextEditor({
  title = "Untitled Document",
  html = "",
  PDFLib,
  getSignature,
  drawSignature,
}) {
  ensureStyle();
  return new Promise((resolve) => {
    let closed = false;
    let wideMode = false;
    let findOpen = false;

    const titleInp = h("input", { class: "dse-title-inp", type: "text", value: title, placeholder: "Document title" });
    const sheet = h("div", {
      class: "dse-rte-sheet",
      contenteditable: "true",
      spellcheck: "true",
    });
    sheet.innerHTML = html && html.trim() ? html : TEXT_TEMPLATES[0].html;

    const statsEl = h("span", { text: "0 words" });
    const saveBtn = h("button", { class: "dse-btn pri", text: "Save Document" });

    function exec(cmd, val = null) {
      sheet.focus();
      document.execCommand(cmd, false, val);
      updateStats();
    }

    function insertHtmlAtCaret(snippet) {
      sheet.focus();
      document.execCommand("insertHTML", false, snippet);
      updateStats();
    }

    const tplSelect = h(
      "select",
      {
        class: "dse-sel",
        onchange: (e) => {
          const tpl = TEXT_TEMPLATES.find((t) => t.key === e.target.value);
          e.target.value = "";
          if (!tpl) return;
          const plain = (sheet.textContent || "").trim();
          if (plain && plain !== "Document TitleStart writing here…" && !window.confirm("Replace current text with template '" + tpl.label + "'?")) return;
          sheet.innerHTML = tpl.html;
          if (!titleInp.value || titleInp.value === "Untitled Document") titleInp.value = tpl.title;
          updateStats();
        },
      },
      [h("option", { value: "", text: "Templates…" }), ...TEXT_TEMPLATES.map((t) => h("option", { value: t.key, text: t.label }))]
    );

    const imgPicker = h("input", {
      type: "file",
      accept: "image/*",
      style: { display: "none" },
      onchange: () => {
        const f = imgPicker.files && imgPicker.files[0];
        imgPicker.value = "";
        if (!f) return;
        const r = new FileReader();
        r.onload = () => insertHtmlAtCaret(`<p><img src="${String(r.result)}" alt="image" style="max-width:360px"></p>`);
        r.readAsDataURL(f);
      },
    });

    // Find & replace bar
    const findInp = h("input", { class: "dse-inp", type: "text", placeholder: "Find…", style: { width: "160px" } });
    const repInp = h("input", { class: "dse-inp", type: "text", placeholder: "Replace with…", style: { width: "160px" } });
    const findCount = h("span", { text: "", style: { fontSize: "12px", opacity: "0.75" } });
    const findBar = h("div", { class: "dse-subbar", style: { display: "none" } }, [
      h("strong", { text: "Find & Replace:" }),
      findInp,
      repInp,
      h("button", {
        class: "dse-btn",
        text: "Find",
        onclick: () => {
          const q = findInp.value;
          if (!q) return;
          const matches = (sheet.textContent || "").split(q).length - 1;
          findCount.textContent = matches + (matches === 1 ? " match" : " matches");
          if (window.find) window.find(q, false, false, true);
        },
      }),
      h("button", {
        class: "dse-btn",
        text: "Replace All",
        onclick: () => {
          const q = findInp.value;
          if (!q) return;
          const walker = document.createTreeWalker(sheet, 4);
          let count = 0;
          const nodes = [];
          while (walker.nextNode()) nodes.push(walker.currentNode);
          for (const n of nodes) {
            if (n.nodeValue && n.nodeValue.includes(q)) {
              const parts = n.nodeValue.split(q);
              count += parts.length - 1;
              n.nodeValue = parts.join(repInp.value);
            }
          }
          findCount.textContent = "Replaced " + count;
          updateStats();
        },
      }),
      findCount,
    ]);

    const formatRibbon = h("div", { class: "dse-subbar" }, [
      h("button", { class: "dse-btn", text: "↶", title: "Undo", onclick: () => exec("undo") }),
      h("button", { class: "dse-btn", text: "↷", title: "Redo", onclick: () => exec("redo") }),
      h(
        "select",
        {
          class: "dse-sel",
          onchange: (e) => {
            exec("formatBlock", e.target.value);
          },
        },
        [
          ["P", "Paragraph"],
          ["H1", "Heading 1"],
          ["H2", "Heading 2"],
          ["H3", "Heading 3"],
          ["BLOCKQUOTE", "Quote"],
          ["PRE", "Code / Mono"],
        ].map(([v, t]) => h("option", { value: v, text: t }))
      ),
      h(
        "select",
        {
          class: "dse-sel",
          onchange: (e) => exec("fontName", e.target.value),
        },
        [
          ["Helvetica, Arial, sans-serif", "Sans"],
          ["Georgia, 'Times New Roman', serif", "Serif"],
          ["Consolas, 'Courier New', monospace", "Mono"],
        ].map(([v, t]) => h("option", { value: v, text: t }))
      ),
      h(
        "select",
        {
          class: "dse-sel",
          onchange: (e) => exec("fontSize", e.target.value),
        },
        [
          ["2", "Small"],
          ["3", "Normal"],
          ["4", "Medium"],
          ["5", "Large"],
          ["6", "X-Large"],
        ].map(([v, t]) => {
          const o = h("option", { value: v, text: t });
          if (v === "3") o.selected = true;
          return o;
        })
      ),
      h("button", { class: "dse-btn", text: "B", style: { fontWeight: "700" }, title: "Bold", onclick: () => exec("bold") }),
      h("button", { class: "dse-btn", text: "I", style: { fontStyle: "italic" }, title: "Italic", onclick: () => exec("italic") }),
      h("button", { class: "dse-btn", text: "U", style: { textDecoration: "underline" }, title: "Underline", onclick: () => exec("underline") }),
      h("button", { class: "dse-btn", text: "S", style: { textDecoration: "line-through" }, title: "Strikethrough", onclick: () => exec("strikeThrough") }),
      h("input", { type: "color", value: "#0f172a", title: "Text color", onchange: (e) => exec("foreColor", e.target.value) }),
      h("input", { type: "color", value: "#fef08a", title: "Highlight color", onchange: (e) => exec("hiliteColor", e.target.value) }),
      h("div", { class: "dse-sep" }),
      h("button", { class: "dse-btn", text: "Left", onclick: () => exec("justifyLeft") }),
      h("button", { class: "dse-btn", text: "Center", onclick: () => exec("justifyCenter") }),
      h("button", { class: "dse-btn", text: "Right", onclick: () => exec("justifyRight") }),
      h("button", { class: "dse-btn", text: "• List", onclick: () => exec("insertUnorderedList") }),
      h("button", { class: "dse-btn", text: "1. List", onclick: () => exec("insertOrderedList") }),
      h("button", {
        class: "dse-btn",
        text: "☐ Check",
        onclick: () => insertHtmlAtCaret("<p>☐ </p>"),
      }),
      h("div", { class: "dse-sep" }),
      h("button", {
        class: "dse-btn",
        text: "+ Table",
        onclick: () => {
          const spec = window.prompt("Table size (rows x columns):", "3x3");
          if (!spec) return;
          const [rs, cs] = spec.toLowerCase().split("x").map((n) => Math.max(1, Math.min(12, parseInt(n.trim(), 10) || 3)));
          let tbl = "<table><thead><tr>";
          for (let c = 0; c < cs; c++) tbl += `<th>Column ${c + 1}</th>`;
          tbl += "</tr></thead><tbody>";
          for (let r = 1; r < rs; r++) {
            tbl += "<tr>";
            for (let c = 0; c < cs; c++) tbl += "<td>&nbsp;</td>";
            tbl += "</tr>";
          }
          tbl += "</tbody></table><p><br></p>";
          insertHtmlAtCaret(tbl);
        },
      }),
      h("button", { class: "dse-btn", text: "— Line", onclick: () => exec("insertHorizontalRule") }),
      h("button", {
        class: "dse-btn",
        text: "Link",
        onclick: () => {
          const u = window.prompt("Link URL:", "https://");
          if (u && u !== "https://") exec("createLink", u);
        },
      }),
      h("button", { class: "dse-btn", text: "+ Image", onclick: () => imgPicker.click() }),
      h("button", { class: "dse-btn", text: "+ Date", onclick: () => insertHtmlAtCaret(today()) }),
      h("button", {
        class: "dse-btn",
        text: "+ Sign",
        onclick: async () => {
          let png = getSignature ? await Promise.resolve(getSignature()).catch(() => null) : null;
          if (!png) {
            png = await openSignaturePad({ kind: "signature" });
            if (!png) return;
            if (drawSignature) {
              try {
                await drawSignature(png);
              } catch {
                /* ignore */
              }
            }
          }
          insertHtmlAtCaret(`<p><img src="${png}" alt="Signature" style="max-height:58px"></p>`);
        },
      }),
      h("button", {
        class: "dse-btn",
        text: "Find",
        onclick: () => {
          findOpen = !findOpen;
          findBar.style.display = findOpen ? "flex" : "none";
          if (findOpen) findInp.focus();
        },
      }),
      h("button", {
        class: "dse-btn",
        text: "Wide",
        onclick: (e) => {
          wideMode = !wideMode;
          sheet.classList.toggle("wide", wideMode);
          e.currentTarget.classList.toggle("on", wideMode);
        },
      }),
      imgPicker,
    ]);

    const topBar = h("div", { class: "dse-bar" }, [
      titleInp,
      tplSelect,
      h("button", {
        class: "dse-btn",
        text: "Word (.doc)",
        title: "Download Word-compatible document",
        onclick: () => {
          const docHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${titleInp.value || "Document"}</title></head><body>${sheet.innerHTML}</body></html>`;
          triggerDownload(new TextEncoder().encode(docHtml), (titleInp.value || "Document") + ".doc", "application/msword");
        },
      }),
      PDFLib
        ? h("button", {
            class: "dse-btn",
            text: "Export PDF",
            onclick: async () => {
              const pdfBytes = await htmlToPdfBytes(sheet.innerHTML, titleInp.value || "Document", PDFLib);
              triggerDownload(pdfBytes, (titleInp.value || "Document") + ".pdf", "application/pdf");
            },
          })
        : null,
      PDFLib
        ? h("button", {
            class: "dse-btn blue",
            text: "PDF & DocuSign",
            title: "Convert this document to a PDF and send for signature",
            onclick: async () => {
              const pdfBytes = await htmlToPdfBytes(sheet.innerHTML, titleInp.value || "Document", PDFLib);
              close({
                title: (titleInp.value || "Untitled Document").trim(),
                html: sheet.innerHTML,
                bytes: new TextEncoder().encode(sheet.innerHTML),
                pdfBytes,
                action: "docusign",
              });
            },
          })
        : null,
      h("button", { class: "dse-btn", text: "Cancel", onclick: () => close(null) }),
      saveBtn,
    ]);

    const wrap = h("div", { class: "dse-rte-wrap" }, [sheet]);
    const foot = h("div", { class: "dse-rte-foot" }, [
      statsEl,
      h("span", { text: "Encrypted versioned document · Export to PDF, Word, or DocuSign anytime" }),
    ]);

    const ov = h("div", { class: "dse-ov" }, [topBar, formatRibbon, findBar, wrap, foot]);
    themeVars(ov);
    document.body.appendChild(ov);

    function updateStats() {
      const txt = (sheet.textContent || "").trim();
      const words = txt ? txt.split(/\s+/).length : 0;
      const chars = txt.length;
      const pages = Math.max(1, Math.ceil(words / 420));
      statsEl.textContent = `${words} ${words === 1 ? "word" : "words"} · ${chars} characters · ~${pages} ${pages === 1 ? "page" : "pages"}`;
    }
    sheet.addEventListener("input", updateStats);
    // Toggle ☐ <-> ☑ when clicking a checklist line
    sheet.addEventListener("click", (e) => {
      const t = e.target;
      if (t && t.childNodes && t.childNodes.length === 1 && t.childNodes[0].nodeType === 3) {
        const v = t.childNodes[0].nodeValue || "";
        if (v.startsWith("☐ ")) t.childNodes[0].nodeValue = "☑ " + v.slice(2);
        else if (v.startsWith("☑ ")) t.childNodes[0].nodeValue = "☐ " + v.slice(2);
      }
    });
    updateStats();

    function close(v) {
      if (closed) return;
      closed = true;
      ov.remove();
      resolve(v);
    }

    saveBtn.onclick = () => {
      const cleanTitle = (titleInp.value || "Untitled Document").trim();
      const cleanHtml = sheet.innerHTML;
      close({
        title: cleanTitle,
        html: cleanHtml,
        bytes: new TextEncoder().encode(cleanHtml),
        action: "save",
      });
    };
  });
}

// ================================================================ 4. DocuSign Envelope Field Designer & Link Modal

const SIGNER_COLORS = ["#0066FF", "#059669", "#7C3AED", "#D97706", "#E11D48", "#0D9488"];

export function showSigningLinksModal({ title, recipients }) {
  ensureStyle();
  return new Promise((resolve) => {
    const rows = (recipients || []).map((r) => {
      const copyBtn = h("button", {
        class: "dse-btn blue",
        text: "Copy Link",
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(r.signing_url);
            copyBtn.textContent = "Copied!";
            setTimeout(() => {
              copyBtn.textContent = "Copy Link";
            }, 1800);
          } catch {
            window.prompt("Copy signing link:", r.signing_url);
          }
        },
      });
      return h(
        "div",
        {
          style: {
            border: "1px solid var(--dse-line)",
            borderRadius: "10px",
            padding: "10px 12px",
            marginBottom: "8px",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          },
        },
        [
          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, [
            h("div", {}, [
              h("strong", { text: r.name + " (" + (r.role || "Signer") + ")" }),
              r.email ? h("div", { text: r.email + (r.email_sent ? " · Email sent" : ""), style: { fontSize: "12px", opacity: "0.72" } }) : null,
            ]),
            copyBtn,
          ]),
          h("input", {
            class: "dse-inp",
            type: "text",
            readonly: "readonly",
            value: r.signing_url || "",
            onclick: (e) => e.target.select(),
          }),
        ]
      );
    });

    const mask = h("div", { class: "dse-mask" }, [
      h("div", { class: "dse-card" }, [
        h("h3", { text: "DocuSign Envelope Ready" }),
        h("p", {
          text: `"${title}" is live for signing. Copy any signer's direct link below to send over WhatsApp, text, or email — once all parties sign, the executed PDF and Certificate of Completion save to your Documents automatically.`,
        }),
        ...rows,
        h("div", { class: "dse-row" }, [
          h("button", {
            class: "dse-btn pri",
            text: "Done",
            onclick: () => {
              mask.remove();
              resolve();
            },
          }),
        ]),
      ]),
    ]);
    themeVars(mask);
    document.body.appendChild(mask);
  });
}

export async function openEnvelopeBuilder({ bytes, title, pdfjsLib, onSend }) {
  ensureStyle();
  const src = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
  const view = await pdfjsLib.getDocument({ data: src }).promise;

  return new Promise((resolve) => {
    let closed = false;
    let recSeq = 2;
    let fldSeq = 1;
    const recipients = [{ id: "r1", name: "", email: "", role: "Signer" }];
    let activeRecId = "r1";
    const envFields = []; // { id, recipient_id, page, x_pct, y_pct, w_pct, h_pct, kind, label, required, el }
    let selectedField = null;
    const pageLayers = []; // { pageNum, layer, width, height }

    const titleInp = h("input", { class: "dse-inp", type: "text", value: title || "Agreement" });
    const msgInp = h("textarea", { class: "dse-inp", rows: "2", placeholder: "Optional note to signers…" });
    const expInp = h("input", { class: "dse-inp", type: "date" });
    const emailChk = h("input", { type: "checkbox", checked: "checked" });
    emailChk.checked = true;

    const sendBtn = h("button", { class: "dse-btn blue", text: "Create & Send Signing Link" });
    const side = h("div", { class: "dse-side-r" });
    const scroll = h("div", { class: "dse-scroll" });

    const ov = h("div", { class: "dse-ov" }, [
      h("div", { class: "dse-bar" }, [
        h("div", { class: "dse-title", text: "Prepare for Signing · " + (title || "Document") }),
        h("button", { class: "dse-btn", text: "Cancel", onclick: () => close(null) }),
        sendBtn,
      ]),
      h("div", { class: "dse-body env-layout" }, [side, scroll]),
    ]);
    themeVars(ov);
    document.body.appendChild(ov);

    function close(v) {
      if (closed) return;
      closed = true;
      ov.remove();
      try {
        view.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    }

    function colorForRec(rid) {
      const idx = Math.max(0, recipients.findIndex((r) => r.id === rid));
      return SIGNER_COLORS[idx % SIGNER_COLORS.length];
    }

    function nameForRec(rid) {
      const idx = recipients.findIndex((r) => r.id === rid);
      const r = recipients[idx];
      return (r && r.name.trim()) || "Signer " + (idx + 1);
    }

    function currentVisiblePage() {
      const top = scroll.getBoundingClientRect().top + scroll.clientHeight / 3;
      let best = 0;
      pageLayers.forEach((p, i) => {
        if (p.wrap.getBoundingClientRect().top <= top) best = i;
      });
      return best;
    }

    function addField(kind) {
      const pi = currentVisiblePage();
      const pl = pageLayers[pi];
      if (!pl) return;
      const defaults = {
        signature: { w: 0.28, h: 0.065, label: "Signature" },
        initials: { w: 0.14, h: 0.055, label: "Initials" },
        name: { w: 0.26, h: 0.038, label: "Full Name" },
        date: { w: 0.18, h: 0.038, label: "Date Signed" },
        text: { w: 0.28, h: 0.038, label: "Text" },
        checkbox: { w: 0.038, h: 0.032, label: "Agree" },
      };
      const def = defaults[kind] || defaults.text;
      // Place in middle of currently visible area of page
      const sr = scroll.getBoundingClientRect();
      const lr = pl.layer.getBoundingClientRect();
      const midY = (Math.max(sr.top, lr.top) + Math.min(sr.bottom, lr.bottom)) / 2 - lr.top;
      const y_pct = Math.max(0.04, Math.min(0.92 - def.h, midY / pl.height - def.h / 2 + (envFields.length % 4) * 0.02));
      const x_pct = Math.max(0.06, Math.min(0.92 - def.w, 0.14 + (envFields.length % 3) * 0.08));

      const fld = {
        id: "f" + fldSeq++,
        recipient_id: activeRecId,
        page: pi + 1,
        x_pct,
        y_pct,
        w_pct: def.w,
        h_pct: def.h,
        kind,
        label: def.label,
        required: true,
        el: null,
      };
      mountFieldEl(fld, pl);
      envFields.push(fld);
      selectField(fld);
    }

    function mountFieldEl(fld, pl) {
      const el = h("div", { class: "dse-ef" });
      const badge = h("div", { class: "dse-ef-badge" });
      const txt = h("span");
      const del = h("div", { class: "dse-x", text: "×", title: "Remove field" });
      const rs = h("div", { class: "dse-rs", title: "Resize field" });
      del.style.display = "flex";
      rs.style.display = "flex";
      el.append(badge, txt, del, rs);
      fld.el = el;
      fld.badgeEl = badge;
      fld.txtEl = txt;
      syncFieldVisual(fld, pl);

      let drag = null;
      el.addEventListener("pointerdown", (e) => {
        if (e.target === del || e.target === rs) return;
        e.stopPropagation();
        selectField(fld);
        drag = { sx: e.clientX, sy: e.clientY, ox: fld.x_pct, oy: fld.y_pct };
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const dx = (e.clientX - drag.sx) / pl.width;
        const dy = (e.clientY - drag.sy) / pl.height;
        fld.x_pct = Math.max(0, Math.min(1 - fld.w_pct, drag.ox + dx));
        fld.y_pct = Math.max(0, Math.min(1 - fld.h_pct, drag.oy + dy));
        syncFieldVisual(fld, pl);
      });
      el.addEventListener("pointerup", () => {
        drag = null;
      });

      let rz = null;
      rs.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        selectField(fld);
        rz = { sx: e.clientX, sy: e.clientY, ow: fld.w_pct, oh: fld.h_pct };
        rs.setPointerCapture(e.pointerId);
      });
      rs.addEventListener("pointermove", (e) => {
        if (!rz) return;
        fld.w_pct = Math.max(0.025, Math.min(1 - fld.x_pct, rz.ow + (e.clientX - rz.sx) / pl.width));
        fld.h_pct = Math.max(0.02, Math.min(1 - fld.y_pct, rz.oh + (e.clientY - rz.sy) / pl.height));
        syncFieldVisual(fld, pl);
      });
      rs.addEventListener("pointerup", () => {
        rz = null;
      });

      del.addEventListener("click", (e) => {
        e.stopPropagation();
        el.remove();
        const i = envFields.indexOf(fld);
        if (i >= 0) envFields.splice(i, 1);
        if (selectedField === fld) selectField(null);
      });

      pl.layer.appendChild(el);
    }

    function syncFieldVisual(fld, pl) {
      const col = colorForRec(fld.recipient_id);
      Object.assign(fld.el.style, {
        left: fld.x_pct * 100 + "%",
        top: fld.y_pct * 100 + "%",
        width: fld.w_pct * 100 + "%",
        height: fld.h_pct * 100 + "%",
        borderColor: col,
        background: col + "22",
      });
      fld.badgeEl.style.background = col;
      fld.badgeEl.textContent = nameForRec(fld.recipient_id) + (fld.required ? " *" : "");
      fld.txtEl.textContent = fld.kind === "checkbox" ? "☑" : fld.label || fld.kind;
      if (pl) {
        /* keep reference clean */
      }
    }

    function refreshAllFieldVisuals() {
      for (const f of envFields) syncFieldVisual(f);
    }

    function selectField(f) {
      selectedField = f;
      for (const x of envFields) x.el.classList.toggle("on", x === f);
      renderSide();
    }

    function renderSide() {
      side.replaceChildren();

      // 1. Signers section
      const recCards = recipients.map((r, idx) => {
        const col = SIGNER_COLORS[idx % SIGNER_COLORS.length];
        const isAct = r.id === activeRecId;
        const nameI = h("input", {
          class: "dse-inp",
          type: "text",
          placeholder: "Full name (required)",
          value: r.name,
          oninput: (e) => {
            r.name = e.target.value;
            refreshAllFieldVisuals();
          },
        });
        const emailI = h("input", {
          class: "dse-inp",
          type: "email",
          placeholder: "Email (optional if copying link)",
          value: r.email,
          oninput: (e) => {
            r.email = e.target.value;
          },
        });
        const roleI = h("input", {
          class: "dse-inp",
          type: "text",
          placeholder: "Role (Buyer, Seller…)",
          value: r.role,
          oninput: (e) => {
            r.role = e.target.value;
          },
        });
        return h(
          "div",
          {
            class: "dse-pg-card" + (isAct ? " cur" : ""),
            style: { borderLeft: "4px solid " + col },
            onclick: () => {
              if (activeRecId !== r.id) {
                activeRecId = r.id;
                renderSide();
              }
            },
          },
          [
            h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, [
              h("strong", { text: "Signer " + (idx + 1) + (isAct ? " (Active)" : ""), style: { fontSize: "12.5px" } }),
              recipients.length > 1
                ? h("button", {
                    class: "dse-btn danger",
                    text: "Remove",
                    style: { padding: "2px 7px", fontSize: "11px" },
                    onclick: (e) => {
                      e.stopPropagation();
                      recipients.splice(idx, 1);
                      if (activeRecId === r.id) activeRecId = recipients[0].id;
                      for (const f of envFields) if (f.recipient_id === r.id) f.recipient_id = activeRecId;
                      refreshAllFieldVisuals();
                      renderSide();
                    },
                  })
                : null,
            ]),
            nameI,
            emailI,
            roleI,
          ]
        );
      });

      side.append(
        h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, [
          h("strong", { text: "1. Signers" }),
          h("button", {
            class: "dse-btn",
            text: "+ Add Signer",
            onclick: () => {
              const id = "r" + recSeq++;
              recipients.push({ id, name: "", email: "", role: "Signer" });
              activeRecId = id;
              renderSide();
            },
          }),
        ]),
        ...recCards,
        h("strong", { text: "2. Place Fields for " + nameForRec(activeRecId), style: { marginTop: "6px" } }),
        h("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" } }, [
          h("button", { class: "dse-btn", text: "+ Signature", onclick: () => addField("signature") }),
          h("button", { class: "dse-btn", text: "+ Initials", onclick: () => addField("initials") }),
          h("button", { class: "dse-btn", text: "+ Full Name", onclick: () => addField("name") }),
          h("button", { class: "dse-btn", text: "+ Date Signed", onclick: () => addField("date") }),
          h("button", { class: "dse-btn", text: "+ Text Box", onclick: () => addField("text") }),
          h("button", { class: "dse-btn", text: "+ Checkbox", onclick: () => addField("checkbox") }),
        ])
      );

      if (selectedField) {
        const sf = selectedField;
        const reqBox = h("input", {
          type: "checkbox",
          onchange: (e) => {
            sf.required = e.target.checked;
            syncFieldVisual(sf);
          },
        });
        reqBox.checked = sf.required;
        side.append(
          h("div", { class: "dse-pg-card cur", style: { marginTop: "6px" } }, [
            h("strong", { text: "Selected Field (" + sf.kind + ")", style: { fontSize: "12px" } }),
            h("label", { class: "dse-lbl" }, [
              "Field Label",
              h("input", {
                class: "dse-inp",
                type: "text",
                value: sf.label,
                oninput: (e) => {
                  sf.label = e.target.value;
                  syncFieldVisual(sf);
                },
              }),
            ]),
            h("label", { style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12.5px" } }, [reqBox, "Required field"]),
          ])
        );
      }

      side.append(
        h("strong", { text: "3. Envelope Settings", style: { marginTop: "6px" } }),
        h("label", { class: "dse-lbl" }, ["Envelope Title", titleInp]),
        h("label", { class: "dse-lbl" }, ["Note to Signers", msgInp]),
        h("label", { class: "dse-lbl" }, ["Expires On (optional)", expInp]),
        h("label", { style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12.5px" } }, [
          emailChk,
          "Email signing links automatically (when email set)",
        ])
      );
    }

    async function renderPages() {
      const width = Math.min(820, Math.max(540, scroll.clientWidth - 28));
      for (let i = 1; i <= view.numPages; i++) {
        const page = await view.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: width / base.width });
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const canvas = h("canvas", { class: "dse-bg-cv" });
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        const layer = h("div", { class: "dse-layer" });
        const wrap = h("div", { class: "dse-page" }, [canvas, layer]);
        wrap.style.width = vp.width + "px";
        wrap.style.height = vp.height + "px";
        scroll.appendChild(wrap);
        pageLayers.push({ pageNum: i, layer, wrap, width: vp.width, height: vp.height });
        await page.render({
          canvasContext: canvas.getContext("2d"),
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        }).promise;
        if (closed) return;
      }
    }

    sendBtn.onclick = async () => {
      for (const r of recipients) {
        if (!r.name.trim()) {
          window.alert("Please enter a name for every signer.");
          return;
        }
      }
      if (envFields.length === 0) {
        window.alert("Place at least one Signature or field onto the PDF before sending.");
        return;
      }
      sendBtn.disabled = true;
      sendBtn.textContent = "Creating Envelope…";
      try {
        const payload = {
          title: (titleInp.value || title || "Agreement").trim(),
          subject: "Please sign: " + (titleInp.value || title || "Agreement").trim(),
          message: msgInp.value.trim(),
          expires_on: expInp.value || "",
          send_email: emailChk.checked,
          recipients: recipients.map((r) => ({
            id: r.id,
            name: r.name.trim(),
            email: r.email.trim(),
            role: r.role.trim() || "Signer",
          })),
          fields: envFields.map((f) => ({
            id: f.id,
            recipient_id: f.recipient_id,
            page: f.page,
            x_pct: Number(f.x_pct.toFixed(4)),
            y_pct: Number(f.y_pct.toFixed(4)),
            w_pct: Number(f.w_pct.toFixed(4)),
            h_pct: Number(f.h_pct.toFixed(4)),
            kind: f.kind,
            label: f.label,
            required: f.required,
          })),
        };
        const created = await onSend(payload);
        close(created);
      } catch (e) {
        sendBtn.disabled = false;
        sendBtn.textContent = "Create & Send Signing Link";
        window.alert((e && e.message) || String(e));
      }
    };

    renderSide();
    renderPages().catch((e) => {
      window.alert("Could not load PDF for envelope designer: " + ((e && e.message) || e));
      close(null);
    });
  });
}

// ================================================================ 5. Shared Catalogue

export const DOC_CATEGORIES = [
  { key: "formation", label: "Formation" },
  { key: "tax", label: "Tax" },
  { key: "certificates", label: "Certificates" },
  { key: "licenses", label: "Licenses and insurance" },
  { key: "banking", label: "Banking" },
  { key: "contracts", label: "Contracts" },
  { key: "other", label: "Other" },
];

export const DOC_CHECKLIST = [
  { key: "articles", category: "formation", label: "Articles of organization", hint: "The state filing that created the company." },
  { key: "operating_agreement", category: "formation", label: "Operating agreement", hint: "Who owns what and how decisions are made." },
  { key: "annual_report", category: "formation", label: "Latest annual report", hint: "The yearly state filing that keeps the company in good standing." },
  { key: "ein_letter", category: "tax", label: "EIN letter from the IRS", hint: "The CP 575, or a 147C letter if the original is lost." },
  { key: "sales_tax_reg", category: "tax", label: "Sales tax registration", hint: "Your state seller's permit or registration certificate." },
  { key: "w9", category: "tax", label: "W-9", hint: "Suppliers and buyers ask for it. Fill it once and keep it ready." },
  { key: "tax_return", category: "tax", label: "Last year's tax return", hint: "Federal and state. Put the year in the title." },
  { key: "resale_cert", category: "certificates", label: "Resale certificate (CRT-61)", hint: "What suppliers keep on file so you buy for resale without sales tax." },
  { key: "business_license", category: "licenses", label: "Business license", hint: "City, county or state, if your area requires one." },
  { key: "insurance", category: "licenses", label: "Certificate of insurance", hint: "General liability. Landlords and warehouses often ask for it." },
  { key: "bank_letter", category: "banking", label: "Bank account letter", hint: "A bank letter or voided check for buyers who pay by wire or ACH." },
];

export function expiryState(expiresOn, now = new Date()) {
  if (!expiresOn) return { tone: null, text: "" };
  const [y, m, d] = expiresOn.split("-").map(Number);
  const due = new Date(y, m - 1, d);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((due - start) / 86400000);
  if (days < 0) return { tone: "danger", text: "Expired " + (-days === 1 ? "yesterday" : -days + " days ago") };
  if (days === 0) return { tone: "danger", text: "Expires today" };
  if (days <= 60) return { tone: "warning", text: "Expires in " + days + (days === 1 ? " day" : " days") };
  return { tone: null, text: "Renews " + due.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) };
}
