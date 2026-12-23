import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { gazeOffset, gazeReach } from "../../lib/companionGaze";
import "./companionAnimations.css";

export type CompanionMood =
  | "idle"
  | "nudge"
  | "listening"
  | "thinking"
  | "working"
  | "speaking"
  | "celebrate"
  | "sleeping"
  | "dance";

export interface CompanionAvatarProps {
  mood: CompanionMood;
  size?: number;
  badgeCount?: number;
  urgent?: boolean;
  statusLabel?: string;
  interactive?: boolean;
  /** R-782: whether the eyes follow the mouse. By default the same as `interactive`. */
  gaze?: boolean;
  /** Enable pointer-stroke petting & tap-to-dance interactions on this avatar. */
  pettable?: boolean;
  onPetChange?: (petting: boolean) => void;
  onDance?: () => void;
  onClick?: () => void;
  className?: string;
  title?: string;
}

const BLINKABLE_MOODS: ReadonlySet<CompanionMood> = new Set([
  "idle",
  "nudge",
  "listening",
  "thinking",
  "working",
]);

const TRACKABLE_MOODS: ReadonlySet<CompanionMood> = new Set([
  "idle",
  "nudge",
  "listening",
  "thinking",
  "working",
]);

const MOOD_DEFAULT_LABELS: Record<CompanionMood, string> = {
  idle: "Eclipse",
  nudge: "Eclipse has an update",
  listening: "Eclipse is listening",
  thinking: "Eclipse is thinking",
  working: "Eclipse is working",
  speaking: "Eclipse is speaking",
  celebrate: "Eclipse completed an action",
  sleeping: "Eclipse is resting",
  dance: "Eclipse is dancing",
};

/**
 * Ecliptr Muse / Dot — Self-contained living astronomical eclipse companion character.
 * Adapts automatically to Ecliptr R-583 light, dark, mono, colored accent, and calm tokens.
 */
export function CompanionAvatar({
  mood,
  size = 52,
  badgeCount,
  urgent = false,
  statusLabel,
  interactive = true,
  gaze,
  pettable = false,
  onPetChange,
  onDance,
  onClick,
  className,
  title,
}: CompanionAvatarProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pointerActiveRef = useRef<boolean>(false);
  const cachedRectRef = useRef<{ cx: number; cy: number; ts: number } | null>(null);
  const strokesRef = useRef<{ t: number; d: number }[]>([]);
  const tapsRef = useRef<number[]>([]);
  const lastPtrRef = useRef<{ x: number; y: number; id: number } | null>(null);
  const petTimerRef = useRef<number | undefined>(undefined);
  const danceTimerRef = useRef<number | undefined>(undefined);
  const lastDanceNotifyRef = useRef<number>(0);
  const isPettingRef = useRef<boolean>(false);
  const onPetChangeRef = useRef(onPetChange);
  onPetChangeRef.current = onPetChange;
  const onDanceRef = useRef(onDance);
  onDanceRef.current = onDance;

  const [isPetting, setIsPetting] = useState<boolean>(false);
  const [isDancing, setIsDancing] = useState<boolean>(false);
  const [blinking, setBlinking] = useState<boolean>(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    const calm = document.documentElement?.classList.contains("calm") ?? false;
    return mq || calm;
  });
  const [pillSide, setPillSide] = useState<"left" | "right">("left");

  // Unique SVG <defs> IDs per mounted character instance (safe across multiple mounts)
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const orbGradId = `eca-orb-${rawId}`;
  const rimGradId = `eca-rim-${rawId}`;
  const coronaGradId = `eca-corona-${rawId}`;
  const auraGradId = `eca-aura-${rawId}`;
  const specGradId = `eca-spec-${rawId}`;

  // Observe prefers-reduced-motion and html.calm toggles live
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const syncCalm = () => {
      const mq = mql?.matches ?? false;
      const calm = document.documentElement.classList.contains("calm");
      setReducedMotion(mq || calm);
    };
    syncCalm();

    if (mql?.addEventListener) {
      mql.addEventListener("change", syncCalm);
    }
    const observer = new MutationObserver(syncCalm);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      if (mql?.removeEventListener) {
        mql.removeEventListener("change", syncCalm);
      }
      observer.disconnect();
    };
  }, []);

  const effectiveMood: CompanionMood =
    mood === "thinking"
      ? "thinking"
      : isDancing || mood === "dance"
        ? "dance"
        : mood;

  const setPettingState = useCallback((next: boolean) => {
    if (isPettingRef.current !== next) {
      isPettingRef.current = next;
      setIsPetting(next);
      onPetChangeRef.current?.(next);
    }
  }, []);

  const activateDance = useCallback(() => {
    setIsDancing(true);
    if (danceTimerRef.current !== undefined) {
      window.clearTimeout(danceTimerRef.current);
    }
    danceTimerRef.current = window.setTimeout(() => {
      danceTimerRef.current = undefined;
      setIsDancing(false);
    }, 4200);
    const now = performance.now();
    if (now - lastDanceNotifyRef.current >= 300) {
      lastDanceNotifyRef.current = now;
      onDanceRef.current?.();
    }
  }, []);

  useEffect(() => {
    if (!pettable) {
      strokesRef.current = [];
      tapsRef.current = [];
      lastPtrRef.current = null;
      if (petTimerRef.current !== undefined) {
        window.clearTimeout(petTimerRef.current);
        petTimerRef.current = undefined;
      }
      if (danceTimerRef.current !== undefined) {
        window.clearTimeout(danceTimerRef.current);
        danceTimerRef.current = undefined;
      }
      setPettingState(false);
      setIsDancing(false);
    }
  }, [pettable, setPettingState]);

  useEffect(() => {
    return () => {
      if (petTimerRef.current !== undefined) window.clearTimeout(petTimerRef.current);
      if (danceTimerRef.current !== undefined) window.clearTimeout(danceTimerRef.current);
    };
  }, []);

  const handlePetPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pettable) return;
    lastPtrRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };

  const handlePetPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pettable) return;
    lastPtrRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    const now = performance.now();
    tapsRef.current = tapsRef.current.filter((t) => now - t <= 1400);
    tapsRef.current.push(now);
    if (tapsRef.current.length >= 3) {
      tapsRef.current = [];
      activateDance();
    }
  };

  const handlePetPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pettable) return;
    const prev = lastPtrRef.current;
    if (!prev || prev.id !== e.pointerId) {
      lastPtrRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      return;
    }
    const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    lastPtrRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (dist < 0.5 || dist > 100) return;

    const now = performance.now();
    const recent = strokesRef.current.filter((s) => now - s.t <= 1400);
    recent.push({ t: now, d: dist });
    strokesRef.current = recent;

    const total = recent.reduce((sum, s) => sum + s.d, 0);
    if (total > 12) {
      setPettingState(true);
      if (petTimerRef.current !== undefined) {
        window.clearTimeout(petTimerRef.current);
      }
      petTimerRef.current = window.setTimeout(() => {
        petTimerRef.current = undefined;
        setPettingState(false);
      }, 450);
    }
    if (total >= 75) {
      activateDance();
    }
  };

  const handlePetPointerLeave = () => {
    lastPtrRef.current = null;
  };

  // Keep speech micro-pill inside viewport horizontally regardless of corner placement
  const updatePillSide = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPillSide(rect.left < 180 ? "right" : "left");
  }, []);

  useEffect(() => {
    if (!statusLabel) return;
    updatePillSide();
  }, [statusLabel, effectiveMood, updatePillSide]);

  // Natural randomized single / occasional double eye blinks every 3.5s - 7.0s
  useEffect(() => {
    if (reducedMotion || !BLINKABLE_MOODS.has(effectiveMood)) {
      setBlinking(false);
      return;
    }

    let outerTimer: number | undefined;
    let t1: number | undefined;
    let t2: number | undefined;
    let t3: number | undefined;
    let cancelled = false;

    const scheduleNextBlink = () => {
      const delay = 3500 + Math.random() * 3500;
      outerTimer = window.setTimeout(() => {
        if (cancelled) return;
        setBlinking(true);
        const isDouble = Math.random() < 0.26;
        t1 = window.setTimeout(() => {
          if (cancelled) return;
          setBlinking(false);
          if (isDouble) {
            t2 = window.setTimeout(() => {
              if (cancelled) return;
              setBlinking(true);
              t3 = window.setTimeout(() => {
                if (cancelled) return;
                setBlinking(false);
                scheduleNextBlink();
              }, 125);
            }, 105);
          } else {
            scheduleNextBlink();
          }
        }, 135);
      }, delay);
    };

    scheduleNextBlink();

    return () => {
      cancelled = true;
      if (outerTimer !== undefined) window.clearTimeout(outerTimer);
      if (t1 !== undefined) window.clearTimeout(t1);
      if (t2 !== undefined) window.clearTimeout(t2);
      if (t3 !== undefined) window.clearTimeout(t3);
    };
  }, [effectiveMood, reducedMotion]);

  // Mouse proximity eye tracking + gentle autonomous curious micro-glances in idle
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const setGaze = (gx: number, gy: number) => {
      el.style.setProperty("--eca-gx", `${gx.toFixed(2)}px`);
      el.style.setProperty("--eca-gy", `${gy.toFixed(2)}px`);
    };

    if (!(gaze ?? interactive) || reducedMotion || !TRACKABLE_MOODS.has(effectiveMood)) {
      pointerActiveRef.current = false;
      setGaze(0, 0);
      return;
    }

    // R-771: the eyes follow the mouse anywhere in the window. R-782: they keep moving all the
    // way across a big screen (`gazeOffset`), travel further, and look at the box being typed in.
    const MAX_GX = effectiveMood === "nudge" ? 3.0 : 5.0;
    const MAX_GY = effectiveMood === "nudge" ? 2.3 : 3.8;

    const invalidateRect = () => {
      cachedRectRef.current = null;
    };

    const lookAt = (x: number, y: number) => {
      const now = performance.now();
      let cached = cachedRectRef.current;
      if (!cached || now - cached.ts > 250) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return;
        cached = { cx: r.left + r.width * 0.5, cy: r.top + r.height * 0.5, ts: now };
        cachedRectRef.current = cached;
      }

      pointerActiveRef.current = true;
      const g = gazeOffset(
        x - cached.cx,
        y - cached.cy,
        gazeReach(window.innerWidth, window.innerHeight),
        MAX_GX,
        MAX_GY
      );
      setGaze(g.gx, g.gy);
    };

    // R-783: a right-click "Ask Eclipse" sends the eyes to the thing clicked and holds them
    // there a moment, so the mouse moving to the menu does not pull them off it.
    let holdUntil = 0;
    const onPointerMove = (e: PointerEvent) => {
      if (performance.now() < holdUntil) return;
      lookAt(e.clientX, e.clientY);
    };
    const onLook = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number }>).detail;
      if (!d) return;
      holdUntil = performance.now() + 1800;
      lookAt(d.x, d.y);
    };

    // While he types, the eyes go to the box he is typing in.
    const onKeyDown = () => {
      const a = document.activeElement;
      if (!(a instanceof HTMLElement)) return;
      if (!(a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a.isContentEditable)) return;
      const r = a.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      lookAt(r.left + Math.min(r.width * 0.5, 160), r.top + r.height * 0.5);
    };

    const onWindowBlur = () => {
      pointerActiveRef.current = false;
      setGaze(0, 0);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("keydown", onKeyDown, { passive: true });
    window.addEventListener("eclipse-look", onLook);
    window.addEventListener("resize", invalidateRect, { passive: true });
    window.addEventListener("scroll", invalidateRect, { passive: true, capture: true });
    window.addEventListener("blur", onWindowBlur);

    // Subtle curious micro-glances when idle and cursor isn't nearby
    let glanceTimer: number | undefined;
    let glanceResetTimer: number | undefined;
    let cancelled = false;

    const scheduleCuriousGlance = () => {
      if (effectiveMood !== "idle") return;
      const wait = 4400 + Math.random() * 4200;
      glanceTimer = window.setTimeout(() => {
        if (cancelled) return;
        if (!pointerActiveRef.current) {
          const angle = (Math.random() - 0.5) * Math.PI * 1.3;
          const mag = 0.9 + Math.random() * 1.1;
          setGaze(Math.cos(angle) * mag * 1.25, Math.sin(angle) * mag * 0.85 - 0.25);
          glanceResetTimer = window.setTimeout(() => {
            if (!cancelled && !pointerActiveRef.current) {
              setGaze(0, 0);
            }
          }, 950 + Math.random() * 750);
        }
        scheduleCuriousGlance();
      }, wait);
    };

    scheduleCuriousGlance();

    return () => {
      cancelled = true;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("eclipse-look", onLook);
      window.removeEventListener("resize", invalidateRect);
      window.removeEventListener("scroll", invalidateRect, true);
      window.removeEventListener("blur", onWindowBlur);
      if (glanceTimer !== undefined) window.clearTimeout(glanceTimer);
      if (glanceResetTimer !== undefined) window.clearTimeout(glanceResetTimer);
      setGaze(0, 0);
    };
  }, [interactive, gaze, effectiveMood, reducedMotion]);

  const isClickable = Boolean(onClick) && interactive !== false;
  const showBadge = typeof badgeCount === "number" && badgeCount > 0;
  const formattedBadge = showBadge
    ? badgeCount > 99
      ? "99+"
      : String(Math.floor(badgeCount))
    : null;
  const trimmedStatus = statusLabel?.trim() ?? "";
  const ariaLabel =
    title ||
    (trimmedStatus
      ? `${MOOD_DEFAULT_LABELS[effectiveMood]}: ${trimmedStatus}`
      : showBadge
        ? `${MOOD_DEFAULT_LABELS[effectiveMood]} (${formattedBadge} notifications)`
        : MOOD_DEFAULT_LABELS[effectiveMood]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isClickable || !onClick) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  const rootClasses = ["eca-root", className].filter(Boolean).join(" ");

  return (
    <div
      ref={rootRef}
      className={rootClasses}
      style={{ width: `${size}px`, height: `${size}px` }}
      data-mood={effectiveMood}
      data-pettable={pettable ? "true" : "false"}
      data-petting={isPetting ? "true" : "false"}
      data-blinking={blinking ? "true" : "false"}
      data-clickable={isClickable ? "true" : "false"}
      data-compact={size < 38 ? "true" : "false"}
      data-pill-side={pillSide}
      role={isClickable ? "button" : "img"}
      tabIndex={isClickable ? 0 : undefined}
      aria-label={ariaLabel}
      title={title}
      onMouseEnter={trimmedStatus ? updatePillSide : undefined}
      onPointerEnter={pettable ? handlePetPointerEnter : undefined}
      onPointerDown={pettable ? handlePetPointerDown : undefined}
      onPointerMove={pettable ? handlePetPointerMove : undefined}
      onPointerLeave={pettable ? handlePetPointerLeave : undefined}
      onPointerCancel={pettable ? handlePetPointerLeave : undefined}
      onClick={isClickable ? onClick : undefined}
      onKeyDown={isClickable ? handleKeyDown : undefined}
    >
      <svg
        className="eca-svg"
        viewBox="0 0 80 80"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          {/* Dimensional 3D umbral sphere shading */}
          <radialGradient id={orbGradId} cx="34%" cy="27%" r="72%">
            <stop offset="0%" stopColor="var(--eca-orb-hi)" />
            <stop offset="52%" stopColor="var(--eca-orb-mid)" />
            <stop offset="100%" stopColor="var(--eca-orb-lo)" />
          </radialGradient>

          {/* Studio bevel rim light */}
          <linearGradient id={rimGradId} x1="18%" y1="6%" x2="82%" y2="94%">
            <stop offset="0%" stopColor="var(--eca-orb-rim-top)" />
            <stop offset="50%" stopColor="rgba(255, 255, 255, 0.03)" />
            <stop offset="100%" stopColor="var(--eca-orb-rim-bot)" />
          </linearGradient>

          {/* Astronomical total-eclipse corona halo ring */}
          <linearGradient id={coronaGradId} x1="8%" y1="10%" x2="92%" y2="90%">
            <stop offset="0%" stopColor="var(--eca-corona-a)" />
            <stop offset="45%" stopColor="var(--eca-corona-b)" />
            <stop offset="100%" stopColor="var(--eca-corona-c)" />
          </linearGradient>

          {/* Soft ambient eclipse corona glow */}
          <radialGradient id={auraGradId} cx="50%" cy="50%" r="50%">
            <stop offset="52%" stopColor="var(--eca-aura-color)" />
            <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
          </radialGradient>

          {/* Top-left glass specular crescent */}
          <linearGradient id={specGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="rgba(255, 255, 255, 0.24)" />
            <stop offset="100%" stopColor="rgba(255, 255, 255, 0)" />
          </linearGradient>
        </defs>

        {/* Ground levitation shadow */}
        <ellipse className="eca-shadow" cx="40" cy="72.5" rx="14.5" ry="2.9" />

        {/* Concentric listening aura waves ("listening" mood) */}
        <g className="eca-listen-rings">
          <circle className="eca-listen-ring eca-listen-ring-1" cx="40" cy="38.5" r="27" />
          <circle className="eca-listen-ring eca-listen-ring-2" cx="40" cy="38.5" r="27" />
        </g>

        {/* Floating character physics group */}
        <g className="eca-float">
          <g className="eca-body-motion">
            {/* Ambient corona aura */}
            <circle className="eca-aura" cx="40" cy="38.5" r="34" fill={`url(#${auraGradId})`} />

            {/* Warm attention pulse rings ("nudge" mood) */}
            <g className="eca-nudge-rings">
              <circle className="eca-nudge-ring eca-nudge-ring-1" cx="40" cy="38.5" r="26.8" />
              <circle className="eca-nudge-ring eca-nudge-ring-2" cx="40" cy="38.5" r="26.8" />
            </g>

            {/* Rotating eclipse corona ring + diamond-ring limb glint */}
            <g className="eca-corona-spin">
              <circle
                cx="40"
                cy="38.5"
                r="26.8"
                fill="none"
                stroke={`url(#${coronaGradId})`}
                strokeWidth="1.65"
              />
            </g>
            <path
              className="eca-diamond-glint"
              d="M 20.5 17.9 L 21.35 20.15 L 23.6 21.0 L 21.35 21.85 L 20.5 24.1 L 19.65 21.85 L 17.4 21.0 L 19.65 20.15 Z"
            />

            {/* Tactile umbral orb body */}
            <circle cx="40" cy="38.5" r="25.2" fill={`url(#${orbGradId})`} />
            <circle
              cx="40"
              cy="38.5"
              r="24.6"
              fill="none"
              stroke={`url(#${rimGradId})`}
              strokeWidth="1.2"
            />
            <ellipse
              className="eca-specular"
              cx="31.5"
              cy="24.5"
              rx="7.2"
              ry="3.1"
              transform="rotate(-28 31.5 24.5)"
              fill={`url(#${specGradId})`}
            />

            {/* Expressive living face with 2.5D gaze tracking */}
            <g className="eca-face">
              {/* Standard eyes: idle, nudge, listening, thinking */}
              <g className="eca-eyes-standard">
                <g className="eca-blink-wrap">
                  <g className="eca-eye-shape eca-eye-left">
                    <rect x="29.1" y="34.1" width="6.2" height="8.8" rx="3.1" />
                    <circle className="eca-eye-glint" cx="33.1" cy="40.2" r="1.4" />
                    <circle className="eca-eye-spark" cx="31.0" cy="36.3" r="1.05" />
                  </g>
                  <g className="eca-eye-shape eca-eye-right">
                    <rect x="44.7" y="34.1" width="6.2" height="8.8" rx="3.1" />
                    <circle className="eca-eye-glint" cx="48.7" cy="40.2" r="1.4" />
                    <circle className="eca-eye-spark" cx="46.6" cy="36.3" r="1.05" />
                  </g>
                </g>

                {/* Perked-up alert micro-brows ("nudge") */}
                <g className="eca-nudge-brows">
                  <path
                    d="M 29.5 31.3 Q 32.2 29.7 35.0 30.9"
                    fill="none"
                    stroke="var(--eca-eye)"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                    opacity="0.78"
                  />
                  <path
                    d="M 45.0 30.9 Q 47.8 29.7 50.5 31.3"
                    fill="none"
                    stroke="var(--eca-eye)"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                    opacity="0.78"
                  />
                </g>

                {/* Subtle attentive resonance dot ("listening") */}
                <circle className="eca-listen-mouth" cx="40" cy="46.2" r="1.35" fill="var(--eca-eye)" />
              </g>

              {/* Happy rhythmic talking face ("speaking") */}
              <g className="eca-eyes-speaking">
                <path className="eca-arc-eye" d="M 28.6 39.3 Q 32.2 34.1 35.8 39.3" />
                <path className="eca-arc-eye" d="M 44.2 39.3 Q 47.8 34.1 51.4 39.3" />
                <rect className="eca-speak-mouth" x="37.2" y="43.1" width="5.6" height="3.0" rx="1.5" />
              </g>

              {/* Joyful ^ ^ face ("celebrate") */}
              <g className="eca-eyes-celebrate">
                <path className="eca-arc-eye" d="M 28.5 39.7 L 32.2 34.9 L 35.9 39.7" />
                <path className="eca-arc-eye" d="M 44.1 39.7 L 47.8 34.9 L 51.5 39.7" />
                <path
                  d="M 36.8 43.9 Q 40 47.0 43.2 43.9"
                  fill="none"
                  stroke="var(--eca-eye)"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                />
              </g>

              {/* Peaceful closed resting eyelids ("sleeping") */}
              <g className="eca-eyes-sleeping">
                <path className="eca-arc-eye" d="M 28.9 39.1 Q 32.2 42.3 35.5 39.1" strokeWidth="2.2" />
                <path className="eca-arc-eye" d="M 44.5 39.1 Q 47.8 42.3 51.1 39.1" strokeWidth="2.2" />
              </g>
            </g>

            {/* 3D Orbiting eclipse satellite dots ("thinking" mood) */}
            <g className="eca-orbit-layer" transform="translate(40 38.5) rotate(-16)">
              <ellipse className="eca-orbit-track" cx="0" cy="0" rx="33" ry="10.5" />
              <g className="eca-moon eca-moon-1">
                <circle cx="0" cy="0" r="2.7" />
              </g>
              <g className="eca-moon eca-moon-2">
                <circle cx="0" cy="0" r="2.15" />
              </g>
              <g className="eca-moon eca-moon-3">
                <circle cx="0" cy="0" r="1.75" />
              </g>
            </g>

            {/* Peaceful rising starlight motes ("sleeping" mood) */}
            <g className="eca-sleep-motes">
              <circle className="eca-sleep-mote eca-sleep-mote-1" cx="57.5" cy="21.5" r="1.55" />
              <circle className="eca-sleep-mote eca-sleep-mote-2" cx="62" cy="16" r="1.15" />
            </g>
          </g>

          {/* Radial orbital star & spark burst ("celebrate" mood) */}
          <g className="eca-sparks-layer">
            <path
              className="eca-spark eca-spark-1"
              d="M 40 34.5 L 41.1 37.4 L 44 38.5 L 41.1 39.6 L 40 42.5 L 38.9 39.6 L 36 38.5 L 38.9 37.4 Z"
            />
            <path
              className="eca-spark eca-spark-2"
              d="M 40 34.8 L 41 37.5 L 43.7 38.5 L 41 39.5 L 40 42.2 L 39 39.5 L 36.3 38.5 L 39 37.5 Z"
            />
            <circle className="eca-spark eca-spark-3" cx="40" cy="38.5" r="2.1" />
            <circle className="eca-spark eca-spark-4" cx="40" cy="38.5" r="2.1" />
            <path
              className="eca-spark eca-spark-5"
              d="M 40 35.2 L 40.85 37.65 L 43.3 38.5 L 40.85 39.35 L 40 41.8 L 39.15 39.35 L 36.7 38.5 L 39.15 37.65 Z"
            />
            <circle className="eca-spark eca-spark-6" cx="40" cy="38.5" r="1.7" />
          </g>
        </g>
      </svg>

      {/* Top-right notification count pill badge */}
      {showBadge && formattedBadge && (
        <span
          className="eca-badge"
          data-urgent={urgent ? "true" : "false"}
          aria-hidden="true"
        >
          {formattedBadge}
        </span>
      )}

      {/* Optional floating hover / nudge speech micro-pill */}
      {trimmedStatus.length > 0 && (
        <span
          className="eca-status-pill"
          data-urgent={urgent ? "true" : "false"}
          aria-hidden="true"
        >
          <span className="eca-status-dot" />
          <span>{trimmedStatus}</span>
        </span>
      )}
    </div>
  );
}

export default CompanionAvatar;
