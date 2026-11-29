"""Reject bad audio and speech inputs before a model is loaded.

Empty audio, a sample rate below 1, a non-positive speed, or a non-positive step
count used to fall through into the model code and come back as HTTP 500.
"""
from __future__ import annotations


def audio_problem(sample_count: int, sample_rate: int) -> str | None:
    if sample_rate < 1:
        return "sample rate must be at least 1"
    if sample_count < 1:
        return "audio is empty"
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
    return None
