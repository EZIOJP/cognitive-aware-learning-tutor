"""Provider-agnostic streaming LLM router for LearnHarness.

Supports Gemini, OpenRouter, NVIDIA NIM, OpenAI-compatible, and optional local Ollama.
"""

from __future__ import annotations

import json
import os
from typing import Any, AsyncIterator

import httpx

from backend.config import get_settings


def _env(*names: str) -> str:
    s = get_settings()
    attr_map = {
        "GEMINI_API_KEY": "llm_cloud_api_key",
        "LLM_CLOUD_API_KEY": "llm_cloud_api_key",
        "LLM_OPENROUTER_API_KEY": "llm_openrouter_api_key",
        "OPENROUTER_API_KEY": "llm_openrouter_api_key",
        "OLLAMA_URL": "ollama_url",
        "OLLAMA_MODEL": "ollama_model",
    }
    for n in names:
        v = (os.getenv(n) or "").strip()
        if v:
            return v
        attr = attr_map.get(n)
        if attr and hasattr(s, attr):
            sv = str(getattr(s, attr) or "").strip()
            if sv:
                return sv
    return ""


def list_providers() -> list[dict[str, Any]]:
    gemini_key = _env("GEMINI_API_KEY", "LLM_CLOUD_API_KEY")
    openrouter_key = _env("LLM_OPENROUTER_API_KEY", "OPENROUTER_API_KEY")
    nvidia_key = _env("NVIDIA_API_KEY", "NGC_API_KEY")
    openai_key = _env("OPENAI_API_KEY")
    ollama_url = _env("OLLAMA_URL") or "http://127.0.0.1:11434"
    ollama_enabled = os.getenv("OLLAMA_ENABLED", "0").strip().lower() in ("1", "true", "yes")

    return [
        {
            "id": "gemini",
            "label": "Google Gemini",
            "configured": bool(gemini_key),
            "default_model": os.getenv("LEARN_GEMINI_MODEL")
            or os.getenv("GEMINI_MODEL")
            or "gemini-3.5-flash-lite",
        },
        {
            "id": "openrouter",
            "label": "OpenRouter",
            "configured": bool(openrouter_key),
            "default_model": os.getenv("LEARN_OPENROUTER_MODEL", "google/gemini-2.5-flash"),
        },
        {
            "id": "nvidia",
            "label": "NVIDIA NIM",
            "configured": bool(nvidia_key),
            "default_model": os.getenv("LEARN_NVIDIA_MODEL", "meta/llama-3.3-70b-instruct"),
        },
        {
            "id": "openai",
            "label": "OpenAI-Compatible",
            "configured": bool(openai_key),
            "default_model": os.getenv("LEARN_OPENAI_MODEL", "gpt-4o-mini"),
        },
        {
            "id": "ollama",
            "label": f"Local Ollama ({ollama_url})",
            "configured": ollama_enabled,
            "default_model": _env("OLLAMA_MODEL") or "qwen2.5:7b",
        },
    ]


def resolve_provider(requested: str = "auto", model: str = "") -> tuple[str, str]:
    providers = {p["id"]: p for p in list_providers()}
    if requested and requested != "auto" and requested in providers:
        chosen = providers[requested]
        return requested, (model.strip() or chosen["default_model"])

    for pid in ("gemini", "openrouter", "nvidia", "openai", "ollama"):
        if providers[pid]["configured"]:
            return pid, (model.strip() or providers[pid]["default_model"])

    return "none", ""


async def _stream_openai_compat(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.4,
    extra_headers: dict[str, str] | None = None,
) -> AsyncIterator[str]:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if extra_headers:
        headers.update(extra_headers)

    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "stream": True,
    }
    url = f"{base_url.rstrip('/')}/chat/completions"
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
        async with client.stream("POST", url, headers=headers, json=payload) as resp:
            if resp.status_code >= 400:
                body = (await resp.aread()).decode("utf-8", errors="replace")[:400]
                raise RuntimeError(f"LLM HTTP {resp.status_code}: {body}")
            async for line in resp.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    obj = json.loads(data)
                    delta = obj["choices"][0].get("delta", {}).get("content")
                    if delta:
                        yield delta
                except Exception:
                    continue


async def _stream_gemini(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.4,
) -> AsyncIterator[str]:
    import asyncio

    system_parts = [m["content"] for m in messages if m["role"] == "system"]
    contents: list[dict[str, Any]] = []
    for m in messages:
        if m["role"] == "system":
            continue
        role = "model" if m["role"] == "assistant" else "user"
        contents.append({"role": role, "parts": [{"text": m["content"]}]})

    payload: dict[str, Any] = {
        "contents": contents,
        "generationConfig": {"temperature": temperature},
    }
    if system_parts:
        payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}

    candidates = [model]
    for fb in ("gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.0-flash"):
        if fb not in candidates:
            candidates.append(fb)

    last_err = ""
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
        for attempt_idx, cand_model in enumerate(candidates):
            url = (
                f"https://generativelanguage.googleapis.com/v1beta/models/{cand_model}"
                f":streamGenerateContent?alt=sse&key={api_key}"
            )
            yielded_any = False
            async with client.stream("POST", url, json=payload) as resp:
                if resp.status_code in (429, 503, 404):
                    body = (await resp.aread()).decode("utf-8", errors="replace")[:400]
                    last_err = f"Gemini HTTP {resp.status_code} ({cand_model}): {body}"
                    if attempt_idx < len(candidates) - 1:
                        await asyncio.sleep(1.0)
                        continue
                    raise RuntimeError(last_err)
                if resp.status_code >= 400:
                    body = (await resp.aread()).decode("utf-8", errors="replace")[:400]
                    raise RuntimeError(f"Gemini HTTP {resp.status_code}: {body}")
                async for line in resp.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    try:
                        obj = json.loads(data)
                        for cand in obj.get("candidates", []):
                            for part in cand.get("content", {}).get("parts", []):
                                text = part.get("text")
                                if text:
                                    yielded_any = True
                                    yield text
                    except Exception:
                        continue
            if yielded_any:
                return
    if last_err:
        raise RuntimeError(last_err)


async def stream_chat(
    messages: list[dict[str, str]],
    *,
    provider: str = "auto",
    model: str = "",
    temperature: float = 0.4,
) -> AsyncIterator[str]:
    pid, resolved_model = resolve_provider(provider, model)

    if pid == "gemini":
        key = _env("GEMINI_API_KEY", "LLM_CLOUD_API_KEY")
        async for chunk in _stream_gemini(key, resolved_model, messages, temperature=temperature):
            yield chunk
        return

    if pid == "openrouter":
        key = _env("LLM_OPENROUTER_API_KEY", "OPENROUTER_API_KEY")
        async for chunk in _stream_openai_compat(
            "https://openrouter.ai/api/v1",
            key,
            resolved_model,
            messages,
            temperature=temperature,
            extra_headers={"HTTP-Referer": "https://calt-focus.local", "X-Title": "CALT LearnHarness"},
        ):
            yield chunk
        return

    if pid == "nvidia":
        key = _env("NVIDIA_API_KEY", "NGC_API_KEY")
        async for chunk in _stream_openai_compat(
            "https://integrate.api.nvidia.com/v1",
            key,
            resolved_model,
            messages,
            temperature=temperature,
        ):
            yield chunk
        return

    if pid == "openai":
        key = _env("OPENAI_API_KEY")
        base = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1")
        async for chunk in _stream_openai_compat(
            base, key, resolved_model, messages, temperature=temperature
        ):
            yield chunk
        return

    if pid == "ollama":
        base = (_env("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
        if not base.endswith("/v1"):
            base = f"{base}/v1"
        async for chunk in _stream_openai_compat(
            base, "", resolved_model, messages, temperature=temperature
        ):
            yield chunk
        return

    raise RuntimeError(
        "No LLM provider configured. Set GEMINI_API_KEY, LLM_OPENROUTER_API_KEY, "
        "NVIDIA_API_KEY, OPENAI_API_KEY, or OLLAMA_ENABLED=1 in your backend .env."
    )
