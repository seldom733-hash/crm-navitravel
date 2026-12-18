"""Azerbaijani narration with Meta MMS-TTS (facebook/mms-tts-azj-script_latin).

Reads JSON lines {"text": ..., "out": ...} on stdin and writes one WAV per line.
The model reads no punctuation, so the text is split into phrases and a short
silence is put between them (longer after a sentence end).

Setup: python3 -m venv .venv && .venv/bin/pip install torch transformers scipy
The model (~150 MB) is downloaded from huggingface.co on first use.
"""
import json
import re
import sys

import numpy as np
import scipy.io.wavfile
import torch
from transformers import AutoTokenizer, VitsModel

MODEL = "facebook/mms-tts-azj-script_latin"
RATE = float(__import__("os").environ.get("MMS_SPEAKING_RATE", "1.15"))

tok = AutoTokenizer.from_pretrained(MODEL)
model = VitsModel.from_pretrained(MODEL)
model.speaking_rate = RATE
model.noise_scale = 0.6
sr = model.config.sampling_rate


def phrase(text):
    torch.manual_seed(7)
    inp = tok(text, return_tensors="pt")
    if inp["input_ids"].shape[1] == 0:
        return np.zeros(0, dtype=np.float32)
    with torch.no_grad():
        return model(**inp).waveform[0].numpy()


def synth(text):
    parts = re.split(r"([.!?;:]+|,)", text)
    out = []
    for i in range(0, len(parts), 2):
        chunk = parts[i].strip()
        sep = parts[i + 1] if i + 1 < len(parts) else "."
        if chunk:
            out.append(phrase(chunk))
            pause = 0.16 if sep == "," else 0.38
            out.append(np.zeros(int(sr * pause), dtype=np.float32))
    return np.concatenate(out) if out else np.zeros(int(sr * 0.3), dtype=np.float32)


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    job = json.loads(line)
    wav = synth(job["text"])
    peak = float(np.max(np.abs(wav))) or 1.0
    scipy.io.wavfile.write(job["out"], sr, (wav / peak * 0.92 * 32767).astype(np.int16))
    print("ok", job["out"], flush=True)
