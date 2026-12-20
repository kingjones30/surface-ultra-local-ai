"""Reject bad audio and speech inputs before a model is loaded.

Empty audio, a sample rate below 1, a non-positive speed, or a non-positive step
count used to fall through into the model code and come back as HTTP 500.
"""
from __future__ import annotations

# Two hours: a long meeting. 25 MiB of low-bitrate speech (16 kbps mp3/opus) decodes to about 3.6 h, so the upload
# cap alone does not bound decoding. The decoded-sample cap (two hours of 48 kHz stereo, 2.8 GB as float32) also
# stops a file with many channels or a very high sample rate from decoding into tens of GB.
MAX_AUDIO_SECONDS = 2 * 3600
MAX_AUDIO_SAMPLES = MAX_AUDIO_SECONDS * 48000 * 2
MIN_SAMPLES_16K = 160    # 10 ms: one feature frame of the speech-to-text front ends; less has nothing to transcribe
MAX_STEPS = 100          # Supertonic's own bound (supertonic.config.MAX_TOTAL_STEPS); the default is 8


def audio_problem(sample_count: int, sample_rate: int) -> str | None:
    if sample_rate < 1:
        return "sample rate must be at least 1"
    if sample_count < 1:
        return "audio is empty"
    return None


def audio_length_problem(frames: int, sample_rate: int, channels: int) -> str | None:
    """From the file header, before anything is decoded."""
    if sample_rate < 1:
        return "sample rate must be at least 1"
    if frames > MAX_AUDIO_SECONDS * sample_rate:
        return f"audio is longer than {MAX_AUDIO_SECONDS // 3600} hours"
    if frames * max(1, channels) > MAX_AUDIO_SAMPLES:
        return "audio has too many samples (channels x length)"
    return None


def speech_problem(speed: float | None, steps: int | None) -> str | None:
    if speed is not None:
        if isinstance(speed, bool) or not isinstance(speed, (int, float)):
            return "speed must be a number"
        if not (float(speed) > 0):
            return "speed must be greater than 0"
    if steps is not None:
        if isinstance(steps, bool) or not isinstance(steps, int) or steps < 1:
            return "steps must be a whole number of 1 or more"
        if steps > MAX_STEPS:
            return f"steps must be at most {MAX_STEPS}"
    return None
