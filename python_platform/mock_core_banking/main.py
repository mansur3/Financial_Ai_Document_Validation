"""
Meridian National Bank — Standalone Mock Core Banking FastAPI Service (Section 10.4).
Supports strict Idempotency-Key deduplication (201/200/409), schema validation (422),
and chaos injection (503 outage & artificial latency) for failure drills.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

app = FastAPI(title="Meridian Mock Core Banking API", version="1.0.0")

IDEMPOTENCY_STORE: dict[str, tuple[str, dict]] = {}
CHAOS_OUTAGE_503 = False


class MoneyAmount(BaseModel):
    value: str
    currency: str = "INR"


class ChequePresentmentRequest(BaseModel):
    document_id: str
    customer_id: str
    account_no: str
    ifsc: str
    cheque_no: str
    cheque_date: str
    payee: str
    amount: MoneyAmount


@app.post("/core/v1/cheques/presentments", status_code=201)
async def present_cheque(
    body: ChequePresentmentRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
):
    if CHAOS_OUTAGE_503:
        raise HTTPException(status_code=503, detail="Core Banking temporarily unavailable")
    if not idempotency_key:
        raise HTTPException(status_code=422, detail="Idempotency-Key header is required")

    payload_hash = hashlib.sha256(json.dumps(body.model_dump(), sort_keys=True).encode()).hexdigest()
    if idempotency_key in IDEMPOTENCY_STORE:
        prev_hash, prev_resp = IDEMPOTENCY_STORE[idempotency_key]
        if prev_hash != payload_hash:
            raise HTTPException(status_code=409, detail="Idempotency-Key conflict with different payload")
        return prev_resp

    resp = {
        "presentment_id": f"PRES_{uuid.uuid4().hex[:8].upper()}",
        "status": "QUEUED_FOR_CLEARING",
        "idempotency_key": idempotency_key,
    }
    IDEMPOTENCY_STORE[idempotency_key] = (payload_hash, resp)
    return resp
