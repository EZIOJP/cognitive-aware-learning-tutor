"""Google AI Edge MediaPipe Tasks manager for CALT Focus (:8000).

Provides:
- TextSummarizer (TL;DR and Key Points) — uses mp.tasks.text.TextSummarizer when
  available & model downloaded, with a clean offline extractive fallback.
- DecisionMaker (ChoiceQuestion / BooleanQuestion / ScoreQuestion) — uses
  mp.tasks.decision.DecisionMaker when available & model downloaded, with a
  calibrated cosine/keyword zero-decoding fallback.
- Model download manager with background progress and /unload to free RAM/VRAM.

Strictly read-only / analytics / learning only — NEVER couples to C++ SoftLand/Arm.
"""

from __future__ import annotations

import hashlib
import html
import json
import math
import re
import threading
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STUDY_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = STUDY_ROOT / "data" / "models" / "mediapipe"
MODELS_DIR.mkdir(parents=True, exist_ok=True)

# Behavior mirror for non-blocking Read Mode classification telemetry only
CALT_FOCUS_BEHAVIOR_DIR = (
    STUDY_ROOT.parent / "calt-focus" / "data" / "productivity" / "behavior"
)
READ_MODE_LOG = (
    CALT_FOCUS_BEHAVIOR_DIR / "read_mode_classifications.jsonl"
    if CALT_FOCUS_BEHAVIOR_DIR.exists()
    else STUDY_ROOT / "data" / "read_mode_classifications.jsonl"
)

MODEL_CATALOG: dict[str, dict[str, Any]] = {
    # ── Vision (Google MediaPipe Tasks) ────────────────────────────────────────
    "object_detector": {
        "filename": "efficientdet_lite0.tflite",
        "label": "Object Detector (EfficientDet-Lite0)",
        "size_mb": 4.4,
        "url": "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite",
        "task": "object_detector",
        "category": "vision",
        "used_by": "Body Care (chair, cup, bottle) & Vision",
    },
    "pose_landmarker": {
        "filename": "pose_landmarker_lite.task",
        "label": "Pose Landmarker (Lite)",
        "size_mb": 5.8,
        "url": "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
        "task": "pose_landmarker",
        "category": "vision",
        "used_by": "Body Care (sit/stand & posture)",
    },
    "hand_landmarker": {
        "filename": "hand_landmarker.task",
        "label": "Hand Landmarker (21 keypoints)",
        "size_mb": 7.8,
        "url": "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        "task": "hand_landmarker",
        "category": "vision",
        "used_by": "Hand tracking & air-canvas",
    },
    "face_landmarker": {
        "filename": "face_landmarker.task",
        "label": "Face Landmarker (478 mesh + blink)",
        "size_mb": 3.8,
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "task": "face_landmarker",
        "category": "vision",
        "used_by": "Eye-rest blink & attention check",
    },
    "gesture_recognizer": {
        "filename": "gesture_recognizer.task",
        "label": "Gesture Recognizer",
        "size_mb": 8.4,
        "url": "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
        "task": "gesture_recognizer",
        "category": "vision",
        "used_by": "Hands-free gesture controls",
    },
    "image_segmenter": {
        "filename": "selfie_segmenter.tflite",
        "label": "Selfie / Image Segmenter",
        "size_mb": 0.3,
        "url": "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite",
        "task": "image_segmenter",
        "category": "vision",
        "used_by": "Background blur & presence mask",
    },
    # ── Audio (Google MediaPipe Tasks) ─────────────────────────────────────────
    "audio_classifier": {
        "filename": "yamnet.tflite",
        "label": "Audio Classifier (YAMNet 521 classes)",
        "size_mb": 4.0,
        "url": "https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite",
        "task": "audio_classifier",
        "category": "audio",
        "used_by": "Ambient sound & speech detection",
    },
    # ── Text & Embeddings (LiteRT / MediaPipe) ─────────────────────────────────
    "decision_maker": {
        "filename": "embeddinggemma-2-text-270m.litertlm",
        "label": "Decision Maker (EmbeddingGemma-2 270M)",
        "size_mb": 163,
        "url": "https://huggingface.co/litert-community/embeddinggemma-2-text-270m-litert-lm/resolve/main/embeddinggemma-2-text-270m.litertlm",
        "task": "decision",
        "category": "text",
        "used_by": "Read Mode classification & routing",
    },
    "text_summarizer": {
        "filename": "summarization_quant_200m_2modes.litertlm",
        "label": "Text Summarizer (200M TL;DR + Key Points)",
        "size_mb": 200,
        "url": "https://huggingface.co/litert-community/MediaPipe-TextSummarizer-200M/resolve/main/summarization_quant_200m_2modes.litertlm",
        "task": "summarizer",
        "category": "text",
        "used_by": "Read Mode TL;DR & Key Points",
    },
    "universal_embedder": {
        "filename": "embeddinggemma-2-text-vision-440m.litertlm",
        "label": "Universal Embedder (Text + Vision 440M)",
        "size_mb": 376,
        "url": "https://huggingface.co/litert-community/embeddinggemma-2-text-vision-440m-litert-lm/resolve/main/embeddinggemma-2-text-vision-440m.litertlm",
        "task": "retrieval",
        "category": "text",
        "used_by": "Multimodal Notes & Math RAG",
    },
    "text_embedder": {
        "filename": "universal_sentence_encoder.tflite",
        "label": "Text Embedder (Universal Sentence Encoder)",
        "size_mb": 25,
        "url": "https://huggingface.co/litert-community/MediaPipe-TextEmbedder-Universal-Sentence-Encoder/resolve/main/universal_sentence_encoder.tflite",
        "task": "text_embedder",
        "category": "text",
        "used_by": "Notes semantic search & SRS dedupe",
    },
}

DEFAULT_CONTENT_CRITERIA: dict[str, str] = {
    "productive": (
        "Technical documentation, math, programming, data science, machine learning, "
        "university lectures, research papers, study notes, tutorials, bible study, "
        "sermons, engineering, problem solving, career learning."
    ),
    "neutral": (
        "General news, reference lookup, weather, utilities, email, calendar, "
        "everyday tools, shopping comparison, neutral informational articles."
    ),
    "distracting": (
        "Entertainment gossip, memes, short-form doomscrolling, gaming streams, "
        "celebrity drama, clickbait videos, mindless social media feeds, time-wasting."
    ),
}

DEFAULT_ROUTE_CRITERIA: dict[str, str] = {
    "notes_search": "Search or recall something from the user's personal notes, PDFs, or past lectures.",
    "math_solve": "Solve, verify, derive, or explain a math equation, calculus, linear algebra, or probability problem.",
    "quiz_gen": "Generate practice questions, flashcards, or test the user's understanding.",
    "sermon_lookup": "Transcribe or summarize a sermon, Bible study, or look up scripture verses.",
    "explain": "Teach or explain a new concept step by step.",
}

_STOPWORDS = frozenset({
    "the", "and", "for", "that", "this", "with", "from", "are", "was", "were",
    "have", "has", "had", "not", "but", "you", "your", "can", "will", "into",
    "about", "more", "when", "what", "which", "their", "there", "been", "being",
    "also", "than", "then", "them", "they", "some", "such", "only", "very",
    "just", "like", "over", "after", "before", "most", "other", "should", "could",
})


def _tokenize(text: str) -> list[str]:
    return [
        w for w in re.findall(r"[a-z0-9]+", text.lower())
        if len(w) >= 2 and w not in _STOPWORDS
    ]


def _cosine_bow(a: str, b: str) -> float:
    ta, tb = _tokenize(a), _tokenize(b)
    if not ta or not tb:
        return 0.0
    ca: dict[str, int] = {}
    cb: dict[str, int] = {}
    for w in ta:
        ca[w] = ca.get(w, 0) + 1
    for w in tb:
        cb[w] = cb.get(w, 0) + 1
    dot = sum(v * cb.get(k, 0) for k, v in ca.items())
    na = math.sqrt(sum(v * v for v in ca.values()))
    nb = math.sqrt(sum(v * v for v in cb.values()))
    return dot / (na * nb) if na and nb else 0.0


def _softmax(scores: dict[str, float], temperature: float = 0.18) -> dict[str, float]:
    if not scores:
        return {}
    mx = max(scores.values())
    exps = {k: math.exp((v - mx) / max(temperature, 1e-4)) for k, v in scores.items()}
    total = sum(exps.values()) or 1.0
    return {k: round(v / total, 4) for k, v in exps.items()}


def fetch_readable_url(url: str, max_chars: int = 24000) -> tuple[str, str]:
    """Fetch a webpage and strip HTML chrome into clean readable text + title."""
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "CALT-Focus-ReadMode/1.0"},
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        raw = resp.read(1_500_000).decode("utf-8", errors="replace")
    m_title = re.search(r"<title[^>]*>(.*?)</title>", raw, re.I | re.S)
    title = html.unescape(re.sub(r"\s+", " ", m_title.group(1)).strip()) if m_title else url
    cleaned = re.sub(r"<(script|style|noscript|svg|nav|footer|header)[^>]*>[\s\S]*?</\1>", " ", raw, flags=re.I)
    cleaned = re.sub(r"<(br|p|div|li|h[1-6]|tr)[^>]*>", "\n", cleaned, flags=re.I)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in cleaned.splitlines()]
    lines = [ln for ln in lines if len(ln) >= 25 or ln.endswith(".")]
    return title, "\n".join(lines)[:max_chars]


class EdgeAiManager:
    """Singleton manager for MediaPipe DecisionMaker & TextSummarizer + fallbacks."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._decision_task: Any = None
        self._summarizer_task: Any = None
        self._text_embedder_task: Any = None
        self._loaded_tasks: dict[str, Any] = {}
        self._active_delegate: str = "CPU"
        self._downloads: dict[str, dict[str, Any]] = {}

    def model_path(self, key: str) -> Path:
        meta = MODEL_CATALOG[key]
        return MODELS_DIR / meta["filename"]

    def _mp_capabilities(self) -> dict[str, Any]:
        try:
            import mediapipe as mp  # type: ignore

            tasks = getattr(mp, "tasks", None)
            text_mod = getattr(tasks, "text", None) if tasks else None
            return {
                "installed": True,
                "version": getattr(mp, "__version__", "unknown"),
                "has_decision_maker": hasattr(tasks, "decision") if tasks else False,
                "has_text_summarizer": hasattr(text_mod, "TextSummarizer") if text_mod else False,
                "has_text_embedder": hasattr(text_mod, "TextEmbedder") if text_mod else False,
                "has_retrieval": hasattr(tasks, "retrieval") if tasks else False,
            }
        except Exception as exc:
            return {
                "installed": False,
                "version": None,
                "error": str(exc),
                "has_decision_maker": False,
                "has_text_summarizer": False,
                "has_text_embedder": False,
                "has_retrieval": False,
            }

    def _body_care_active(self) -> bool:
        bc = CALT_FOCUS_BEHAVIOR_DIR / "body_care.json"
        if not bc.is_file():
            return False
        try:
            age = datetime.now(timezone.utc).timestamp() - bc.stat().st_mtime
            return age < 25.0
        except OSError:
            return False

    def _is_loaded(self, key: str) -> bool:
        if key == "decision_maker":
            return self._decision_task is not None
        if key == "text_summarizer":
            return self._summarizer_task is not None
        if key == "text_embedder":
            return self._text_embedder_task is not None
        return key in self._loaded_tasks

    def status(self) -> dict[str, Any]:
        models: dict[str, Any] = {}
        loaded_map: dict[str, bool] = {}
        running_models: list[dict[str, Any]] = []
        downloaded_count = 0
        total_bytes = 0
        bc_live = self._body_care_active()

        for key, meta in MODEL_CATALOG.items():
            p = self.model_path(key)
            present = p.is_file() and p.stat().st_size > 1024
            size_b = p.stat().st_size if p.is_file() else 0
            if present:
                downloaded_count += 1
                total_bytes += size_b
            in_ram = self._is_loaded(key)
            sidecar_live = bc_live and key in ("pose_landmarker", "object_detector")
            is_running = in_ram or sidecar_live
            loaded_map[key] = is_running
            if is_running:
                running_models.append({
                    "key": key,
                    "label": meta["label"],
                    "category": meta.get("category", "text"),
                    "source": "body_care_sidecar" if sidecar_live and not in_ram else "in_ram",
                })
            dl = self._downloads.get(key)
            models[key] = {
                "label": meta["label"],
                "filename": meta["filename"],
                "size_mb": meta["size_mb"],
                "category": meta.get("category", "text"),
                "used_by": meta.get("used_by", ""),
                "present": present,
                "loaded": in_ram,
                "sidecar_active": sidecar_live,
                "running": is_running,
                "bytes": size_b,
                "download": dl,
            }
        return {
            "mediapipe": self._mp_capabilities(),
            "active_delegate": self._active_delegate,
            "loaded": loaded_map,
            "active_summary": {
                "total_models": len(MODEL_CATALOG),
                "downloaded_count": downloaded_count,
                "loaded_count": len(running_models),
                "total_disk_mb": round(total_bytes / (1024 * 1024), 1),
                "running_models": running_models,
            },
            "models_dir": str(MODELS_DIR),
            "models": models,
        }

    def load_model(self, key: str) -> dict[str, Any]:
        """Warm/load a downloaded MediaPipe model into RAM."""
        if key not in MODEL_CATALOG:
            raise ValueError(f"Unknown model key: {key}")
        p = self.model_path(key)
        if not (p.is_file() and p.stat().st_size > 1024):
            raise ValueError(f"Model '{key}' is not downloaded yet.")

        with self._lock:
            if self._is_loaded(key):
                return {"ok": True, "model_key": key, "loaded": True, "message": "Already loaded."}
            try:
                import mediapipe as mp  # type: ignore

                BaseOptions = mp.tasks.BaseOptions
                opts = BaseOptions(model_asset_path=str(p))
                if key == "object_detector":
                    inst = mp.tasks.vision.ObjectDetector.create_from_options(
                        mp.tasks.vision.ObjectDetectorOptions(base_options=opts, max_results=5)
                    )
                elif key == "pose_landmarker":
                    inst = mp.tasks.vision.PoseLandmarker.create_from_options(
                        mp.tasks.vision.PoseLandmarkerOptions(base_options=opts)
                    )
                elif key == "hand_landmarker":
                    inst = mp.tasks.vision.HandLandmarker.create_from_options(
                        mp.tasks.vision.HandLandmarkerOptions(base_options=opts, num_hands=2)
                    )
                elif key == "face_landmarker":
                    inst = mp.tasks.vision.FaceLandmarker.create_from_options(
                        mp.tasks.vision.FaceLandmarkerOptions(base_options=opts, num_faces=1)
                    )
                elif key == "gesture_recognizer":
                    inst = mp.tasks.vision.GestureRecognizer.create_from_options(
                        mp.tasks.vision.GestureRecognizerOptions(base_options=opts)
                    )
                elif key == "image_segmenter":
                    inst = mp.tasks.vision.ImageSegmenter.create_from_options(
                        mp.tasks.vision.ImageSegmenterOptions(base_options=opts)
                    )
                elif key == "audio_classifier":
                    inst = mp.tasks.audio.AudioClassifier.create_from_options(
                        mp.tasks.audio.AudioClassifierOptions(base_options=opts, max_results=5)
                    )
                elif key == "text_embedder":
                    self._text_embedder_task = mp.tasks.text.TextEmbedder.create_from_options(
                        mp.tasks.text.TextEmbedderOptions(base_options=opts)
                    )
                    return {"ok": True, "model_key": key, "loaded": True}
                else:
                    # LiteRT-LM models (decision_maker, text_summarizer, universal_embedder) load on first inference
                    self._loaded_tasks[key] = {"path": str(p), "ready": True}
                    return {"ok": True, "model_key": key, "loaded": True}

                self._loaded_tasks[key] = inst
                return {"ok": True, "model_key": key, "loaded": True}
            except Exception as exc:
                raise RuntimeError(f"Failed to load {key}: {exc}") from exc

    def delete_model(self, key: str) -> dict[str, Any]:
        """Unload model from RAM and remove its file from disk."""
        if key not in MODEL_CATALOG:
            raise ValueError(f"Unknown model key: {key}")
        self.unload(key)
        p = self.model_path(key)
        removed = False
        if p.exists():
            p.unlink()
            removed = True
        self._downloads.pop(key, None)
        return {"ok": True, "model_key": key, "removed": removed}

    def start_download(self, key: str) -> dict[str, Any]:
        if key not in MODEL_CATALOG:
            raise ValueError(f"Unknown model key: {key}")
        existing = self._downloads.get(key)
        if existing and existing.get("status") == "downloading":
            return existing
        meta = MODEL_CATALOG[key]
        state = {"status": "downloading", "progress": 0.0, "downloaded_bytes": 0, "total_bytes": 0, "error": None}
        self._downloads[key] = state

        def _worker() -> None:
            dest = self.model_path(key)
            part = dest.with_suffix(dest.suffix + ".part")
            try:
                req = urllib.request.Request(meta["url"], headers={"User-Agent": "CALT-Focus/1.0"})
                with urllib.request.urlopen(req, timeout=60) as resp:
                    total = int(resp.headers.get("Content-Length") or 0)
                    state["total_bytes"] = total
                    done = 0
                    with part.open("wb") as f:
                        while True:
                            chunk = resp.read(256 * 1024)
                            if not chunk:
                                break
                            f.write(chunk)
                            done += len(chunk)
                            state["downloaded_bytes"] = done
                            if total > 0:
                                state["progress"] = round(min(1.0, done / total), 4)
                part.replace(dest)
                state["status"] = "ready"
                state["progress"] = 1.0
            except Exception as exc:
                state["status"] = "error"
                state["error"] = str(exc)
                if part.exists():
                    try:
                        part.unlink()
                    except OSError:
                        pass

        threading.Thread(target=_worker, daemon=True).start()
        return state

    def unload(self, target: str = "all") -> dict[str, Any]:
        with self._lock:
            freed: list[str] = []
            if target in ("all", "decision_maker") and self._decision_task is not None:
                try:
                    self._decision_task.close()
                except Exception:
                    pass
                self._decision_task = None
                freed.append("decision_maker")
            if target in ("all", "text_summarizer") and self._summarizer_task is not None:
                try:
                    self._summarizer_task.close()
                except Exception:
                    pass
                self._summarizer_task = None
                freed.append("text_summarizer")
            if target in ("all", "text_embedder") and self._text_embedder_task is not None:
                try:
                    self._text_embedder_task.close()
                except Exception:
                    pass
                self._text_embedder_task = None
                freed.append("text_embedder")
            keys_to_drop = (
                list(self._loaded_tasks.keys())
                if target == "all"
                else ([target] if target in self._loaded_tasks else [])
            )
            for k in keys_to_drop:
                inst = self._loaded_tasks.pop(k, None)
                if inst is not None and hasattr(inst, "close"):
                    try:
                        inst.close()
                    except Exception:
                        pass
                freed.append(k)
            return {"ok": True, "unloaded": freed}

    def _ensure_text_embedder(self) -> Any:
        with self._lock:
            if self._text_embedder_task is not None:
                return self._text_embedder_task
            p = self.model_path("text_embedder")
            if not p.is_file():
                return None
            try:
                import mediapipe as mp  # type: ignore

                opts = mp.tasks.text.TextEmbedderOptions(
                    base_options=mp.tasks.BaseOptions(model_asset_path=str(p)),
                    l2_normalize=True,
                )
                self._text_embedder_task = mp.tasks.text.TextEmbedder.create_from_options(opts)
                self._active_delegate = "CPU"
                return self._text_embedder_task
            except Exception:
                return None

    def _ensure_decision_maker(self) -> Any:
        with self._lock:
            if self._decision_task is not None:
                return self._decision_task
            p = self.model_path("decision_maker")
            if not p.is_file():
                return None
            try:
                import mediapipe as mp  # type: ignore

                dm_mod = getattr(mp.tasks, "decision", None)
                if dm_mod is None:
                    return None
                for delegate_name in ("GPU", "CPU"):
                    try:
                        delegate = getattr(mp.tasks.BaseOptions.Delegate, delegate_name, None)
                        base = mp.tasks.BaseOptions(
                            model_asset_path=str(p),
                            **({"delegate": delegate} if delegate is not None else {}),
                        )
                        opts = dm_mod.DecisionMakerOptions(base_options=base, max_num_tokens=512)
                        self._decision_task = dm_mod.DecisionMaker.create_from_options(opts)
                        self._active_delegate = delegate_name
                        return self._decision_task
                    except Exception:
                        continue
            except Exception:
                return None
            return None

    def _ensure_summarizer(self) -> Any:
        with self._lock:
            if self._summarizer_task is not None:
                return self._summarizer_task
            p = self.model_path("text_summarizer")
            if not p.is_file():
                return None
            try:
                import mediapipe as mp  # type: ignore

                ts_cls = getattr(mp.tasks.text, "TextSummarizer", None)
                ts_opts = getattr(mp.tasks.text, "TextSummarizerOptions", None)
                if ts_cls is None or ts_opts is None:
                    return None
                opts = ts_opts(
                    base_options=mp.tasks.BaseOptions(model_asset_path=str(p)),
                    max_num_tokens=512,
                )
                self._summarizer_task = ts_cls.create_from_options(opts)
                return self._summarizer_task
            except Exception:
                return None

    def summarize(self, text: str, mode: str = "tldr", max_points: int = 5) -> dict[str, Any]:
        """Summarize text using MediaPipe TextSummarizer or extractive offline fallback."""
        clean = re.sub(r"\s+", " ", text or "").strip()
        if not clean:
            return {"summary": "", "points": [], "mode": mode, "engine": "empty"}

        task = self._ensure_summarizer()
        if task is not None:
            try:
                res = task.summarize(clean[:12000])
                summary_text = getattr(res, "summary", str(res)).strip()
                points = [
                    ln.lstrip("-•* ").strip()
                    for ln in summary_text.splitlines()
                    if ln.strip()
                ]
                return {
                    "summary": summary_text,
                    "points": points if mode == "key_points" else [],
                    "mode": mode,
                    "engine": "mediapipe:TextSummarizer",
                }
            except Exception:
                pass

        # Clean offline extractive summarizer (sentence TF-IDF + position boost)
        raw_sents = re.split(r"(?<=[.!?])\s+|\n+", text.strip())
        sents = [re.sub(r"\s+", " ", s).strip() for s in raw_sents if len(s.strip()) >= 30]
        if not sents:
            return {
                "summary": clean[:400],
                "points": [clean[:240]],
                "mode": mode,
                "engine": "extractive:offline",
            }

        freqs: dict[str, int] = {}
        for s in sents:
            for w in _tokenize(s):
                freqs[w] = freqs.get(w, 0) + 1
        max_f = max(freqs.values(), default=1)

        scored: list[tuple[float, int, str]] = []
        for idx, s in enumerate(sents):
            toks = _tokenize(s)
            if not toks:
                continue
            tf_score = sum(freqs.get(w, 0) / max_f for w in set(toks)) / math.sqrt(len(toks) + 2)
            pos_boost = 1.25 if idx < 2 else (1.08 if idx == len(sents) - 1 else 1.0)
            scored.append((tf_score * pos_boost, idx, s))

        k = max(1, min(max_points if mode == "key_points" else 3, len(scored)))
        top = sorted(sorted(scored, key=lambda x: x[0], reverse=True)[:k], key=lambda x: x[1])
        chosen = [s for _, _, s in top]
        summary_text = "\n".join(f"- {s}" for s in chosen) if mode == "key_points" else " ".join(chosen)
        return {
            "summary": summary_text,
            "points": chosen,
            "mode": mode,
            "engine": "extractive:offline",
        }

    def evaluate_choice(
        self,
        context: str,
        criteria: dict[str, str],
    ) -> dict[str, Any]:
        """Deterministic single-pass choice classification (DecisionMaker + fallback)."""
        if not criteria:
            raise ValueError("criteria must be non-empty")

        dm = self._ensure_decision_maker()
        if dm is not None:
            try:
                import mediapipe as mp  # type: ignore

                q = mp.tasks.decision.ChoiceQuestion(criteria=criteria)
                res = dm.evaluate_choice(context[:6000], q)
                probs = dict(getattr(res, "probabilities", {}) or {})
                selected = getattr(res, "selected_key", None) or max(probs, key=probs.get)
                return {
                    "selected_key": selected,
                    "probabilities": {k: round(float(v), 4) for k, v in probs.items()},
                    "confidence": round(float(getattr(res, "confidence", probs.get(selected, 0.0))), 4),
                    "engine": f"mediapipe:DecisionMaker({self._active_delegate})",
                }
            except Exception:
                pass

        # Tier 2: MediaPipe TextEmbedder cosine similarity if downloaded
        emb = self._ensure_text_embedder()
        if emb is not None:
            try:
                import mediapipe as mp  # type: ignore

                ctx_vec = emb.embed(context[:4000]).embeddings[0]
                raw_scores: dict[str, float] = {}
                for key, desc in criteria.items():
                    desc_vec = emb.embed(desc).embeddings[0]
                    raw_scores[key] = float(
                        mp.tasks.text.TextEmbedder.cosine_similarity(ctx_vec, desc_vec)
                    )
                probs = _softmax(raw_scores, temperature=0.12)
                selected = max(probs, key=probs.get)
                return {
                    "selected_key": selected,
                    "probabilities": probs,
                    "confidence": probs[selected],
                    "engine": "mediapipe:TextEmbedder",
                }
            except Exception:
                pass

        # Tier 3: Instant zero-dependency lexical cosine fallback
        raw_scores = {k: _cosine_bow(context, desc) for k, desc in criteria.items()}
        if max(raw_scores.values(), default=0.0) <= 0.0:
            selected = "neutral" if "neutral" in criteria else next(iter(criteria))
            probs = {k: round(1.0 / len(criteria), 4) for k in criteria}
            return {
                "selected_key": selected,
                "probabilities": probs,
                "confidence": probs[selected],
                "engine": "lexical:offline",
            }
        probs = _softmax(raw_scores, temperature=0.12)
        selected = max(probs, key=probs.get)
        return {
            "selected_key": selected,
            "probabilities": probs,
            "confidence": probs[selected],
            "engine": "lexical:offline",
        }

    def log_content_classification(
        self,
        *,
        title: str,
        url: str,
        label: str,
        confidence: float,
        probabilities: dict[str, float],
        engine: str,
        summary_snippet: str = "",
    ) -> None:
        """Append non-blocking read-mode classification telemetry (analytics only)."""
        READ_MODE_LOG.parent.mkdir(parents=True, exist_ok=True)
        rec = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "title": title[:200],
            "url": url[:500],
            "url_hash": hashlib.sha256(url.encode("utf-8")).hexdigest()[:12] if url else "",
            "label": label,
            "confidence": confidence,
            "probabilities": probabilities,
            "engine": engine,
            "summary": summary_snippet[:240],
            "blocking": False,
        }
        with READ_MODE_LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")


edge_ai = EdgeAiManager()
