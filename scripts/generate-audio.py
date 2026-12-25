#!/usr/bin/env python3
"""Generate the restrained "quiet club" Web Audio cue set.

Pure stdlib synthesis (no samples, no dependencies). Outputs 16-bit mono
44.1 kHz WAV files into client/public/audio/. Re-run to regenerate.
"""
import math
import os
import random
import struct
import wave

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), "..", "client", "public", "audio")
os.makedirs(OUT, exist_ok=True)
rng = random.Random(1894)


def silence(seconds):
    return [0.0] * int(SR * seconds)


def env_ad(i, n, attack, decay_power=2.0):
    a = max(1, int(SR * attack))
    if i < a:
        return i / a
    t = (i - a) / max(1, n - a)
    return (1.0 - t) ** decay_power


def add(buf, start_sec, samples, gain=1.0):
    s = int(start_sec * SR)
    for j, v in enumerate(samples):
        if 0 <= s + j < len(buf):
            buf[s + j] += v * gain


def noise_burst(dur, attack=0.004, power=2.4, lowpass=0.45, highpass=0.06, seed=1):
    n = int(SR * dur)
    r = random.Random(seed)
    out = []
    lp = 0.0
    prev = 0.0
    for i in range(n):
        white = r.uniform(-1, 1)
        lp += lowpass * (white - lp)
        hp = lp - prev * (1.0 - highpass)
        prev = lp
        out.append(hp * env_ad(i, n, attack, power))
    return out


def tone(freq, dur, attack=0.005, power=2.0, detune=0.0, harmonic=0.0):
    n = int(SR * dur)
    out = []
    for i in range(n):
        t = i / SR
        phase = 2 * math.pi * (freq + detune) * t
        v = math.sin(phase)
        if harmonic:
            v += harmonic * math.sin(phase * 2.01)
        out.append(v * env_ad(i, n, attack, power))
    return out


def normalize(buf, peak=0.5):
    m = max(1e-9, max(abs(v) for v in buf))
    k = peak / m
    return [v * k for v in buf]


def save(name, buf, peak=0.5):
    buf = normalize(buf, peak)
    # short fade-out tail to avoid clicks
    tail = min(len(buf), int(SR * 0.012))
    for i in range(tail):
        buf[-1 - i] *= i / tail
    path = os.path.join(OUT, name)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        frames = b"".join(struct.pack("<h", max(-32767, min(32767, int(v * 32767)))) for v in buf)
        w.writeframes(frames)
    print(f"wrote {name} ({len(buf)/SR:.2f}s)")


def card_flick(seed, weight=0.0):
    dur = 0.20
    buf = silence(dur)
    # main brushed paper snap
    add(buf, 0.0, noise_burst(0.075, attack=0.002, power=3.2, lowpass=0.55, highpass=0.16, seed=seed), 0.9)
    # tiny felt-muffled body thump
    add(buf, 0.008, tone(165 - weight * 30, 0.075, attack=0.004, power=2.2), 0.22)
    # faint trailing flutter
    add(buf, 0.028, noise_burst(0.11, attack=0.015, power=2.8, lowpass=0.32, highpass=0.08, seed=seed + 7), 0.22)
    return buf


# --- card deal: single card flick ---
save("card-deal.wav", card_flick(11), peak=0.36)

# --- card draw / slide from pile ---
buf = silence(0.26)
add(buf, 0.0, noise_burst(0.16, attack=0.03, power=2.2, lowpass=0.34, highpass=0.07, seed=23), 0.7)
add(buf, 0.115, noise_burst(0.06, attack=0.002, power=3.0, lowpass=0.52, highpass=0.15, seed=29), 0.55)
add(buf, 0.12, tone(190, 0.06, attack=0.004, power=2.2), 0.16)
save("card-draw.wav", buf, peak=0.32)

# --- card played / flipped face up: a firmer landing flick ---
save("card-play.wav", card_flick(47, weight=1.0), peak=0.42)

# --- shuffle: soft riffle of short paper ticks ---
buf = silence(0.62)
for k in range(10):
    t = 0.015 + k * 0.045 + rng.uniform(-0.004, 0.004)
    add(buf, t, noise_burst(0.035, attack=0.002, power=2.6, lowpass=0.6, highpass=0.2, seed=100 + k), 0.42 + 0.15 * math.sin(k))
add(buf, 0.02, noise_burst(0.44, attack=0.09, power=1.4, lowpass=0.18, highpass=0.04, seed=199), 0.28)
save("shuffle.wav", buf, peak=0.30)

# --- chip clink: soft ceramic/brass click with short inharmonic ring ---
def chip(seed, base=1.0):
    buf = silence(0.24)
    add(buf, 0.0, noise_burst(0.018, attack=0.001, power=3.0, lowpass=0.8, highpass=0.3, seed=seed), 0.35)
    for f, g, d in ((1820, 0.55, 0.17), (2590, 0.32, 0.13), (3910, 0.18, 0.09), (980, 0.14, 0.11)):
        add(buf, 0.003, tone(f * base, d, attack=0.002, power=2.7, harmonic=0.12), g * 0.42)
    return buf

save("chip.wav", chip(5), peak=0.34)

# --- bet / raise: two chips settle ---
buf = silence(0.42)
add(buf, 0.0, chip(14), 0.8)
add(buf, 0.085, chip(17, base=0.96), 0.65)
add(buf, 0.0, tone(115, 0.14, attack=0.004, power=2.4), 0.22)
save("bet.wav", buf, peak=0.36)

# --- fold / loss: muted felt thud + low sigh ---
buf = silence(0.38)
add(buf, 0.0, tone(108, 0.30, attack=0.008, power=2.4), 0.7)
add(buf, 0.0, tone(81, 0.34, attack=0.012, power=2.0), 0.35)
add(buf, 0.0, noise_burst(0.16, attack=0.006, power=2.6, lowpass=0.16, highpass=0.02, seed=31), 0.32)
save("fold.wav", buf, peak=0.30)

# --- win: warm muted brass/chamber chord, short and discreet ---
buf = silence(0.95)
notes = [(329.63, 0.62, 0.22), (415.30, 0.70, 0.18), (493.88, 0.78, 0.16), (659.25, 0.58, 0.10)]
for idx, (f, d, g) in enumerate(notes):
    add(buf, 0.03 + idx * 0.055, tone(f, d, attack=0.035, power=2.1, harmonic=0.14), g)
    add(buf, 0.03 + idx * 0.055, tone(f * 2.0, d * 0.6, attack=0.02, power=2.6), g * 0.18)
add(buf, 0.0, tone(110, 0.4, attack=0.04, power=2.0), 0.12)
save("win.wav", buf, peak=0.36)

# --- clock ticks: soft brass carriage-clock escapement ---
def clock_tick(base=1.0, dur=0.09, strength=1.0):
    buf = silence(max(0.09, dur * 1.5))
    add(buf, 0.0, noise_burst(0.012, attack=0.001, power=3.4, lowpass=0.9, highpass=0.35, seed=71), 0.25 * strength)
    add(buf, 0.0, tone(2450 * base, dur, attack=0.001, power=3.0, harmonic=0.15), 0.32 * strength)
    add(buf, 0.001, tone(3720 * base, dur * 0.7, attack=0.001, power=3.4), 0.14 * strength)
    return buf

save("tick.wav", clock_tick(1.0, 0.07, 1.0), peak=0.30)
save("tick-urgent.wav", clock_tick(1.18, 0.075, 1.25), peak=0.38)
save("tick-final.wav", clock_tick(1.32, 0.08, 1.4), peak=0.42)
print("done")
