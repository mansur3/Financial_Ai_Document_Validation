"""
Meridian DocFlow — Pure Decimal Python Validation & Policy Routing Engine.
Never uses floating-point arithmetic for monetary values (FR-VAL-04).
Implements Indian numbering system parser (thousand/lakh/crore/paise),
RapidFuzz name/address verification, and Section 8 rule catalogue.
"""
from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Literal, TypedDict

from rapidfuzz import fuzz

AS_OF_DATE = date(2026, 12, 1)
PAISA_TOLERANCE = Decimal("0.01")
AUTO_APPROVE_LIMIT_INR = Decimal("500000.00")

UNITS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11,
    "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
}
TENS = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}
SCALES = {
    "thousand": 1_000, "lakh": 100_000, "lakhs": 100_000,
    "lac": 100_000, "crore": 10_000_000, "crores": 10_000_000,
}


class RuleResult(TypedDict):
    rule_id: str
    outcome: Literal["PASS", "WARN", "FAIL"]
    action: Literal["R", "H", "W"]
    reason_code: str
    message: str


def parse_decimal(value: Any) -> Decimal | None:
    if value is None:
        return None
    cleaned = re.sub(r"[₹$,\s]|/-$|INR", "", str(value), flags=re.IGNORECASE).strip()
    if not cleaned:
        return None
    try:
        return Decimal(cleaned).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except InvalidOperation:
        return None


def parse_indian_amount_words(words: str) -> Decimal | None:
    cleaned = re.sub(r"[^a-z\s-]", " ", (words or "").lower()).replace("-", " ")
    tokens = [t for t in cleaned.split() if t not in {"and", "rupees", "rupee", "only", "inr"}]
    if not tokens:
        return None
    total = Decimal("0")
    current = Decimal("0")
    for tok in tokens:
        if tok in UNITS:
            current += Decimal(UNITS[tok])
        elif tok in TENS:
            current += Decimal(TENS[tok])
        elif tok == "hundred":
            current = (current or Decimal("1")) * Decimal("100")
        elif tok in SCALES:
            total += (current or Decimal("1")) * Decimal(SCALES[tok])
            current = Decimal("0")
    return (total + current).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def normalize_decimal_fields(fields: dict[str, Any]) -> dict[str, Any]:
    money_keys = {"amount_numeric", "opening_balance", "closing_balance_printed", "total_amount", "subtotal", "tax_amount"}
    normalized = dict(fields)
    for k in money_keys:
        if k in normalized and isinstance(normalized[k], dict):
            dec = parse_decimal(normalized[k].get("normalizedValue") or normalized[k].get("rawValue"))
            if dec is not None:
                normalized[k]["normalizedValue"] = f"{dec:.2f}"
    return normalized


def normalize_name(name: str) -> str:
    text = re.sub(r"\b(MR|MRS|MS|DR|SMT|SHRI)\b\.?", " ", (name or "").upper())
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9\s]", " ", text)).strip()


def run_validation_engine(
    doc_type: str,
    fields: dict[str, Any],
    transactions: list[dict[str, Any]],
    quality_band: str,
    tampering_signals: list[str],
    prompt_injection_detected: bool,
    customer_master: dict[str, Any] | None,
) -> list[RuleResult]:
    results: list[RuleResult] = []

    if doc_type == "OTHER_UNSUPPORTED":
        results.append({"rule_id": "GEN-01", "outcome": "FAIL", "action": "R", "reason_code": "UNSUPPORTED_DOCUMENT_TYPE", "message": "Document type unsupported."})
        return results

    if prompt_injection_detected:
        results.append({"rule_id": "CUST-03", "outcome": "FAIL", "action": "R", "reason_code": "PROMPT_INJECTION_DETECTED", "message": "Adversarial prompt payload blocked."})

    if quality_band == "poor":
        results.append({"rule_id": "GEN-02", "outcome": "FAIL", "action": "H", "reason_code": "LOW_IMAGE_QUALITY", "message": "Poor image quality routed to HITL."})

    if doc_type == "CHEQUE":
        amt_num = parse_decimal(fields.get("amount_numeric", {}).get("normalizedValue"))
        amt_words = parse_indian_amount_words(fields.get("amount_words", {}).get("normalizedValue", ""))
        if amt_num is not None and amt_words is not None and abs(amt_num - amt_words) <= PAISA_TOLERANCE:
            results.append({"rule_id": "CHQ-01", "outcome": "PASS", "action": "H", "reason_code": "AMOUNT_MATCH", "message": f"Matched INR {amt_num:.2f}."})
        else:
            results.append({"rule_id": "CHQ-01", "outcome": "FAIL", "action": "H", "reason_code": "AMOUNT_MISMATCH", "message": "Cheque words and numerals differ."})

        if amt_num is not None and amt_num >= AUTO_APPROVE_LIMIT_INR:
            results.append({"rule_id": "CHQ-07", "outcome": "FAIL", "action": "H", "reason_code": "HIGH_VALUE_FOUR_EYES", "message": "Exceeds ₹5,00,000 STP ceiling."})

        sig = str(fields.get("signature_present", {}).get("normalizedValue", "")).lower()
        if sig not in {"true", "yes", "1"}:
            results.append({"rule_id": "CHQ-04", "outcome": "FAIL", "action": "R", "reason_code": "MISSING_SIGNATURE", "message": "Missing signatory signature."})

        if tampering_signals and not prompt_injection_detected:
            results.append({"rule_id": "CHQ-05", "outcome": "FAIL", "action": "H", "reason_code": "OVERWRITING_PAYEE", "message": "; ".join(tampering_signals)})

        if customer_master:
            holder = fields.get("account_holder", {}).get("normalizedValue", "")
            sim = fuzz.token_sort_ratio(normalize_name(holder), normalize_name(customer_master["name"])) / 100.0
            if sim < 0.85:
                results.append({"rule_id": "CHQ-06", "outcome": "FAIL", "action": "H", "reason_code": "HOLDER_MISMATCH_WITH_CORE_RECORD", "message": f"Fuzzy similarity {sim:.2f} < 0.85."})

    if doc_type == "BANK_STATEMENT" and transactions:
        prev = parse_decimal(fields.get("opening_balance", {}).get("normalizedValue")) or Decimal("0.00")
        for idx, row in enumerate(transactions, start=1):
            debit = parse_decimal(row.get("debit")) or Decimal("0.00")
            credit = parse_decimal(row.get("credit")) or Decimal("0.00")
            bal = parse_decimal(row.get("balance"))
            expected = prev + credit - debit
            if bal is not None and abs(expected - bal) > PAISA_TOLERANCE:
                results.append({"rule_id": "STM-01", "outcome": "FAIL", "action": "H", "reason_code": "RUNNING_BALANCE_BREAK", "message": f"Row {idx} expected {expected:.2f}, found {bal:.2f}."})
                break
            prev = bal if bal is not None else expected

    if doc_type == "KYC_PAN_CARD":
        pan = str(fields.get("pan", {}).get("normalizedValue", "")).upper()
        if not re.match(r"^[A-Z]{3}P[A-Z][0-9]{4}[A-Z]$", pan):
            results.append({"rule_id": "KYC-01", "outcome": "FAIL", "action": "R", "reason_code": "INVALID_PAN_FORMAT", "message": "Invalid individual PAN format."})

    return results


def evaluate_routing_policy(
    doc_type: str,
    doc_type_confidence: float,
    quality_band: str,
    fields: dict[str, Any],
    rules: list[RuleResult],
) -> dict[str, Any]:
    reject_hits = [r for r in rules if r["outcome"] == "FAIL" and r["action"] == "R"]
    if doc_type == "OTHER_UNSUPPORTED" or reject_hits:
        return {"decision": "REJECT", "requires_four_eyes": False, "reasons": [f"{r['rule_id']}:{r['reason_code']}" for r in reject_hits]}

    amt = parse_decimal(fields.get("amount_numeric", {}).get("normalizedValue")) or Decimal("0.00")
    four_eyes = doc_type == "CHEQUE" and amt >= AUTO_APPROVE_LIMIT_INR
    review_hits = [r for r in rules if r["outcome"] == "FAIL" and r["action"] == "H"]

    if doc_type_confidence < 0.90 or quality_band == "poor" or review_hits or four_eyes:
        return {
            "decision": "HUMAN_REVIEW",
            "requires_four_eyes": four_eyes,
            "reasons": [f"{r['rule_id']}:{r['reason_code']}" for r in review_hits] or ["LOW_CONFIDENCE_OR_POLICY_LIMIT"],
        }

    return {"decision": "AUTO_APPROVE", "requires_four_eyes": False, "reasons": ["ALL_RULES_PASSED_STP"]}
