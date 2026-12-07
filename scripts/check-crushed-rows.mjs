/* global process, console */
// R-733: a row that puts words beside a group of worded buttons must be able to wrap.
//
// The fault this refuses: `<div class="flex justify-between">` holding a title and two or
// more buttons with words on them. The buttons cannot shrink, so in a narrow panel the
// title is crushed to "B..." and its status text wraps underneath the buttons
// (Payments & reconciliation, 2026-12-07).
//
// A row passes when
//   - it has `flex-wrap`, so the buttons drop under the title, and
//   - a `flex-1` title on it has a starting width (`basis-40` or `min-w-[..]`): without
//     one its starting width is zero and it is crushed before anything wraps,
// or it is a column, or it carries data-row-fits="why it can never be narrow".
//
// Run: node scripts/check-crushed-rows.mjs          exit 1 on any finding
//      node scripts/check-crushed-rows.mjs --fix    add flex-wrap / basis-40 where missing
import ts from "typescript";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "src");
const FIX = process.argv.includes("--fix");
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".tsx") && !/\.test\.tsx$|harness/.test(n)) files.push(p);
  }
})(ROOT);

// The string pieces that can end up in the element's className, static or inside an expression.
function classParts(el) {
  const a = (el.attributes?.properties ?? []).find((x) => ts.isJsxAttribute(x) && x.name.getText() === "className");
  const out = [];
  if (a?.initializer) (function grab(n) {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) out.push(n);
    ts.forEachChild(n, grab);
  })(a.initializer);
  return out;
}
const classText = (el) => classParts(el).map((n) => n.text).join(" ");
const hasAttr = (el, name) => (el.attributes?.properties ?? []).some((x) => ts.isJsxAttribute(x) && x.name.getText() === name);
const opening = (n) => ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
const has = (s, re) => s.split(/\s+/).some((t) => re.test(t));

// Direct JSX children, looking through fragments, `cond && <x/>`, ternaries and parentheses.
function directChildren(node) {
  const out = [];
  const push = (n) => {
    if (!n) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n);
    else if (ts.isJsxFragment(n)) n.children.forEach(push);
    else if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n)) push(n.expression);
    else if (ts.isBinaryExpression(n)) push(n.right);
    else if (ts.isConditionalExpression(n)) { push(n.whenTrue); push(n.whenFalse); }
    else if (ts.isJsxText(n) && n.text.trim()) out.push(n);
  };
  if (ts.isJsxElement(node)) node.children.forEach(push);
  return out;
}

const isButtonTag = (o) => { const t = o.tagName.getText(); return t === "button" || /(Button|Btn)$/.test(t); };
// `{busy ? <Loader/> : <Plus/>}` and `{open && <X/>}` are icons, not words.
function isIconOnly(e) {
  if (ts.isParenthesizedExpression(e)) return isIconOnly(e.expression);
  if (ts.isJsxSelfClosingElement(e)) return true;
  if (ts.isConditionalExpression(e)) return isIconOnly(e.whenTrue) && isIconOnly(e.whenFalse);
  if (ts.isBinaryExpression(e)) return isIconOnly(e.right);
  return false;
}
// A button with words on it. An icon-only button, or a one-character one (a stepper's − and +), is small enough to ignore.
function worded(n) {
  const o = opening(n);
  if (!o || !isButtonTag(o)) return false;
  if (hasAttr(o, "label")) return true;
  if (!ts.isJsxElement(n)) return o.tagName.getText() !== "button";
  return n.children.some((c) => (ts.isJsxText(c) && c.text.trim().length > 1) || (ts.isJsxExpression(c) && c.expression && !isIconOnly(c.expression)));
}
function hasWords(n) {
  if (ts.isJsxText(n)) return !!n.text.trim();
  let found = false;
  (function walk(x) {
    if (found) return;
    const o = opening(x);
    if (o && isButtonTag(o)) return;
    if (ts.isJsxText(x) ? x.text.trim() : (ts.isJsxExpression(x) && x.expression && !isIconOnly(x.expression) && !ts.isJsxElement(x.expression) && !ts.isJsxFragment(x.expression) && !ts.isBinaryExpression(x.expression) && !ts.isConditionalExpression(x.expression))) { found = true; return; }
    ts.forEachChild(x, walk);
  })(n);
  return found;
}

const findings = [];
let fixed = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const src = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const inserts = []; // [position, text]
  // Put `add` right after the first whole-word `token` in the element's className.
  const addAfter = (el, token, add) => {
    for (const p of classParts(el)) {
      const m = new RegExp(`(^|\\s)${token}(?=\\s|$)`).exec(p.text);
      if (!m) continue;
      const raw = p.getText();
      const at = raw.indexOf(p.text); // the literal's text inside its quotes or backticks
      if (at < 0) continue;           // escaped text: leave it for a hand fix
      inserts.push([p.getStart() + at + m.index + m[0].length, ` ${add}`]);
      return true;
    }
    return false;
  };
  (function visit(n) {
    if (ts.isJsxElement(n)) {
      const cls = classText(n.openingElement);
      const row = has(cls, /^(flex|inline-flex)$/) && !has(cls, /(^|:)flex-col$/) && !hasAttr(n.openingElement, "data-row-fits");
      if (row) {
        const wraps = has(cls, /(^|:)flex-wrap$/);
        const kids = directChildren(n);
        // Three or more worded buttons in a row are wider than a narrow panel by themselves,
        // so the group has to wrap too, and must not be held at full width by shrink-0.
        if (kids.filter(worded).length >= 3 && (!wraps || has(cls, /^(flex-)?shrink-0$/))) {
          if (FIX && !wraps && !has(cls, /^(flex-)?shrink-0$/) && addAfter(n.openingElement, has(cls, /^flex$/) ? "flex" : "inline-flex", "flex-wrap")) fixed++;
          else {
            const { line } = src.getLineAndCharacterOfPosition(n.getStart());
            findings.push(`${relative(join(ROOT, ".."), f).replace(/\\/g, "/")}:${line + 1}  (three or more buttons: needs flex-wrap and no shrink-0)`);
          }
          return ts.forEachChild(n, visit);
        }
        // A button group: a row whose own children are two or more worded buttons.
        const groups = kids.filter((k) => {
          const o = opening(k);
          if (!o || isButtonTag(o)) return false;
          const c = classText(o);
          return has(c, /^(flex|inline-flex)$/) && !has(c, /(^|:)flex-col$/) && directChildren(k).filter(worded).length >= 2;
        });
        const loose = kids.filter(worded).length;
        const titles = kids.filter((k) => !groups.includes(k) && !worded(k) && hasWords(k));
        const zero = titles.filter((k) => { const o = opening(k); if (!o) return false; const c = classText(o); return has(c, /^flex-1$/) && !has(c, /^(basis-|min-w-\[)/); });
        if (titles.length > 0 && (groups.length > 0 || loose >= 2) && (!wraps || zero.length > 0)) {
          let ok = FIX;
          if (FIX && !wraps) ok = addAfter(n.openingElement, has(cls, /^flex$/) ? "flex" : "inline-flex", "flex-wrap") && ok;
          if (FIX) for (const k of zero) ok = addAfter(opening(k), "flex-1", "basis-40") && ok;
          if (ok) fixed++;
          else {
            const { line } = src.getLineAndCharacterOfPosition(n.getStart());
            findings.push(`${relative(join(ROOT, ".."), f).replace(/\\/g, "/")}:${line + 1}${wraps ? "  (wraps, but its flex-1 title needs basis-40)" : ""}`);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  })(src);
  if (inserts.length) {
    let out = text;
    for (const [pos, add] of [...new Map(inserts.map((i) => [i[0], i])).values()].sort((a, b) => b[0] - a[0])) out = out.slice(0, pos) + add + out.slice(pos);
    writeFileSync(f, out);
  }
}

if (fixed) console.log(`fixed ${fixed} row(s)`);
if (findings.length) {
  console.log(findings.join("\n"));
  console.log(`\n${findings.length} row(s) put words beside two or more worded buttons and cannot wrap.`);
  console.log("Give the row flex-wrap so the buttons drop under the words (and a flex-1 title basis-40), or data-row-fits=\"why\" if it can never be narrow. --fix does it.");
  process.exit(1);
} else console.log("check-crushed-rows: ok");
