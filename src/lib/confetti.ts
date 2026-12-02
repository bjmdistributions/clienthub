// R-709: one burst of confetti over the whole window, for a hundred completed deals. A canvas that removes itself
// when the last piece has fallen (about four seconds), clicks pass through it, and nothing plays when the computer
// asks for reduced motion. The colours are the app's data palette tokens (index.css --c-chart-*, the Apple system
// colours), read when it plays so they follow the theme.

const COLOUR_TOKENS = ["--c-chart-1", "--c-chart-2", "--c-chart-3", "--c-chart-4", "--c-chart-5", "--c-chart-6", "--c-chart-profit", "--c-chart-loss"];
const PIECES = 180;
const LIFE_MS = 4200;

export function reducedMotion(): boolean {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

export function confetti(): void {
  if (reducedMotion() || typeof document === "undefined") return;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh", pointerEvents: "none", zIndex: "2147483000" });
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) { canvas.remove(); return; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const colours = COLOUR_TOKENS.map((t) => css.getPropertyValue(t).trim()).filter(Boolean).map((v) => `rgb(${v.split(/\s+/).join(",")})`);
  if (!colours.length) { canvas.remove(); return; }

  // Two cannons at the lower corners, aimed up and in.
  const pieces = Array.from({ length: PIECES }, (_, i) => {
    const left = i % 2 === 0;
    const angle = (left ? -60 : -120) * (Math.PI / 180) + (Math.random() - 0.5) * 0.9;
    const speed = 9 + Math.random() * 9;
    return {
      x: left ? 0 : w,
      y: h * 0.85,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 4,
      size: 6 + Math.random() * 6,
      spin: Math.random() * Math.PI,
      vspin: (Math.random() - 0.5) * 0.3,
      colour: colours[i % colours.length],
      round: Math.random() < 0.3,
    };
  });

  const start = performance.now();
  let last = start;
  const frame = (now: number) => {
    const dt = Math.min(2, (now - last) / 16.7);
    last = now;
    const age = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = age > LIFE_MS - 800 ? Math.max(0, (LIFE_MS - age) / 800) : 1;
    for (const p of pieces) {
      p.vy += 0.32 * dt;
      p.vx *= 0.992;
      p.vy *= 0.992;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.spin += p.vspin * dt;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.fillStyle = p.colour;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 2.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // A strip that turns over: its height follows the spin.
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.spin * 2)) + 1);
      }
      ctx.restore();
    }
    if (age < LIFE_MS) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
