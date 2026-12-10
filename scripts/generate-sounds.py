#!/usr/bin/env python3
"""
Generate Ecliptr's crisp modern fintech notification sound suite (44.1 kHz, 16-bit PCM mono WAV).

Core sounds (shipped to all desktop users):
  - ecliptr-money.wav        Classic modern fintech Cha-Ching (crisp latch + shimmering register bell)
  - ecliptr-urgent.wav       Urgent Double-Pulse (authoritative A5 -> D6 metallic-glass two-tap)
  - ecliptr-message.wav      Glass Pop (light, snappy G5 -> B5 conversational chime)
  - ecliptr-ping.wav         Ecliptr Ping (clean crystalline E5+B5+F#6 brand tone)

Sound Lab experimental variants (Jack & Ben dev-only picker):
  - ecliptr-money-coin.wav   Bright Coin Glint (clean double coin shimmer, no latch)
  - ecliptr-money-vault.wav  Glass Vault (warm fintech chord bloom + high metallic sparkle)
  - ecliptr-urgent-sonar.wav Sonar Alert (tight crystalline triple-pulse)
  - ecliptr-message-tap.wav  Soft Pebble (ultra-minimal single glass tap)
  - ecliptr-ping-drop.wav    Crystal Drop (bright ascending two-note droplet)
"""

from __future__ import annotations

import math
import os
import random
import struct
import wave
from pathlib import Path

SR = 44100
TWO_PI = 2.0 * math.pi


def make_buf(duration_s: float) -> list[float]:
    return [0.0] * int(SR * duration_s)


def mix_modal_tone(
    buf: list[float],
    start_s: float,
    freq: float,
    partials: list[tuple[float, float, float]],
    amp: float = 1.0,
    attack_s: float = 0.0025,
    pitch_drop: float = 0.0,
    pitch_drop_tau: float = 0.015,
) -> None:
    """Add a multi-partial modal bell/glass tone with per-partial decay and optional transient pitch bend."""
    start_idx = int(start_s * SR)
    n = len(buf)
    if start_idx >= n:
        return

    # Find longest decay to limit work
    max_tau = max(tau for _, _, tau in partials)
    end_idx = min(n, start_idx + int((max_tau * 8.0 + attack_s) * SR))

    for ratio, p_amp, tau in partials:
        base_f = freq * ratio
        if base_f >= SR * 0.45:
            continue
        inv_tau = 1.0 / tau
        phase = 0.0
        for i in range(start_idx, end_idx):
            t = (i - start_idx) / SR
            # Instant smooth attack + exponential decay
            env = (1.0 - math.exp(-t / attack_s)) * math.exp(-t * inv_tau)
            if pitch_drop != 0.0:
                inst_f = base_f * (1.0 + pitch_drop * math.exp(-t / pitch_drop_tau))
            else:
                inst_f = base_f
            phase += TWO_PI * inst_f / SR
            buf[i] += amp * p_amp * env * math.sin(phase)


def mix_filtered_burst(
    buf: list[float],
    start_s: float,
    duration_s: float,
    amp: float,
    hp_alpha: float = 0.85,
    lp_alpha: float = 0.45,
    decay_tau: float = 0.018,
    seed: int = 42,
) -> None:
    """Add a crisp band-limited percussive noise transient (e.g., mechanical cash-register latch)."""
    rng = random.Random(seed)
    start_idx = int(start_s * SR)
    count = int(duration_s * SR)
    end_idx = min(len(buf), start_idx + count)

    prev_x = 0.0
    hp_y = 0.0
    lp_y = 0.0
    for i in range(start_idx, end_idx):
        t = (i - start_idx) / SR
        x = rng.uniform(-1.0, 1.0)
        # First-order high-pass
        hp_y = hp_alpha * (hp_y + x - prev_x)
        prev_x = x
        # First-order low-pass
        lp_y += lp_alpha * (hp_y - lp_y)
        env = (1.0 - math.exp(-t / 0.0012)) * math.exp(-t / decay_tau)
        buf[i] += amp * env * lp_y


def add_subtle_air_reverb(buf: list[float], mix: float = 0.14) -> list[float]:
    """Short, studio-clean early-reflection shimmer (tiny metallic/glass space, zero mud)."""
    taps = [
        (int(0.013 * SR), 0.42),
        (int(0.023 * SR), 0.30),
        (int(0.037 * SR), 0.20),
        (int(0.053 * SR), 0.12),
    ]
    out = list(buf)
    n = len(buf)
    for delay, gain in taps:
        g = mix * gain
        for i in range(delay, n):
            out[i] += buf[i - delay] * g
    return out


def finalize_and_write(path: Path, buf: list[float], target_peak_db: float = -2.2) -> None:
    """DC-block, smooth tail fade-out, peak-normalize, soft-limit, and write 16-bit mono WAV."""
    n = len(buf)
    # Remove any tiny DC offset
    mean = sum(buf) / max(1, n)
    buf = [x - mean for x in buf]

    # Smooth 25ms tail fade-out to guarantee zero end click
    fade_len = min(int(0.025 * SR), n // 4)
    for k in range(fade_len):
        w = 0.5 * (1.0 + math.cos(math.pi * (k / fade_len)))
        buf[n - fade_len + k] *= w

    peak = max((abs(x) for x in buf), default=1.0)
    if peak < 1e-9:
        peak = 1.0
    target_linear = 10.0 ** (target_peak_db / 20.0)
    scale = target_linear / peak

    pcm = bytearray(n * 2)
    for i, x in enumerate(buf):
        y = x * scale
        # Gentle tanh safety ceiling (never engages under normal scaling)
        if abs(y) > 0.96:
            y = math.tanh(y)
        s = max(-32767, min(32767, int(round(y * 32767.0))))
        struct.pack_into("<h", pcm, i * 2, s)

    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm)


# ---------------------------------------------------------------------------
# 1. MONEY IN / DEAL COMPLETE — "Cha-Ching" (Crisp Modern Fintech)
# ---------------------------------------------------------------------------
def build_money_chaching() -> list[float]:
    buf = make_buf(0.82)

    # "Cha-" (0ms - 95ms): crisp tactile register drawer slide & brass latch click
    mix_filtered_burst(buf, 0.000, 0.055, amp=0.34, hp_alpha=0.88, lp_alpha=0.55, decay_tau=0.014, seed=11)
    mix_filtered_burst(buf, 0.036, 0.055, amp=0.42, hp_alpha=0.92, lp_alpha=0.68, decay_tau=0.016, seed=29)
    # Metallic mechanical clack (short pitched steel impulse)
    mix_modal_tone(
        buf,
        start_s=0.002,
        freq=1120.0,
        partials=[(1.0, 0.40, 0.016), (1.87, 0.30, 0.012), (3.14, 0.22, 0.009)],
        amp=0.32,
        attack_s=0.0008,
        pitch_drop=0.06,
        pitch_drop_tau=0.008,
    )
    # Quick rising brass pre-ring leading into the bell
    mix_modal_tone(
        buf,
        start_s=0.042,
        freq=1480.0,
        partials=[(1.0, 0.35, 0.028), (2.41, 0.24, 0.018)],
        amp=0.28,
        attack_s=0.001,
    )

    # "-Ching!" (92ms - 800ms): bright, shimmering steel-bell & coin chord (B5 + E6 + B6)
    bell_partials = [
        (1.000, 1.00, 0.29),  # fundamental
        (2.000, 0.44, 0.22),  # bright octave
        (2.756, 0.26, 0.15),  # classic bell minor-10th / metallic shimmer partial
        (4.000, 0.16, 0.10),  # sparkle
        (5.404, 0.09, 0.06),  # crisp brass sheen
    ]
    # Primary bell strike: B5 (987.77 Hz)
    mix_modal_tone(buf, 0.092, 987.77, bell_partials, amp=0.58, attack_s=0.0012, pitch_drop=0.012, pitch_drop_tau=0.008)
    # Harmonizing bright fifth/fourth bell: E6 (1318.51 Hz), 10ms stagger for lush metallic bloom
    mix_modal_tone(buf, 0.102, 1318.51, bell_partials, amp=0.72, attack_s=0.0012, pitch_drop=0.010, pitch_drop_tau=0.008)
    # High coin glint: B6 (1975.53 Hz) + G#6 (1661.22 Hz) subtle major shimmer
    coin_partials = [(1.0, 0.80, 0.22), (2.0, 0.25, 0.12), (3.12, 0.12, 0.06)]
    mix_modal_tone(buf, 0.114, 1661.22, coin_partials, amp=0.28, attack_s=0.001)
    mix_modal_tone(buf, 0.120, 1975.53, coin_partials, amp=0.34, attack_s=0.001)

    return add_subtle_air_reverb(buf, mix=0.14)


# ---------------------------------------------------------------------------
# 1b. MONEY LAB VARIANT — "Bright Coin Glint" (no latch, pure metallic coins)
# ---------------------------------------------------------------------------
def build_money_coin() -> list[float]:
    buf = make_buf(0.68)
    coin = [(1.0, 1.0, 0.22), (2.0, 0.35, 0.15), (2.98, 0.20, 0.09), (4.24, 0.08, 0.05)]
    mix_modal_tone(buf, 0.000, 1318.51, coin, amp=0.55, attack_s=0.0012)  # E6
    mix_modal_tone(buf, 0.068, 1661.22, coin, amp=0.62, attack_s=0.0012)  # G#6
    mix_modal_tone(buf, 0.132, 1975.53, coin, amp=0.78, attack_s=0.0012)  # B6
    return add_subtle_air_reverb(buf, mix=0.16)


# ---------------------------------------------------------------------------
# 1c. MONEY LAB VARIANT — "Glass Vault" (Mercury / Stripe chord bloom)
# ---------------------------------------------------------------------------
def build_money_vault() -> list[float]:
    buf = make_buf(0.76)
    glass = [(1.0, 1.0, 0.28), (2.0, 0.32, 0.19), (3.005, 0.14, 0.11)]
    mix_modal_tone(buf, 0.000, 523.25, glass, amp=0.45, attack_s=0.004)  # C5
    mix_modal_tone(buf, 0.022, 659.25, glass, amp=0.48, attack_s=0.004)  # E5
    mix_modal_tone(buf, 0.046, 783.99, glass, amp=0.52, attack_s=0.003)  # G5
    mix_modal_tone(buf, 0.080, 1046.50, glass, amp=0.65, attack_s=0.002)  # C6
    mix_modal_tone(buf, 0.110, 1567.98, [(1.0, 0.7, 0.24), (2.0, 0.2, 0.12)], amp=0.32, attack_s=0.002)  # G6 sparkle
    return add_subtle_air_reverb(buf, mix=0.18)


# ---------------------------------------------------------------------------
# 2. URGENT ALERT — "Crisp Double-Pulse" (Overdue bills, carriers, urgent calls)
# ---------------------------------------------------------------------------
def build_urgent_pulse() -> list[float]:
    buf = make_buf(0.56)
    glass_alert = [
        (1.0, 1.00, 0.11),
        (2.0, 0.38, 0.075),
        (3.01, 0.16, 0.045),
        (4.52, 0.06, 0.025),
    ]
    # Tight crisp rising fourth: A5 (880 Hz) -> D6 (1174.66 Hz)
    mix_modal_tone(buf, 0.000, 880.00, glass_alert, amp=0.72, attack_s=0.0015)
    mix_modal_tone(buf, 0.135, 1174.66, glass_alert, amp=0.86, attack_s=0.0015)
    # Subtle crisp upper octave reinforcement on second pulse
    mix_modal_tone(buf, 0.135, 2349.32, [(1.0, 0.22, 0.07)], amp=0.40, attack_s=0.0012)
    return add_subtle_air_reverb(buf, mix=0.10)


# ---------------------------------------------------------------------------
# 2b. URGENT LAB VARIANT — "Sonar Alert" (tight crystalline triple-pulse)
# ---------------------------------------------------------------------------
def build_urgent_sonar() -> list[float]:
    buf = make_buf(0.62)
    sonar = [(1.0, 1.0, 0.095), (2.0, 0.28, 0.06), (3.0, 0.12, 0.035)]
    mix_modal_tone(buf, 0.000, 987.77, sonar, amp=0.68, attack_s=0.0015)   # B5
    mix_modal_tone(buf, 0.115, 987.77, sonar, amp=0.74, attack_s=0.0015)   # B5
    mix_modal_tone(buf, 0.230, 1318.51, sonar, amp=0.88, attack_s=0.0015)  # E6
    return add_subtle_air_reverb(buf, mix=0.10)


# ---------------------------------------------------------------------------
# 3. TEAM MESSAGE — "Glass Pop" (Conversational, snappy, never fatiguing)
# ---------------------------------------------------------------------------
def build_message_pop() -> list[float]:
    buf = make_buf(0.34)
    pop = [
        (1.0, 1.00, 0.075),
        (2.0, 0.22, 0.040),
        (3.0, 0.06, 0.020),
    ]
    # Crisp rising major third: G5 (783.99 Hz) -> B5 (987.77 Hz)
    mix_modal_tone(buf, 0.000, 783.99, pop, amp=0.62, attack_s=0.002, pitch_drop=-0.025, pitch_drop_tau=0.012)
    mix_modal_tone(buf, 0.056, 987.77, pop, amp=0.78, attack_s=0.002, pitch_drop=-0.015, pitch_drop_tau=0.012)
    return add_subtle_air_reverb(buf, mix=0.08)


# ---------------------------------------------------------------------------
# 3b. MESSAGE LAB VARIANT — "Soft Pebble" (single minimal glass tap)
# ---------------------------------------------------------------------------
def build_message_tap() -> list[float]:
    buf = make_buf(0.26)
    tap = [(1.0, 1.0, 0.065), (2.0, 0.18, 0.030)]
    mix_modal_tone(buf, 0.000, 880.00, tap, amp=0.80, attack_s=0.0018, pitch_drop=-0.03, pitch_drop_tau=0.010)
    return add_subtle_air_reverb(buf, mix=0.06)


# ---------------------------------------------------------------------------
# 4. GENERAL NOTICE — "Ecliptr Ping" (Signature crystalline brand tone)
# ---------------------------------------------------------------------------
def build_general_ping() -> list[float]:
    buf = make_buf(0.50)
    crystal = [
        (1.0, 1.00, 0.16),
        (2.0, 0.28, 0.10),
        (3.004, 0.10, 0.055),
    ]
    # Signature Ecliptr open fifth + ninth bloom: E5 + B5 + F#6
    mix_modal_tone(buf, 0.000, 659.25, crystal, amp=0.58, attack_s=0.0025)
    mix_modal_tone(buf, 0.014, 987.77, crystal, amp=0.68, attack_s=0.0020)
    mix_modal_tone(buf, 0.032, 1479.98, [(1.0, 0.70, 0.14), (2.0, 0.15, 0.07)], amp=0.34, attack_s=0.0020)
    return add_subtle_air_reverb(buf, mix=0.14)


# ---------------------------------------------------------------------------
# 4b. GENERAL LAB VARIANT — "Crystal Drop" (bright two-note glass droplet)
# ---------------------------------------------------------------------------
def build_general_drop() -> list[float]:
    buf = make_buf(0.46)
    drop = [(1.0, 1.0, 0.13), (2.0, 0.24, 0.07)]
    mix_modal_tone(buf, 0.000, 739.99, drop, amp=0.60, attack_s=0.002)   # F#5
    mix_modal_tone(buf, 0.070, 1108.73, drop, amp=0.76, attack_s=0.002)  # C#6
    return add_subtle_air_reverb(buf, mix=0.12)


SOUNDS = {
    "ecliptr-money.wav": (build_money_chaching, -1.8),
    "ecliptr-money-coin.wav": (build_money_coin, -2.0),
    "ecliptr-money-vault.wav": (build_money_vault, -2.0),
    "ecliptr-urgent.wav": (build_urgent_pulse, -2.0),
    "ecliptr-urgent-sonar.wav": (build_urgent_sonar, -2.0),
    "ecliptr-message.wav": (build_message_pop, -3.0),
    "ecliptr-message-tap.wav": (build_message_tap, -3.2),
    "ecliptr-ping.wav": (build_general_ping, -2.6),
    "ecliptr-ping-drop.wav": (build_general_drop, -2.6),
}


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "src-tauri" / "assets"
    for filename, (builder, peak_db) in SOUNDS.items():
        target = out_dir / filename
        finalize_and_write(target, builder(), target_peak_db=peak_db)
        size_kb = os.path.getsize(target) / 1024.0
        print(f"wrote {target.name:28s} ({size_kb:5.1f} KB)")


if __name__ == "__main__":
    main()
