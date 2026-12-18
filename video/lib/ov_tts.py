"""Azerbaijani narration in a cloned voice with OmniVoice (k2-fsa/OmniVoice).

Same protocol as mms_tts.py: JSON lines {"text": ..., "out": ...} on stdin,
one WAV per line. The voice comes from a prompt saved with
OmniVoice.create_voice_clone_prompt(...).save(path), given in OV_PROMPT.
Use only your own voice or one whose owner agreed. The OmniVoice weights are
CC BY-NC 4.0: non-commercial use only.

Env: OV_PROMPT (required), OV_SPEED (0.85), OV_STEPS (32), OV_THREADS (4).
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")
import numpy as np  # noqa: E402
import scipy.io.wavfile  # noqa: E402
import torch  # noqa: E402
from omnivoice import OmniVoice, VoiceClonePrompt  # noqa: E402

torch.set_num_threads(int(os.environ.get("OV_THREADS", "4")))
SPEED = float(os.environ.get("OV_SPEED", "0.85"))
STEPS = int(os.environ.get("OV_STEPS", "32"))
SR = 24000

model = OmniVoice.from_pretrained("k2-fsa/OmniVoice", device_map="cpu", dtype=torch.float32)
prompt = VoiceClonePrompt.load(os.environ["OV_PROMPT"])

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    job = json.loads(line)
    torch.manual_seed(7)
    wav = model.generate(text=job["text"], voice_clone_prompt=prompt, language="az", speed=SPEED, num_step=STEPS)[0]
    wav = np.concatenate([np.zeros(int(SR * 0.08), np.float32), wav.astype(np.float32), np.zeros(int(SR * 0.15), np.float32)])
    peak = float(np.max(np.abs(wav))) or 1.0
    tmp = job["out"] + ".tmp.wav"
    scipy.io.wavfile.write(tmp, SR, (wav / peak * 0.92 * 32767).astype(np.int16))
    os.replace(tmp, job["out"])
    print("ok", job["out"], flush=True)
