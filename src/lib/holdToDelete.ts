// System-wide Hold-to-Delete controller.
//
// Two rules keep this 120fps-smooth and reliable across every screen:
//   1. Never animate clip-path or layout properties. Progress uses a single GPU-composited
//      `transform: scaleX(...)` (or `scaleY(...)` on compact <=42px icon buttons) layer added
//      only while pressed/rewinding, so idle tables carry zero extra DOM nodes.
//   2. Track pointermove/pointerup on `window` with a 16px bounding-box tolerance (and 10px
//      scroll-drag cancel on touch), never `pointerleave` on a button that scales on :active.

export const HOLD_DELETE_MS = 650;

const DESTRUCTIVE_WORD_RE =
  /^\s*(delete|remove|drop|disapprove|discard|revoke|clear all|turn off|unpair|take off)\b/i;

const DESTRUCTIVE_HINT_RE =
  /\b(delete|remove|drop|disapprove|discard|revoke|take .* off|unpair|trash)\b/i;

const CONFIRM_BYPASS_RE =
  /\b(delete|deleted|remove|removed|drop|dropped|disapprove|discard|revoke|turn .* off|permanently|archive|take .* off|unpair)\b/i;

// Non-destructive buttons that happen to render a Trash2 icon (e.g. "Put back on the list",
// "Clean up removed lots"). If a button carries words, those words must read as destructive.
const SAFE_WORDS_RE =
  /^\s*(put back|restore|reopen|keep|cancel|undo|clean up)\b/i;

const PLAIN_DELETE_TEXT_RE =
  /^(delete(\s+(lot|lots|deal|quote|invoice|form|client|clients|supplier|loan|rule|category|template|invite|session|offer|note|record|booking|everywhere|account|pallets?|photo))?|remove(\s+(it|door|this room|logo|duplicate|booking|filing|link|qr code|bol|photo)|\s*\(\d+\))?|drop(\s+draft|\s*\(\d+\))?|disapprove(\s*\(\d+\))?|take off|yes,\s*remove)$/i;

let confirmedUntil = 0;

/** True during the synchronous click dispatch right after a full hold completes. */
export function isHeldDeleteActive(now = performance.now()): boolean {
  return now < confirmedUntil;
}

/** Pure predicate (exported for unit tests) deciding whether a button requires hold-to-confirm. */
export function isHoldDeleteTarget(btn: HTMLButtonElement): boolean {
  if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;
  if (btn.dataset.noHold === "true") return false;
  if (btn.dataset.holdDelete === "true") return true;

  const text = (btn.textContent || "").replace(/\s+/g, " ").trim();
  const label = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""}`.trim();

  if (text && SAFE_WORDS_RE.test(text)) return false;

  const hasTrashIcon = !!btn.querySelector("svg.lucide-trash-2, svg.lucide-trash, [data-hold-icon='trash']");
  if (hasTrashIcon) {
    if (!text) return true;
    return DESTRUCTIVE_WORD_RE.test(text) || DESTRUCTIVE_HINT_RE.test(text);
  }

  const isDangerStyled =
    btn.classList.contains("ui-btn-danger") ||
    btn.classList.contains("danger") ||
    btn.classList.contains("text-danger-ink") ||
    btn.classList.contains("hover:text-danger-ink") ||
    btn.dataset.danger === "true";

  if (isDangerStyled) {
    if (text) return DESTRUCTIVE_WORD_RE.test(text);
    if (label) return DESTRUCTIVE_HINT_RE.test(label);
  }

  if (text && PLAIN_DELETE_TEXT_RE.test(text)) {
    return true;
  }

  if ((!text || text === "×" || text === "✕") && label && /^(delete|remove|drop)\b/i.test(label)) {
    return true;
  }

  return false;
}

/** Testable helper deciding whether a native confirm() prompt is satisfied by a completed hold. */
export function shouldBypassConfirmOnHold(message: string, now = performance.now()): boolean {
  if (now >= confirmedUntil) return false;
  return CONFIRM_BYPASS_RE.test(String(message || ""));
}

/** For unit tests only. */
export function __markHoldConfirmedForTest(ms = 500): void {
  confirmedUntil = performance.now() + ms;
}

function showHoldHint(btn: HTMLElement): void {
  const existing = document.querySelector(".ec-hold-tip");
  if (existing) existing.remove();

  const rect = btn.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const tip = document.createElement("div");
  tip.className = "ec-hold-tip";
  tip.setAttribute("role", "status");
  tip.textContent = "Hold to confirm";
  document.body.appendChild(tip);

  const tipRect = tip.getBoundingClientRect();
  const pad = 8;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));
  const above = rect.top - tipRect.height - 7;
  const top = above >= pad ? above : Math.min(window.innerHeight - tipRect.height - pad, rect.bottom + 7);

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;

  window.setTimeout(() => {
    tip.classList.add("out");
    window.setTimeout(() => tip.remove(), 160);
  }, 780);
}

export function installHoldToDelete(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};

  const allowedClicks = new WeakSet<HTMLButtonElement>();
  const origConfirm = window.confirm.bind(window);

  window.confirm = ((message?: string): boolean => {
    if (shouldBypassConfirmOnHold(message || "")) return true;
    return origConfirm(message);
  }) as typeof window.confirm;

  let activeBtn: HTMLButtonElement | null = null;
  let activeBar: HTMLSpanElement | null = null;
  let addedRel = false;
  let vertical = false;
  let timer = 0;
  let startedAt = 0;
  let startX = 0;
  let startY = 0;
  let pointerType = "";
  let keyHeld = false;

  const cleanupBar = (btn: HTMLButtonElement, bar: HTMLSpanElement, rel: boolean, immediate: boolean) => {
    if (immediate) {
      bar.remove();
      if (rel) btn.classList.remove("ec-hold-rel");
      return;
    }
    bar.style.transition = "transform 155ms cubic-bezier(.23, 1, .32, 1), opacity 155ms ease";
    bar.style.transform = vertical ? "scaleY(0)" : "scaleX(0)";
    bar.style.opacity = "0";
    window.setTimeout(() => {
      bar.remove();
      if (rel && !btn.querySelector(".ec-hold-bar")) btn.classList.remove("ec-hold-rel");
    }, 170);
  };

  const cancelHold = (showHintIfQuick: boolean) => {
    if (!activeBtn) return;
    window.clearTimeout(timer);
    const btn = activeBtn;
    const bar = activeBar;
    const rel = addedRel;
    const elapsed = performance.now() - startedAt;

    activeBtn = null;
    activeBar = null;
    addedRel = false;
    keyHeld = false;

    btn.classList.remove("ec-holding");
    if (bar) cleanupBar(btn, bar, rel, false);

    if (showHintIfQuick && elapsed < 250) {
      btn.classList.remove("ec-hold-nudge");
      void btn.offsetWidth;
      btn.classList.add("ec-hold-nudge");
      showHoldHint(btn);
    }
  };

  const finishHold = () => {
    if (!activeBtn) return;
    const btn = activeBtn;
    const bar = activeBar;
    const rel = addedRel;

    activeBtn = null;
    activeBar = null;
    addedRel = false;
    keyHeld = false;

    btn.classList.remove("ec-holding");
    if (bar) cleanupBar(btn, bar, rel, true);

    if (!btn.isConnected || btn.disabled) return;
    allowedClicks.add(btn);
    confirmedUntil = performance.now() + 600;
    try {
      btn.click();
    } finally {
      window.setTimeout(() => allowedClicks.delete(btn), 0);
    }
  };

  const beginHold = (btn: HTMLButtonElement, x: number, y: number, pType: string, fromKey: boolean) => {
    if (activeBtn) cancelHold(false);

    const rect = btn.getBoundingClientRect();
    vertical = rect.width > 0 && rect.width <= 42 && rect.height <= 42;
    const pos = window.getComputedStyle(btn).position;
    addedRel = pos === "static";
    if (addedRel) btn.classList.add("ec-hold-rel");
    btn.classList.remove("ec-hold-nudge");
    btn.classList.add("ec-holding");

    const bar = document.createElement("span");
    bar.className = vertical ? "ec-hold-bar ec-hold-bar-v" : "ec-hold-bar";
    bar.setAttribute("aria-hidden", "true");
    bar.style.transform = vertical ? "scaleY(0)" : "scaleX(0)";
    btn.appendChild(bar);

    activeBtn = btn;
    activeBar = bar;
    startedAt = performance.now();
    startX = x;
    startY = y;
    pointerType = pType;
    keyHeld = fromKey;

    // Force initial transform commit on this single isolated span, then hand off to GPU compositor.
    void bar.getBoundingClientRect();
    bar.style.transition = `transform ${HOLD_DELETE_MS}ms linear`;
    bar.style.transform = vertical ? "scaleY(1)" : "scaleX(1)";

    timer = window.setTimeout(finishHold, HOLD_DELETE_MS);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const target = (e.target as Element | null)?.closest?.("button") as HTMLButtonElement | null;
    if (!target || !isHoldDeleteTarget(target)) return;
    beginHold(target, e.clientX, e.clientY, e.pointerType, false);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeBtn || keyHeld) return;
    if (pointerType === "touch") {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
        cancelHold(false);
        return;
      }
    }
    const r = activeBtn.getBoundingClientRect();
    const tol = 16;
    if (
      e.clientX < r.left - tol ||
      e.clientX > r.right + tol ||
      e.clientY < r.top - tol ||
      e.clientY > r.bottom + tol
    ) {
      cancelHold(false);
    }
  };

  const onPointerUp = () => {
    if (activeBtn && !keyHeld) cancelHold(true);
  };

  const onPointerCancel = () => {
    if (activeBtn && !keyHeld) cancelHold(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = (e.target as Element | null)?.closest?.("button") as HTMLButtonElement | null;
    if (!target || !isHoldDeleteTarget(target)) return;
    e.preventDefault();
    if (e.repeat) return;
    beginHold(target, 0, 0, "key", true);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (!activeBtn || !keyHeld) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      cancelHold(true);
    }
  };

  const onClickCapture = (e: MouseEvent) => {
    const target = (e.target as Element | null)?.closest?.("button") as HTMLButtonElement | null;
    if (!target || !isHoldDeleteTarget(target)) return;
    if (allowedClicks.has(target)) {
      allowedClicks.delete(target);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };

  const onBlur = () => cancelHold(false);

  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerCancel, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("keyup", onKeyUp, true);
  document.addEventListener("click", onClickCapture, true);
  window.addEventListener("blur", onBlur);

  return () => {
    cancelHold(false);
    window.confirm = origConfirm;
    document.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerCancel, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
    document.removeEventListener("click", onClickCapture, true);
    window.removeEventListener("blur", onBlur);
  };
}
