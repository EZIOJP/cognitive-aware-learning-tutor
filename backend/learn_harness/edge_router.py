"""FastAPI router for Google AI Edge MediaPipe Tasks (/api/edge/*).

Read Mode summarization + non-blocking content classification + intent routing.
Never couples to C++ SoftLand/Arm blocking.
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.learn_harness.edge_ai import (
    DEFAULT_CONTENT_CRITERIA,
    DEFAULT_ROUTE_CRITERIA,
    edge_ai,
    fetch_readable_url,
)

router = APIRouter(prefix="/api/edge", tags=["mediapipe-edge"])


class DownloadRequest(BaseModel):
    model_key: str = Field(..., min_length=1)


class UnloadRequest(BaseModel):
    target: str = "all"


class SummarizeRequest(BaseModel):
    text: str = ""
    url: str = ""
    mode: str = Field("tldr", pattern="^(tldr|key_points)$")
    classify: bool = True
    log_telemetry: bool = True


class ClassifyContentRequest(BaseModel):
    title: str = ""
    url: str = ""
    text: str = Field(..., min_length=1)
    criteria: dict[str, str] | None = None
    log_telemetry: bool = True


class RouteRequest(BaseModel):
    utterance: str = Field(..., min_length=1)
    criteria: dict[str, str] | None = None


@router.get("/status")
async def edge_status() -> dict[str, Any]:
    return edge_ai.status()


@router.post("/models/download")
async def edge_download_model(body: DownloadRequest) -> dict[str, Any]:
    try:
        state = edge_ai.start_download(body.model_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "model_key": body.model_key, "download": state}


@router.post("/models/load")
async def edge_load_model(body: DownloadRequest) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(edge_ai.load_model, body.model_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.delete("/models/{model_key}")
async def edge_delete_model(model_key: str) -> dict[str, Any]:
    try:
        return edge_ai.delete_model(model_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/unload")
async def edge_unload(body: UnloadRequest | None = None) -> dict[str, Any]:
    target = body.target if body else "all"
    return edge_ai.unload(target)


@router.post("/summarize")
async def edge_summarize(body: SummarizeRequest) -> dict[str, Any]:
    title = ""
    text = (body.text or "").strip()
    if body.url and not text:
        try:
            title, text = await asyncio.to_thread(fetch_readable_url, body.url.strip())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not fetch URL: {exc}") from exc
    if not text:
        raise HTTPException(status_code=400, detail="Provide either text or a readable URL.")

    summary_res = await asyncio.to_thread(edge_ai.summarize, text, body.mode)
    classification = None
    if body.classify:
        ctx = f"{title}\n{summary_res['summary'] or text[:1500]}".strip()
        classification = await asyncio.to_thread(
            edge_ai.evaluate_choice, ctx, DEFAULT_CONTENT_CRITERIA
        )
        if body.log_telemetry:
            edge_ai.log_content_classification(
                title=title or text[:80],
                url=body.url.strip(),
                label=classification["selected_key"],
                confidence=classification["confidence"],
                probabilities=classification["probabilities"],
                engine=classification["engine"],
                summary_snippet=summary_res["summary"],
            )
    return {
        "title": title,
        "char_count": len(text),
        **summary_res,
        "classification": classification,
        "blocking": False,
    }


@router.post("/classify-content")
async def edge_classify_content(body: ClassifyContentRequest) -> dict[str, Any]:
    criteria = body.criteria or DEFAULT_CONTENT_CRITERIA
    ctx = f"{body.title}\n{body.url}\n{body.text}".strip()
    res = await asyncio.to_thread(edge_ai.evaluate_choice, ctx, criteria)
    if body.log_telemetry:
        edge_ai.log_content_classification(
            title=body.title or body.text[:80],
            url=body.url,
            label=res["selected_key"],
            confidence=res["confidence"],
            probabilities=res["probabilities"],
            engine=res["engine"],
        )
    return {**res, "blocking": False}


@router.post("/route")
async def edge_route(body: RouteRequest) -> dict[str, Any]:
    criteria = body.criteria or DEFAULT_ROUTE_CRITERIA
    return await asyncio.to_thread(edge_ai.evaluate_choice, body.utterance, criteria)
