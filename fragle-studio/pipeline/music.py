# Quiet original bed for the Reel (D minor, 90 BPM), with hits where the voice lands; ducked under the voice later.
import numpy as np, wave, json, sys
T = json.load(open(sys.argv[1]))
SR = 44100; DUR = T['dur']; N = int(SR * DUR); t = np.arange(N) / SR
L = np.zeros(N); R = np.zeros(N); rng = np.random.default_rng(3)
def hz(m): return 440 * 2 ** ((m - 69) / 12)
def add(sig, at, g=1.0, pan=0.0):
    i = int(at * SR); j = min(N, i + len(sig)); s = sig[: j - i] * g
    L[i:j] += s * np.sqrt(.5 * (1 - pan)); R[i:j] += s * np.sqrt(.5 * (1 + pan))
def smooth(x, k):  # cheap low-pass: moving average
    return np.convolve(x, np.ones(k) / k, mode="same")
env = np.clip(t / 0.8, 0, 1) * np.clip((DUR - t) / 1.2, 0, 1)
drone = (0.5 * np.sin(2 * np.pi * hz(38) * t) + 0.3 * np.sin(2 * np.pi * hz(45) * t + 1) + 0.25 * np.sin(2 * np.pi * hz(26) * t)) * env
L += drone * .22; R += drone * .22
def boom(f0=95, f1=36, d=1.6, b=.2):
    n = int(d * SR); tt = np.arange(n) / SR; f = f1 + (f0 - f1) * np.exp(-tt * 9)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tt * 2.6) + smooth(rng.standard_normal(n), 40) * np.exp(-tt * 30) * b
for at, g in [(T['hook'] - .06, .9), (T['q'], .55), (T['play'], 1.0)]: add(boom(), at, g)
def bell(m, d=1.8):
    n = int(d * SR); tt = np.arange(n) / SR; f = hz(m)
    return (np.sin(2 * np.pi * f * tt) + .3 * np.sin(4 * np.pi * f * tt)) * np.exp(-tt * 2.4)
for at, m in [(T['n1'], 74), (T['n2'], 77), (T['n3'], 81), (T['bub'], 79), (T['bio'], 86), (T['bio'] + .67, 81)]: add(bell(m), at, .12, .15)
def pad(notes, d, att=.7):
    n = int(d * SR); tt = np.arange(n) / SR; o = np.zeros(n)
    for m in notes:
        for det in (-.004, 0, .004):
            f = hz(m) * (1 + det); o += sum(np.sin(2 * np.pi * f * k * tt + rng.uniform(0, 6)) / k for k in range(1, 6))
    return smooth(o * np.clip(np.minimum(tt / att, (d - tt) / .9), 0, 1) / (len(notes) * 3), 6)
for at, d, ns in [(T['n1'] - .14, T['q'] - T['n1'] + .14, [50, 53, 57]), (T['q'], T['play'] - T['q'], [46, 50, 53]), (T['play'], T['dur'] - T['play'], [46, 53, 58, 62, 65])]: add(pad(ns, d), at, .5)
for k in np.arange(T['n1'] - .07, T['play'] - .33, 0.333):  # soft ticking pulse while the viewer guesses
    n = int(.04 * SR); x = rng.standard_normal(n) * np.exp(-np.arange(n) / SR * 140); add(x - smooth(x, 12), k, .03, .3)
n = int(.45 * SR); tt = np.arange(n) / SR; add(smooth(rng.standard_normal(n), 30) * np.sin(np.pi * tt / .45) ** 2, T['play'] - .43, .25)
mix = np.stack([L, R], 1); mix = mix / np.max(np.abs(mix)) * .8
with wave.open(sys.argv[2], "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((mix * 32767).astype("<i2").tobytes())
print("music ok")
