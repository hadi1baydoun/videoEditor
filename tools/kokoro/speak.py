"""Kokoro local text-to-speech runner for Algonney Video Factory (apps/server/kokoro.ts).

Reads UTF-8 text from --text-file and writes a mono 16-bit WAV (24 kHz) to --out. Runs fully offline on the CPU with
the Kokoro-82M ONNX model in this folder. Voices are the *.bin style files of onnx-community/Kokoro-82M-v1.0-ONNX
(raw float32, 510 x 256); every one found next to this script is offered. Prints one JSON line on success.
"""
import argparse, glob, json, os, sys, time, wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def voices():
    return {os.path.splitext(os.path.basename(p))[0]: p for p in sorted(glob.glob(os.path.join(HERE, '*.bin')))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--text-file')
    ap.add_argument('--out')
    ap.add_argument('--voice', default='am_michael')
    ap.add_argument('--speed', type=float, default=1.0)
    ap.add_argument('--lang', default='en-us')
    ap.add_argument('--list', action='store_true')
    a = ap.parse_args()
    found = voices()
    if a.list:
        print(json.dumps({'voices': list(found)}))
        return
    if a.voice not in found:
        print(json.dumps({'error': f'Voice {a.voice} is not installed. Installed: {", ".join(found) or "none"}.'}))
        sys.exit(2)
    text = open(a.text_file, encoding='utf-8').read().strip()
    if not text:
        print(json.dumps({'error': 'No text to speak.'}))
        sys.exit(2)
    from kokoro_onnx import Kokoro
    # kokoro-onnx loads voices from an .npz; build a small one from the installed .bin style files (cached).
    npz = os.path.join(HERE, 'voices.npz')
    if not os.path.exists(npz) or os.path.getmtime(npz) < max(os.path.getmtime(p) for p in found.values()):
        np.savez(npz, **{k: np.fromfile(p, dtype=np.float32).reshape(-1, 1, 256) for k, p in found.items()})
    t0 = time.time()
    engine = Kokoro(os.path.join(HERE, 'model_quantized.onnx'), npz)
    samples, rate = engine.create(text, voice=a.voice, speed=max(0.5, min(2.0, a.speed)), lang=a.lang)
    pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2')
    tmp = a.out + '.part'
    with wave.open(tmp, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(pcm.tobytes())
    os.replace(tmp, a.out)
    print(json.dumps({'ok': True, 'seconds': round(len(pcm) / rate, 3), 'rate': rate, 'voice': a.voice, 'elapsed': round(time.time() - t0, 2)}))


if __name__ == '__main__':
    main()
