"""Unified Voice Service (/api/voice/*): local faster-whisper STT + Edge/Piper TTS with disk cache."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from backend.learn_harness.store import HARNESS_DIR

router = APIRouter(prefix="/api/voice", tags=["voice"])

TTS_CACHE_DIR = HARNESS_DIR / "tts_cache"
_WHISPER_CACHE: dict[str, Any] = {}


def _get_whisper_model(model_size: str = "base"):
    if model_size in _WHISPER_CACHE:
        return _WHISPER_CACHE[model_size]
    from faster_whisper import WhisperModel  # type: ignore

    m = WhisperModel(model_size, device="auto", compute_type="int8")
    _WHISPER_CACHE[model_size] = m
    return m


def _clean_for_speech(text: str) -> str:
    s = re.sub(r"```[\s\S]*?```", " code block ", text)
    s = re.sub(r"\$\$[\s\S]*?\$\$", " equation ", s)
    s = re.sub(r"\$([^$]+)\$", r" \1 ", s)
    s = re.sub(r"[#*_`~>\[\]]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:1200]


@router.get("/status")
def api_voice_status():
    try:
        import faster_whisper  # noqa: F401

        stt_ok = True
    except ImportError:
        stt_ok = False
    try:
        import edge_tts  # noqa: F401

        edge_ok = True
    except ImportError:
        edge_ok = False
    piper_bin = shutil.which("piper") or os.getenv("PIPER_BIN", "")
    piper_model = os.getenv("PIPER_MODEL_PATH", "")
    return {
        "stt_faster_whisper": stt_ok,
        "tts_edge": edge_ok,
        "tts_piper": bool(piper_bin and piper_model and Path(piper_model).exists()),
    }


@router.post("/stt")
async def api_voice_stt(
    audio: UploadFile = File(...),
    model: str = Form("base"),
    language: str = Form(""),
):
    raw = await audio.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio payload")

    suffix = Path(audio.filename or "clip.webm").suffix or ".webm"

    def _run() -> dict[str, Any]:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(raw)
            tmp_path = Path(tmp.name)
        try:
            wm = _get_whisper_model(model or "base")
            kwargs: dict[str, Any] = {"vad_filter": True}
            if language.strip():
                kwargs["language"] = language.strip()
            segments, info = wm.transcribe(str(tmp_path), **kwargs)
            text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
            return {
                "text": text.strip(),
                "language": getattr(info, "language", language or "auto"),
                "engine": f"faster-whisper:{model or 'base'}",
            }
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass

    try:
        return await asyncio.to_thread(_run)
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="faster-whisper not installed; use browser SpeechRecognition fallback.",
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"STT failed: {exc}")


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1500)
    voice: str = "en-US-AndrewMultilingualNeural"
    rate: str = "+4%"


@router.post("/tts")
async def api_voice_tts(body: TtsRequest):
    clean = _clean_for_speech(body.text)
    if not clean:
        raise HTTPException(status_code=400, detail="No speakable text")

    TTS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(f"{body.voice}|{body.rate}|{clean}".encode("utf-8")).hexdigest()[:24]
    mp3_path = TTS_CACHE_DIR / f"{key}.mp3"
    wav_cache = TTS_CACHE_DIR / f"{key}.wav"
    if mp3_path.exists():
        return Response(content=mp3_path.read_bytes(), media_type="audio/mpeg")
    if wav_cache.exists():
        return Response(content=wav_cache.read_bytes(), media_type="audio/wav")

    # 1. Try edge-tts (zero-cost, high quality)
    try:
        import edge_tts  # type: ignore

        comm = edge_tts.Communicate(clean, voice=body.voice, rate=body.rate)
        audio_chunks: list[bytes] = []
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                audio_chunks.append(chunk["data"])
        audio_bytes = b"".join(audio_chunks)
        if audio_bytes:
            mp3_path.write_bytes(audio_bytes)
            return Response(content=audio_bytes, media_type="audio/mpeg")
    except ImportError:
        pass
    except Exception:
        pass

    # 2. Fallback to local Piper CLI if configured
    piper_bin = shutil.which("piper") or os.getenv("PIPER_BIN", "")
    piper_model = os.getenv("PIPER_MODEL_PATH", "")
    if piper_bin and piper_model and Path(piper_model).exists():
        wav_path = TTS_CACHE_DIR / f"{key}.wav"
        try:
            await asyncio.to_thread(
                subprocess.run,
                [piper_bin, "--model", piper_model, "--output_file", str(wav_path)],
                input=clean.encode("utf-8"),
                check=True,
                capture_output=True,
            )
            if wav_path.exists():
                return Response(content=wav_path.read_bytes(), media_type="audio/wav")
        except Exception:
            pass

    # 3. Zero-cost offline Windows SAPI fallback (cached WAV on disk)
    if os.name == "nt":
        wav_path = TTS_CACHE_DIR / f"{key}.wav"
        if wav_path.exists():
            return Response(content=wav_path.read_bytes(), media_type="audio/wav")
        ps_script = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$s.Rate = 1; "
            f"$s.SetOutputToWaveFile('{str(wav_path).replace(chr(39), chr(39)*2)}'); "
            "$text = [Console]::In.ReadToEnd(); "
            "$s.Speak($text); "
            "$s.Dispose();"
        )
        try:
            await asyncio.to_thread(
                subprocess.run,
                ["powershell", "-NoProfile", "-Command", ps_script],
                input=clean.encode("utf-8"),
                check=True,
                capture_output=True,
                timeout=20,
            )
            if wav_path.exists() and wav_path.stat().st_size > 100:
                return Response(content=wav_path.read_bytes(), media_type="audio/wav")
        except Exception:
            pass

    raise HTTPException(
        status_code=503,
        detail="No backend TTS engine available (install edge-tts or configure PIPER_MODEL_PATH).",
    )
