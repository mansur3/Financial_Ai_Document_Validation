"""
Meridian DocFlow — Production Async FastAPI Service (Section 10.3).
"""
from __future__ import annotations

import uuid
from fastapi import FastAPI, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.workflow.langgraph_pipeline import build_financial_doc_graph

app = FastAPI(title="Meridian DocFlow API", version="1.4.0")
workflow = build_financial_doc_graph()


class ReviewDecisionRequest(BaseModel):
    action: str
    reason_code: str
    corrections: dict[str, str] = {}


@app.get("/healthz")
async def healthz():
    return {"status": "ok", "service": "meridian-docflow-python"}


@app.post("/v1/documents", status_code=202)
async def ingest_document(file: UploadFile = File(...)):
    raw = await file.read()
    doc_id = f"doc_{uuid.uuid4().hex[:10]}"
    corr_id = f"corr_{uuid.uuid4().hex[:8]}"

    result = workflow.invoke(
        {
            "document_id": doc_id,
            "correlation_id": corr_id,
            "file_name": file.filename or "upload.bin",
            "raw_bytes": raw,
            "mime_type": file.content_type or "application/octet-stream",
            "trace": [],
        },
        config={"configurable": {"thread_id": doc_id}},
    )

    return {
        "document_id": doc_id,
        "correlation_id": corr_id,
        "doc_type": result.get("doc_type"),
        "decision": result.get("decision"),
        "requires_four_eyes": result.get("requires_four_eyes", False),
        "rule_results": result.get("rule_results", []),
        "ai_draft": result.get("ai_draft"),
        "idempotency_key": result.get("outbox_idempotency_key"),
    }


@app.post("/v1/review/{document_id}/decision")
async def submit_review(document_id: str, payload: ReviewDecisionRequest):
    if not payload.reason_code.strip():
        raise HTTPException(status_code=400, detail="Mandatory reason_code is required.")
    return {
        "document_id": document_id,
        "decision": payload.action,
        "reason_code": payload.reason_code,
        "idempotency_key": f"{document_id}-v2",
    }
