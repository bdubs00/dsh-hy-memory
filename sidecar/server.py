#!/usr/bin/env python3
"""
Local loopback-only Hy-Memory cognitive memory sidecar for DeepSeek Harness (DSH).
Binds strictly to 127.0.0.1:8788 and uses Qwen4-35B-A3B + embeddinggemma-2 on LXC 132.
"""

from __future__ import annotations

import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, Field

DATA_ROOT = Path(os.environ.get("DSH_HY_MEMORY_DIR", os.path.expanduser("~/.dsh/hy-memory/data"))).resolve()
DATA_ROOT.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("HY_MEMORY_HOME", str(DATA_ROOT))

LLM_BASE_URL = os.environ.get("MEMORY_LLM_BASE_URL", "http://192.168.50.141:8000/v1").strip()
LLM_MODEL = os.environ.get("MEMORY_LLM_MODEL", "Qwen4-35B-A3B").strip()
LLM_API_KEY = os.environ.get("MEMORY_LLM_API_KEY", "local").strip()

EMBED_BASE_URL = os.environ.get("MEMORY_EMBEDDER_BASE_URL", LLM_BASE_URL).strip()
EMBED_MODEL = os.environ.get("MEMORY_EMBEDDER_MODEL", "embeddinggemma-2").strip()
EMBED_API_KEY = os.environ.get("MEMORY_EMBEDDER_API_KEY", "local").strip()
EMBED_DIMS = int(os.environ.get("MEMORY_EMBEDDING_DIMS", "768"))
MEMORY_MODE = os.environ.get("MEMORY_MODE", "pro").strip()

from hy_memory import HyMemoryClient  # noqa: E402

_client: Optional[HyMemoryClient] = None


def build_client() -> HyMemoryClient:
    chroma_dir = DATA_ROOT / "chroma"
    chroma_dir.mkdir(parents=True, exist_ok=True)
    cfg: Dict[str, Any] = {
        "mode": MEMORY_MODE,
        "llm": {
            "provider": "openai",
            "model": LLM_MODEL,
            "api_key": LLM_API_KEY,
            "base_url": LLM_BASE_URL,
            "extra_body": {"reasoning_effort": "none"},
            "timeout": 45,
        },
        "embedder": {
            "provider": "openai",
            "model": EMBED_MODEL,
            "api_key": EMBED_API_KEY,
            "base_url": EMBED_BASE_URL,
            "embedding_dims": EMBED_DIMS,
            "timeout": 20,
        },
        "vector_store": {
            "provider": "chroma",
            "persist_directory": str(chroma_dir),
            "embedding_dims": EMBED_DIMS,
            "on_disk": True,
        },
        "cache": {
            "backend": "sqlite",
            "db_path": str(DATA_ROOT / "cache.db"),
        },
        "history": {
            "enable": True,
            "db_path": str(DATA_ROOT / "history.db"),
        },
        "coding": {
            "enable": True,
            "db_path": str(DATA_ROOT / "coding.db"),
        },
    }
    return HyMemoryClient.from_config(cfg, mode=MEMORY_MODE)


def get_client() -> HyMemoryClient:
    if _client is None:
        raise HTTPException(status_code=503, detail="HyMemoryClient is not initialized yet.")
    return _client


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _client
    _client = build_client()
    try:
        yield
    finally:
        if _client is not None:
            try:
                _client.close()
            except Exception:
                pass
            _client = None


app = FastAPI(title="DSH Hy-Memory Sidecar", version="0.1.0", lifespan=lifespan)

_MEMORY_PREFIX_RE = re.compile(r"^Memory:\s*", re.IGNORECASE)
_WHEN_SUFFIX_RE = re.compile(r"\nWhen:\s*[^\n]+\s*$", re.IGNORECASE)


def clean_memory_text(raw: Any) -> str:
    text = str(raw or "").strip()
    text = _MEMORY_PREFIX_RE.sub("", text)
    text = _WHEN_SUFFIX_RE.sub("", text)
    return text.strip()


def classify_scope(scope_id: str) -> Dict[str, str]:
    s = str(scope_id or "global")
    if s == "global":
        return {"scopeId": s, "scopeKind": "global", "scopeLabel": "Global"}
    if s.startswith("ag__"):
        slug = s[4:]
        return {"scopeId": s, "scopeKind": "agent", "scopeLabel": f"Agent: {slug}"}
    if s.startswith("ws__"):
        rest = s[4:]
        # format: ws__<label>__<hash8> or ws__<slug>
        parts = rest.rsplit("__", 1)
        label = parts[0] if len(parts) == 2 else rest
        return {"scopeId": s, "scopeKind": "workspace", "scopeLabel": f"Workspace: {label}"}
    return {"scopeId": s, "scopeKind": "custom", "scopeLabel": s}


def normalize_entry(item: Dict[str, Any], default_scope: str = "global", kind_hint: str = "chat") -> Dict[str, Any]:
    mem_id = str(item.get("memory_id") or item.get("id") or "")
    raw_content = item.get("content") or item.get("experience") or item.get("summary") or item.get("text") or ""
    scope_id = str(item.get("user_id") or default_scope or "global")
    scope_info = classify_scope(scope_id)
    ts = item.get("gmt_created") or item.get("memory_at") or item.get("created_at") or int(time.time())
    if isinstance(ts, (int, float)):
        created_ts = int(ts * 1000) if ts < 10_000_000_000 else int(ts)
    else:
        created_ts = int(time.time() * 1000)

    tags = item.get("tags")
    if not isinstance(tags, list):
        tags = []

    score = item.get("score")
    return {
        "id": mem_id,
        "content": clean_memory_text(raw_content),
        "rawContent": str(raw_content),
        "layer": str(item.get("layer") or item.get("variant") or kind_hint),
        "kind": str(item.get("kind") or kind_hint),
        "variant": item.get("variant"),
        "status": str(item.get("status") or "active"),
        "score": round(float(score), 4) if isinstance(score, (int, float)) else None,
        "tags": [str(t) for t in tags if t],
        "agentId": str(item.get("agent_id") or ""),
        "sessionId": str(item.get("session_id") or ""),
        "createdAtMs": created_ts,
        **scope_info,
    }


class RecallBody(BaseModel):
    query: str
    scopes: List[str] = Field(default_factory=lambda: ["global"])
    workspacePath: Optional[str] = None
    branch: Optional[str] = None
    limit: int = 8
    minScore: float = 0.36


class IngestBody(BaseModel):
    messages: List[Dict[str, Any]]
    scopeId: str = "global"
    agentId: str = "dsh"
    sessionId: str = "default_session"
    workspacePath: Optional[str] = None
    branch: Optional[str] = None
    hasTools: bool = False


class StoreBody(BaseModel):
    content: str
    scopeId: str = "global"
    agentId: str = "dsh"
    sessionId: str = "default_session"
    tags: Optional[List[str]] = None


class UpdateBody(BaseModel):
    id: str
    content: str
    kind: Optional[Literal["chat", "experience", "fact"]] = None
    variant: Optional[Literal["working", "coding"]] = None


class DeleteBody(BaseModel):
    id: str
    kind: Optional[Literal["chat", "experience", "fact"]] = None
    variant: Optional[Literal["working", "coding"]] = None


@app.get("/health")
async def health() -> Dict[str, Any]:
    return {
        "ok": _client is not None,
        "mode": MEMORY_MODE,
        "llmModel": LLM_MODEL,
        "embedModel": EMBED_MODEL,
        "embedDims": EMBED_DIMS,
        "llmBaseUrl": LLM_BASE_URL,
        "dataDir": str(DATA_ROOT),
    }


@app.post("/recall")
async def recall(body: RecallBody) -> Dict[str, Any]:
    client = get_client()
    q = body.query.strip()
    if not q:
        return {"items": [], "elapsedMs": 0}

    t0 = time.perf_counter()
    scopes = [s.strip() for s in body.scopes if s and s.strip()] or ["global"]

    res = await client.async_search(
        q,
        user_ids=scopes,
        limit=max(1, min(30, body.limit)),
        min_score=body.minScore,
        search_mode="default",
    )

    seen: set[str] = set()
    items: List[Dict[str, Any]] = []

    mem_buckets = res.get("memories") if isinstance(res, dict) else {}
    if isinstance(mem_buckets, dict):
        for bucket_name in ("schema", "normal", "proactive"):
            bucket = mem_buckets.get(bucket_name)
            if isinstance(bucket, list):
                for raw in bucket:
                    if not isinstance(raw, dict):
                        continue
                    norm = normalize_entry(raw)
                    if not norm["id"] or norm["id"] in seen or not norm["content"]:
                        continue
                    seen.add(norm["id"])
                    items.append(norm)

    if body.workspacePath:
        try:
            coding_res = await client.async_search(
                q,
                scene="coding",
                user_ids=scopes,
                workspace_id=body.workspacePath,
                branch=body.branch,
                limit=max(1, min(10, body.limit)),
                min_score=body.minScore,
            )
            for key, khint in (("experiences", "experience"), ("facts", "fact")):
                arr = coding_res.get(key) if isinstance(coding_res, dict) else None
                if isinstance(arr, list):
                    for raw in arr:
                        if not isinstance(raw, dict):
                            continue
                        raw_copy = {**raw, "variant": "coding"}
                        norm = normalize_entry(raw_copy, default_scope=scopes[0], kind_hint=khint)
                        if not norm["id"] or norm["id"] in seen or not norm["content"]:
                            continue
                        seen.add(norm["id"])
                        items.append(norm)
        except Exception:
            pass

    items.sort(key=lambda x: (x.get("score") or 0.0, x.get("createdAtMs") or 0), reverse=True)
    items = items[: max(1, min(30, body.limit))]
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {"items": items, "elapsedMs": elapsed_ms}


@app.post("/store")
async def store_memory(body: StoreBody) -> Dict[str, Any]:
    client = get_client()
    text = body.content.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Memory content cannot be empty.")

    metadata = {"tags": body.tags} if body.tags else None
    res = await client.async_add_extracted(
        [text],
        user_id=body.scopeId.strip() or "global",
        agent_id=body.agentId.strip() or "dsh",
        session_id=body.sessionId.strip() or "default_session",
        source="dsh",
        metadata=metadata,
    )
    return {"ok": True, "result": res}


@app.post("/ingest")
async def ingest_turn(body: IngestBody) -> Dict[str, Any]:
    client = get_client()
    if not body.messages:
        return {"ok": True, "skipped": True}

    scope_id = body.scopeId.strip() or "global"
    kwargs: Dict[str, Any] = {
        "user_id": scope_id,
        "agent_id": body.agentId.strip() or "dsh",
        "session_id": body.sessionId.strip() or "default_session",
        "source": "dsh",
    }
    if body.hasTools and body.workspacePath:
        kwargs["scene"] = "coding"
        kwargs["workspace_id"] = body.workspacePath
        if body.branch:
            kwargs["branch"] = body.branch

    res = await client.async_add(body.messages, **kwargs)
    return {"ok": True, "result": res}


@app.get("/list")
async def list_memories(
    scopes: str = Query(default="global"),
    workspacePath: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=300),
) -> Dict[str, Any]:
    client = get_client()
    scope_list = [s.strip() for s in scopes.split(",") if s.strip()] or ["global"]

    res = await client.async_list_memories(
        user_ids=scope_list,
        limit=limit,
        order="desc",
    )

    seen: set[str] = set()
    items: List[Dict[str, Any]] = []

    vdb = res.get("vdb") if isinstance(res, dict) else None
    vdb_mems = vdb.get("memories") if isinstance(vdb, dict) else None
    if isinstance(vdb_mems, list):
        for raw in vdb_mems:
            if not isinstance(raw, dict):
                continue
            if str(raw.get("status") or "active") != "active":
                continue
            norm = normalize_entry(raw)
            if not norm["id"] or norm["id"] in seen or not norm["content"]:
                continue
            seen.add(norm["id"])
            items.append(norm)

    if workspacePath:
        try:
            coding_res = await client.async_list_memories(
                user_ids=scope_list,
                scene="coding",
                workspace_id=workspacePath,
                limit=min(50, limit),
            )
            for key, khint in (("experiences", "experience"), ("facts", "fact")):
                arr = coding_res.get(key) if isinstance(coding_res, dict) else None
                if isinstance(arr, list):
                    for raw in arr:
                        if not isinstance(raw, dict):
                            continue
                        raw_copy = {**raw, "variant": "coding"}
                        norm = normalize_entry(raw_copy, default_scope=scope_list[0], kind_hint=khint)
                        if not norm["id"] or norm["id"] in seen or not norm["content"]:
                            continue
                        seen.add(norm["id"])
                        items.append(norm)
        except Exception:
            pass

    items.sort(key=lambda x: x.get("createdAtMs") or 0, reverse=True)
    return {"items": items[:limit], "total": len(items)}


@app.post("/update")
async def update_memory(body: UpdateBody) -> Dict[str, Any]:
    client = get_client()
    text = body.content.strip()
    if not body.id.strip() or not text:
        raise HTTPException(status_code=400, detail="id and content are required.")
    res = await client.async_update(
        body.id.strip(),
        text,
        kind=body.kind,
        variant=body.variant,
    )
    return {"ok": True, "result": res}


@app.post("/delete")
async def delete_memory(body: DeleteBody) -> Dict[str, Any]:
    client = get_client()
    if not body.id.strip():
        raise HTTPException(status_code=400, detail="id is required.")
    res = await client.async_delete(
        body.id.strip(),
        kind=body.kind,
        variant=body.variant,
    )
    return {"ok": True, "result": res}


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("DSH_HY_MEMORY_HOST", "127.0.0.1")
    port = int(os.environ.get("DSH_HY_MEMORY_PORT", "8788"))
    uvicorn.run(app, host=host, port=port, log_level="info")
