import crypto from 'crypto';
import { eq, desc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLog,
  bankingCalls,
  customersMirror,
  documents,
  outbox,
} from '../db/schema.ts';
import type { DocType, ExtractedField } from '../types/platform.ts';
import { RULES_VERSION } from './validationEngine.ts';
import { EXTRACTOR_VERSION } from './gemini.ts';

export interface ChaosConfig {
  outageMode: boolean; // Forces HTTP 503 Service Unavailable
  forceSchemaError: boolean; // Forces HTTP 422 Unprocessable Entity (parks in DLQ)
  artificialLatencyMs: number;
  failureRatePercent: number;
}

export interface CircuitBreakerState {
  state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
  consecutiveFailures: number;
  openedAt: string | null;
  lastError: string | null;
}

// Runtime state for Mock Core Banking API & Circuit Breaker
export const chaosConfig: ChaosConfig = {
  outageMode: false,
  forceSchemaError: false,
  artificialLatencyMs: 90,
  failureRatePercent: 0,
};

export const circuitBreaker: CircuitBreakerState = {
  state: 'CLOSED',
  consecutiveFailures: 0,
  openedAt: null,
  lastError: null,
};

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_RESET_MS = 15000;

// In-memory idempotency ledger simulating Core Banking's idempotency store (backed by banking_calls in PG)
const idempotencyStore = new Map<
  string,
  { payloadHash: string; status: number; body: Record<string, unknown> }
>();

export function buildCanonicalBankingPayload(params: {
  documentId: string;
  docType: DocType;
  customerId: string | null;
  fields: Record<string, ExtractedField>;
  decision: string;
  minFieldConfidence: number;
  reviewedBy: string | null;
}): { eventType: string; endpoint: string; payload: Record<string, unknown> } {
  const f = params.fields;
  const verification = {
    decision: params.decision,
    model_version: EXTRACTOR_VERSION,
    rules_version: RULES_VERSION,
    min_field_confidence: Number(params.minFieldConfidence.toFixed(3)),
    reviewed_by: params.reviewedBy,
  };

  if (params.docType === 'CHEQUE') {
    return {
      eventType: 'CHEQUE_PRESENTMENT_APPROVED',
      endpoint: '/core/v1/cheques/presentments',
      payload: {
        document_id: params.documentId,
        customer_id: params.customerId || 'UNRESOLVED',
        account_no: f.account_no?.normalizedValue || '',
        ifsc: f.ifsc?.normalizedValue || '',
        cheque_no: f.cheque_no?.normalizedValue || '',
        cheque_date: f.date?.normalizedValue || '',
        payee: f.payee?.normalizedValue || '',
        amount: {
          value: f.amount_numeric?.normalizedValue || '0.00',
          currency: 'INR',
        },
        verification,
      },
    };
  }

  if (params.docType === 'BANK_STATEMENT') {
    return {
      eventType: 'STATEMENT_ANALYSIS_APPROVED',
      endpoint: '/core/v1/statements/analyses',
      payload: {
        document_id: params.documentId,
        customer_id: params.customerId || 'UNRESOLVED',
        account_no: f.account_no?.normalizedValue || '',
        period_start: f.period_start?.normalizedValue || '',
        period_end: f.period_end?.normalizedValue || '',
        opening_balance: {
          value: f.opening_balance?.normalizedValue || '0.00',
          currency: 'INR',
        },
        closing_balance: {
          value: f.closing_balance_printed?.normalizedValue || '0.00',
          currency: 'INR',
        },
        verification,
      },
    };
  }

  if (params.docType === 'INVOICE_RECEIPT') {
    return {
      eventType: 'INVOICE_PAYABLE_APPROVED',
      endpoint: '/core/v1/invoices/bookings',
      payload: {
        document_id: params.documentId,
        customer_id: params.customerId || 'UNRESOLVED',
        vendor_name: f.vendor_name?.normalizedValue || '',
        invoice_no: f.invoice_no?.normalizedValue || '',
        invoice_date: f.invoice_date?.normalizedValue || '',
        total_amount: {
          value: f.total_amount?.normalizedValue || '0.00',
          currency: f.currency?.normalizedValue || 'INR',
        },
        verification,
      },
    };
  }

  return {
    eventType: 'KYC_VERIFICATION_APPROVED',
    endpoint: '/core/v1/kyc/verifications',
    payload: {
      document_id: params.documentId,
      customer_id: params.customerId || 'UNRESOLVED',
      doc_type: params.docType,
      pan: f.pan?.normalizedValue || undefined,
      name: f.name?.normalizedValue || f.account_holder?.normalizedValue || '',
      dob: f.dob?.normalizedValue || undefined,
      address: f.address?.normalizedValue || undefined,
      bill_date: f.bill_date?.normalizedValue || undefined,
      verification,
    },
  };
}

export async function handleMockCoreBankingRequest(
  endpoint: string,
  idempotencyKey: string | undefined,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown>; latencyMs: number }> {
  const started = Date.now();
  if (chaosConfig.artificialLatencyMs > 0) {
    await new Promise((r) => setTimeout(r, Math.min(chaosConfig.artificialLatencyMs, 1500)));
  }

  if (!idempotencyKey) {
    return {
      status: 422,
      body: { error: 'MISSING_IDEMPOTENCY_KEY', message: 'Header Idempotency-Key is mandatory.' },
      latencyMs: Date.now() - started,
    };
  }

  if (chaosConfig.outageMode) {
    return {
      status: 503,
      body: {
        error: 'CORE_BANKING_UNAVAILABLE',
        message: 'Simulated Meridian Core Banking outage (HTTP 503). Outbox will retry.',
      },
      latencyMs: Date.now() - started,
    };
  }

  if (chaosConfig.failureRatePercent > 0 && Math.random() * 100 < chaosConfig.failureRatePercent) {
    return {
      status: 503,
      body: {
        error: 'TRANSIENT_UPSTREAM_TIMEOUT',
        message: 'Transient core-banking gateway timeout (HTTP 503).',
      },
      latencyMs: Date.now() - started,
    };
  }

  if (chaosConfig.forceSchemaError) {
    return {
      status: 422,
      body: {
        error: 'SCHEMA_VALIDATION_FAILED',
        message: 'Core Banking rejected payload schema (HTTP 422). Routed to Dead-Letter Queue.',
      },
      latencyMs: Date.now() - started,
    };
  }

  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const existing = idempotencyStore.get(idempotencyKey);
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      return {
        status: 409,
        body: {
          error: 'IDEMPOTENCY_KEY_CONFLICT',
          message: `Idempotency-Key ${idempotencyKey} already used with a different payload.`,
        },
        latencyMs: Date.now() - started,
      };
    }
    return {
      status: 200,
      body: { ...existing.body, idempotent_replay: true },
      latencyMs: Date.now() - started,
    };
  }

  const refPrefix = endpoint.includes('cheques')
    ? 'PRES'
    : endpoint.includes('statements')
      ? 'STMT'
      : endpoint.includes('invoices')
        ? 'INV'
        : 'KYCV';
  const refId = `${refPrefix}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const responseBody: Record<string, unknown> = {
    reference_id: refId,
    presentment_id: endpoint.includes('cheques') ? refId : undefined,
    verification_id: endpoint.includes('kyc') ? refId : undefined,
    analysis_id: endpoint.includes('statements') ? refId : undefined,
    status: endpoint.includes('cheques') ? 'QUEUED_FOR_CLEARING' : 'REGISTERED',
    idempotency_key: idempotencyKey,
    accepted_at: new Date().toISOString(),
  };

  idempotencyStore.set(idempotencyKey, {
    payloadHash,
    status: 201,
    body: responseBody,
  });

  return {
    status: 201,
    body: responseBody,
    latencyMs: Date.now() - started,
  };
}

export async function enqueueAndPublishOutbox(params: {
  documentId: string;
  docType: DocType;
  customerId: string | null;
  fields: Record<string, ExtractedField>;
  decision: string;
  decisionVersion: number;
  minFieldConfidence: number;
  reviewedBy: string | null;
  correlationId: string;
  actor: string;
  actorRole: string;
}) {
  const { eventType, endpoint, payload } = buildCanonicalBankingPayload({
    documentId: params.documentId,
    docType: params.docType,
    customerId: params.customerId,
    fields: params.fields,
    decision: params.decision,
    minFieldConfidence: params.minFieldConfidence,
    reviewedBy: params.reviewedBy,
  });

  const idempotencyKey = `${params.documentId}-v${params.decisionVersion}`;

  // Atomic outbox insert (onConflictDoNothing ensures zero duplicate outbox rows)
  const inserted = await db
    .insert(outbox)
    .values({
      documentId: params.documentId,
      eventType,
      targetEndpoint: endpoint,
      payload,
      idempotencyKey,
      status: 'PENDING',
      attempts: 0,
    })
    .onConflictDoNothing({ target: outbox.idempotencyKey })
    .returning();

  let row = inserted[0];
  if (!row) {
    const existingRows = await db
      .select()
      .from(outbox)
      .where(eq(outbox.idempotencyKey, idempotencyKey));
    row = existingRows[0];
  }

  if (!row) {
    throw new Error('Failed to create or locate outbox record.');
  }

  return await deliverOutboxRow(row.id, params.correlationId, params.actor, params.actorRole);
}

export async function deliverOutboxRow(
  outboxId: number,
  correlationId: string,
  actor = 'outbox-publisher',
  actorRole = 'system'
) {
  const rows = await db.select().from(outbox).where(eq(outbox.id, outboxId));
  const row = rows[0];
  if (!row) throw new Error(`Outbox item ${outboxId} not found.`);

  // Check Circuit Breaker
  if (circuitBreaker.state === 'OPEN' && circuitBreaker.openedAt) {
    const elapsed = Date.now() - new Date(circuitBreaker.openedAt).getTime();
    if (elapsed < CIRCUIT_RESET_MS && chaosConfig.outageMode) {
      await db
        .update(outbox)
        .set({
          status: 'RETRYING',
          lastError: 'Circuit breaker OPEN — queued until Core Banking recovers.',
          updatedAt: new Date(),
        })
        .where(eq(outbox.id, outboxId));
      return { delivered: false, status: 'RETRYING', circuitOpen: true };
    }
    circuitBreaker.state = 'HALF_OPEN';
  }

  const response = await handleMockCoreBankingRequest(
    row.targetEndpoint,
    row.idempotencyKey,
    row.payload as Record<string, unknown>
  );

  // Record call in banking_calls
  await db.insert(bankingCalls).values({
    outboxId: row.id,
    idempotencyKey: row.idempotencyKey,
    endpoint: row.targetEndpoint,
    requestPayload: row.payload,
    responseStatus: response.status,
    responseBody: response.body,
    latencyMs: response.latencyMs,
  });

  const newAttempts = row.attempts + 1;

  if (response.status >= 200 && response.status < 300) {
    // Success! Close circuit breaker
    circuitBreaker.state = 'CLOSED';
    circuitBreaker.consecutiveFailures = 0;
    circuitBreaker.openedAt = null;
    circuitBreaker.lastError = null;

    await db
      .update(outbox)
      .set({
        status: 'SENT',
        attempts: newAttempts,
        lastError: null,
        responseBody: response.body,
        updatedAt: new Date(),
      })
      .where(eq(outbox.id, row.id));

    await db
      .update(documents)
      .set({ status: 'POSTED' })
      .where(eq(documents.id, row.documentId));

    await db.insert(auditLog).values({
      actor,
      actorRole,
      action: 'CORE_BANKING_POSTED',
      entity: 'outbox',
      entityId: String(row.id),
      afterState: {
        documentId: row.documentId,
        idempotencyKey: row.idempotencyKey,
        httpStatus: response.status,
        referenceId: response.body.reference_id,
      },
      correlationId,
    });

    return { delivered: true, status: 'SENT', httpStatus: response.status, response: response.body };
  }

  if (response.status >= 400 && response.status < 500) {
    // Permanent 4xx error -> Dead Letter Queue (DLQ)
    await db
      .update(outbox)
      .set({
        status: 'DLQ',
        attempts: newAttempts,
        lastError: `HTTP ${response.status}: ${String(response.body.message || response.body.error)}`,
        responseBody: response.body,
        updatedAt: new Date(),
      })
      .where(eq(outbox.id, row.id));

    await db.insert(auditLog).values({
      actor,
      actorRole,
      action: 'OUTBOX_MOVED_TO_DLQ',
      entity: 'outbox',
      entityId: String(row.id),
      afterState: { httpStatus: response.status, error: response.body },
      correlationId,
    });

    return { delivered: false, status: 'DLQ', httpStatus: response.status, response: response.body };
  }

  // Transient 5xx failure -> Retry with exponential backoff + update circuit breaker
  circuitBreaker.consecutiveFailures += 1;
  circuitBreaker.lastError = `HTTP ${response.status}: ${String(response.body.message || 'Unavailable')}`;
  if (circuitBreaker.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitBreaker.state = 'OPEN';
    circuitBreaker.openedAt = new Date().toISOString();
  }

  const backoffMs = Math.min(30000, Math.pow(2, newAttempts) * 1000 + Math.floor(Math.random() * 500));
  const nextAttempt = new Date(Date.now() + backoffMs);
  const nextStatus = newAttempts >= 5 ? 'DLQ' : 'RETRYING';

  await db
    .update(outbox)
    .set({
      status: nextStatus,
      attempts: newAttempts,
      nextAttemptAt: nextAttempt,
      lastError: `HTTP ${response.status}: ${String(response.body.message || 'Transient failure')}`,
      responseBody: response.body,
      updatedAt: new Date(),
    })
    .where(eq(outbox.id, row.id));

  return { delivered: false, status: nextStatus, httpStatus: response.status, response: response.body };
}

export async function listOutboxAndCalls() {
  try {
    const [outboxRows, callRows] = await Promise.all([
      db.select().from(outbox).orderBy(desc(outbox.createdAt)).limit(50),
      db.select().from(bankingCalls).orderBy(desc(bankingCalls.createdAt)).limit(50),
    ]);
    return {
      outbox: outboxRows,
      bankingCalls: callRows,
      chaosConfig,
      circuitBreaker,
    };
  } catch (error) {
    console.error('Failed to query outbox/banking_calls:', error);
    throw new Error('Failed to load Core Banking outbox state.', { cause: error });
  }
}

export async function getCustomerMasterById(customerId: string) {
  try {
    const rows = await db
      .select()
      .from(customersMirror)
      .where(eq(customersMirror.customerId, customerId));
    return rows[0] || null;
  } catch (error) {
    console.error('Failed to fetch customer master:', error);
    throw new Error('Failed to fetch customer record.', { cause: error });
  }
}
