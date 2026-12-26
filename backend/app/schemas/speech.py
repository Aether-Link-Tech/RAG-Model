"""Pydantic schemas for speech-to-text transcription and text-to-speech synthesis."""
from __future__ import annotations

from pydantic import BaseModel, Field


class TranscriptionResponse(BaseModel):
    text: str
    language: str | None = None


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    voice: str | None = Field(default=None, pattern=r"^[a-z]{2}_[a-z]{2,20}$")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
