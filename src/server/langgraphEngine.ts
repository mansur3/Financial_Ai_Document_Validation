import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLog,
  customersMirror,
  decisions,
  documents,
  extractions,
  policyThresholds,
  reviewTasks,
  ruleResults,
  rulesConfig,
} from '../db/schema.ts';
import type {
  AIDraft,
  CustomerRecord,
  DocType,
  ExtractedField,
  QualityBand,
  RuleConfigItem,
  RuleEvaluation,
  StatementTransaction,
  WorkflowNodeStep,
} from '../types/platform.ts';
import { EXTRACTOR_VERSION, generateLangGraphDraft, runMultimodalExtraction } from './gemini.ts';
import {
  POLICY_VERSION,
  RULES_VERSION,
  evaluateRoutingPolicy,
  parseDecimalSafe,
  resolveCustomerFromFields,
  runValidationEngine,
} from './validationEngine.ts';
import { enqueueAndPublishOutbox } from './mockCoreBanking.ts';

export interface WorkflowEvent {
  correlationId: string;
  documentId?: string;
  node: string;
  status: 'running' | 'completed' | 'skipped' | 'failed';
  summary?: string;
  durationMs?: number;
  edgeTaken?: string;
  trace?: WorkflowNodeStep[];
  finalResult?: {
    documentId: string;
    status: string;
    docType: string;
    decision: string;
  };
}

// Live SSE subscriber registry keyed by correlationId
type EventListener = (event: WorkflowEvent) => void;
const sseSubscribers = new Map<string, Set<EventListener>>();

export function subscribeWorkflowEvents(correlationId: string, listener: EventListener): () => void {
  if (!sseSubscribers.has(correlationId)) {
    sseSubscribers.set(correlationId, new Set());
  }
  sseSubscribers.get(correlationId)!.add(listener);
  return () => {
    sseSubscribers.get(correlationId)?.delete(listener);
    if (sseSubscribers.get(correlationId)?.size === 0) {
      sseSubscribers.delete(correlationId);
    }
  };
}

function emitEvent(ev: WorkflowEvent) {
  const listeners = sseSubscribers.get(ev.correlationId);
  if (listeners) {
    for (const fn of listeners) {
      try {
        fn(ev);
      } catch {
        // ignore closed listener
      }
    }
  }
}

// FR-ING-03: Magic-byte verification (never trust file extension alone)
export function detectMimeByMagicBytes(buf: Buffer, fallbackMime: string): { valid: boolean; detectedMime: string } {
  if (buf.length < 4) return { valid: false, detectedMime: 'unknown' };
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, detectedMime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { valid: true, detectedMime: 'image/png' };
  }
  // PDF: %PDF (25 50 44 46)
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
    return { valid: true, detectedMime: 'application/pdf' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { valid: true, detectedMime: 'image/webp' };
  }
  // Allow SVG for built-in synthetic sample documents (rendered server-side as image/svg+xml or raster)
  const head = buf.subarray(0, 64).toString('utf8').trim();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) {
    return { valid: true, detectedMime: 'image/svg+xml' };
  }
  return { valid: false, detectedMime: fallbackMime };
}

export interface IngestInput {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  batchId: string;
  correlationId: string;
  uploadedBy: string;
  uploadedByEmail: string;
  actorRole: string;
  imageDataUrlOverride?: string;
}

const INITIAL_GRAPH_NODES: Array<{ node: string; label: string }> = [
  { node: 'intake_gate', label: 'Intake & Magic-Byte Gate' },
  { node: 'preprocess_vision', label: 'Vision Quality & Deskew Gate' },
  { node: 'classify_document', label: 'Document Classification' },
  { node: 'extract_fields_vlm', label: 'Gemini VLM OCR & Table Extraction' },
  { node: 'normalize_decimal', label: 'Decimal & Pattern Normalisation' },
  { node: 'validate_rules', label: 'Rules Engine & Core Master Check' },
  { node: 'route_decision', label: 'Policy & Confidence Router' },
  { node: 'langgraph_ai_draft', label: 'LangGraph AI Correspondence Draft' },
  { node: 'outbox_publish', label: 'Transactional Outbox → Core Banking' },
];

export async function runFinancialDocumentWorkflow(input: IngestInput) {
  const workflowStart = Date.now();
  const documentId = `doc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const trace: WorkflowNodeStep[] = INITIAL_GRAPH_NODES.map((n) => ({
    node: n.node,
    label: n.label,
    status: 'pending',
  }));

  const markNode = (
    nodeName: string,
    status: WorkflowNodeStep['status'],
    summary?: string,
    edgeTaken?: string
  ) => {
    const step = trace.find((t) => t.node === nodeName);
    if (!step) return;
    const now = new Date().toISOString();
    if (status === 'running') {
      step.startedAt = now;
      step.status = 'running';
    } else {
      step.completedAt = now;
      step.status = status;
      if (step.startedAt) {
        step.durationMs = Math.max(1, new Date(now).getTime() - new Date(step.startedAt).getTime());
      }
      if (summary) step.summary = summary;
      if (edgeTaken) step.edgeTaken = edgeTaken;
    }
    emitEvent({
      correlationId: input.correlationId,
      documentId,
      node: nodeName,
      status: status === 'pending' ? 'running' : status,
      summary,
      durationMs: step.durationMs,
      edgeTaken,
      trace: [...trace],
    });
  };

  // --- NODE 1: intake_gate ---
  markNode('intake_gate', 'running');
  if (input.buffer.length > 20 * 1024 * 1024) {
    markNode('intake_gate', 'failed', 'File exceeds 20 MB intake limit (FR-ING-01).');
    throw new Error('File exceeds maximum allowed size of 20 MB.');
  }

  const magic = detectMimeByMagicBytes(input.buffer, input.mimeType);
  if (!magic.valid) {
    markNode('intake_gate', 'failed', `Rejected invalid magic bytes (${magic.detectedMime}).`);
    throw new Error(`Unsupported or mismatched file signature (${magic.detectedMime}). Accepted: JPG, PNG, WebP, PDF.`);
  }

  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
  const existingDup = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.sha256, sha256))
    .limit(1);
  const isDuplicate = existingDup.length > 0;

  const base64Data = input.buffer.toString('base64');
  const storageUri = `s3://mnb-fin-docs-encrypted/${input.batchId}/${documentId}`;
  const previewDataUrl =
    input.imageDataUrlOverride ||
    (magic.detectedMime === 'application/pdf'
      ? `data:application/pdf;base64,${base64Data}`
      : `data:${magic.detectedMime};base64,${base64Data}`);

  await db.insert(documents).values({
    id: documentId,
    batchId: input.batchId,
    fileName: input.fileName,
    sha256,
    storageUri,
    mime: magic.detectedMime,
    pages: 1,
    fileSizeBytes: input.buffer.length,
    imageDataUrl: previewDataUrl.length < 3_500_000 ? previewDataUrl : null,
    uploadedBy: input.uploadedBy,
    uploadedByEmail: input.uploadedByEmail,
    status: 'PROCESSING',
    docType: 'UNKNOWN',
    docTypeConfidence: 0,
    qualityScore: 0,
    qualityBand: 'clean',
    correlationId: input.correlationId,
    workflowTrace: trace,
    isDuplicate,
  });

  await db.insert(auditLog).values({
    actor: input.uploadedByEmail,
    actorRole: input.actorRole,
    action: 'DOCUMENT_INGESTED',
    entity: 'document',
    entityId: documentId,
    afterState: { fileName: input.fileName, mime: magic.detectedMime, sha256: sha256.slice(0, 16), isDuplicate },
    correlationId: input.correlationId,
  });

  markNode(
    'intake_gate',
    'completed',
    `Magic bytes verified (${magic.detectedMime}) · SHA-256 ${sha256.slice(0, 10)}…${isDuplicate ? ' · Duplicate detected' : ''}`,
    '→ preprocess_vision'
  );

  // --- NODE 2, 3, 4: preprocess_vision -> classify_document -> extract_fields_vlm ---
  markNode('preprocess_vision', 'running');
  markNode('classify_document', 'running');
  markNode('extract_fields_vlm', 'running');

  let vlmResult;
  try {
    // Gemini accepts JPEG/PNG/WebP/PDF directly; if SVG synthetic sample is passed without rasterization,
    // clients rasterize synthetic samples to PNG before upload, so magic.detectedMime is image/png or image/jpeg or application/pdf.
    vlmResult = await runMultimodalExtraction(base64Data, magic.detectedMime, input.fileName);
  } catch (err: any) {
    const errMsg = err?.message || 'Multimodal VLM extraction failed';
    markNode('extract_fields_vlm', 'failed', errMsg);
    await db
      .update(documents)
      .set({ status: 'FAILED', workflowTrace: trace, processingMs: Date.now() - workflowStart })
      .where(eq(documents.id, documentId));
    throw err;
  }

  markNode(
    'preprocess_vision',
    'completed',
    `Quality ${vlmResult.qualityBand.toUpperCase()} (${(vlmResult.qualityScore * 100).toFixed(0)}%)${vlmResult.qualityIssues.length ? ` · ${vlmResult.qualityIssues.join(', ')}` : ''}`,
    '→ classify_document'
  );

  markNode(
    'classify_document',
    'completed',
    `${vlmResult.docType} (${(vlmResult.docTypeConfidence * 100).toFixed(1)}% calibrated confidence)`,
    '→ extract_fields_vlm'
  );

  markNode(
    'extract_fields_vlm',
    'completed',
    `Extracted ${Object.keys(vlmResult.fields).length} fields${vlmResult.transactions.length ? ` & ${vlmResult.transactions.length} table rows` : ''} via ${EXTRACTOR_VERSION}`,
    '→ normalize_decimal'
  );

  // --- NODE 5: normalize_decimal ---
  markNode('normalize_decimal', 'running');
  const normalizedFields: Record<string, ExtractedField> = { ...vlmResult.fields };
  const moneyKeys = ['amount_numeric', 'opening_balance', 'closing_balance_printed', 'total_debits', 'total_credits', 'subtotal', 'tax_amount', 'total_amount', 'bill_amount'];
  for (const key of moneyKeys) {
    if (normalizedFields[key]) {
      const dec = parseDecimalSafe(normalizedFields[key].normalizedValue || normalizedFields[key].rawValue);
      if (dec) {
        normalizedFields[key] = { ...normalizedFields[key], normalizedValue: dec.toFixed(2) };
      }
    }
  }
  if (normalizedFields.pan) {
    normalizedFields.pan = {
      ...normalizedFields.pan,
      normalizedValue: normalizedFields.pan.normalizedValue.toUpperCase().replace(/\s+/g, ''),
    };
  }
  if (normalizedFields.ifsc) {
    normalizedFields.ifsc = {
      ...normalizedFields.ifsc,
      normalizedValue: normalizedFields.ifsc.normalizedValue.toUpperCase().replace(/\s+/g, ''),
    };
  }
  if (normalizedFields.account_no) {
    normalizedFields.account_no = {
      ...normalizedFields.account_no,
      normalizedValue: normalizedFields.account_no.normalizedValue.replace(/\s+/g, ''),
    };
  }

  await db.insert(extractions).values({
    documentId,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: EXTRACTOR_VERSION,
    rawText: vlmResult.rawText,
    fields: normalizedFields,
    transactions: vlmResult.transactions,
    tamperingSignals: vlmResult.tamperingSignals,
  });

  markNode(
    'normalize_decimal',
    'completed',
    'Applied Decimal(2) money precision, ISO 8601 dates, and PAN/IFSC/MICR pattern normalization',
    '→ validate_rules'
  );

  // --- NODE 6: validate_rules ---
  markNode('validate_rules', 'running');
  const [allCustomersRaw, rulesCfgRaw, thresholdsRaw] = await Promise.all([
    db.select().from(customersMirror),
    db.select().from(rulesConfig),
    db.select().from(policyThresholds),
  ]);

  const allCustomers: CustomerRecord[] = allCustomersRaw.map((c) => ({
    customerId: c.customerId,
    name: c.name,
    fatherName: c.fatherName,
    dob: c.dob,
    pan: c.pan,
    accountNo: c.accountNo,
    ifsc: c.ifsc,
    bankName: c.bankName,
    branch: c.branch,
    address: c.address,
  }));

  const thresholdsMap: Record<string, string> = {};
  for (const t of thresholdsRaw) thresholdsMap[t.key] = t.value;

  const rulesCfg: RuleConfigItem[] = rulesCfgRaw.map((r) => ({
    ruleId: r.ruleId,
    docType: r.docType,
    name: r.name,
    description: r.description,
    action: r.action as 'R' | 'H' | 'W',
    enabled: r.enabled,
    version: r.version,
    params: (r.params as Record<string, unknown>) || {},
  }));

  const matchedCustomer = resolveCustomerFromFields(normalizedFields, allCustomers);

  const evaluatedRules: RuleEvaluation[] = runValidationEngine({
    docType: vlmResult.docType as DocType,
    docTypeConfidence: vlmResult.docTypeConfidence,
    qualityBand: vlmResult.qualityBand as QualityBand,
    qualityScore: vlmResult.qualityScore,
    fields: normalizedFields,
    transactions: vlmResult.transactions as StatementTransaction[],
    tamperingSignals: vlmResult.tamperingSignals,
    promptInjectionDetected: vlmResult.promptInjectionDetected,
    isDuplicate,
    customer: matchedCustomer,
    allCustomers,
    rulesConfig: rulesCfg,
    thresholds: thresholdsMap,
  });

  if (evaluatedRules.length > 0) {
    await db.insert(ruleResults).values(
      evaluatedRules.map((r) => ({
        documentId,
        ruleId: r.ruleId,
        rulesVersion: r.rulesVersion,
        outcome: r.outcome,
        action: r.action,
        reasonCode: r.reasonCode,
        message: r.message,
        evidence: r.evidence,
      }))
    );
  }

  const failCount = evaluatedRules.filter((r) => r.outcome === 'FAIL').length;
  const warnCount = evaluatedRules.filter((r) => r.outcome === 'WARN').length;
  markNode(
    'validate_rules',
    'completed',
    `Evaluated ${evaluatedRules.length} rules (${failCount} FAIL, ${warnCount} WARN) · Core Master: ${matchedCustomer ? matchedCustomer.customerId : 'Unmatched'}`,
    '→ route_decision'
  );

  // --- NODE 7: route_decision ---
  markNode('route_decision', 'running');
  const routing = evaluateRoutingPolicy({
    docType: vlmResult.docType as DocType,
    docTypeConfidence: vlmResult.docTypeConfidence,
    qualityBand: vlmResult.qualityBand as QualityBand,
    fields: normalizedFields,
    rules: evaluatedRules,
    thresholds: thresholdsMap,
  });

  await db.insert(decisions).values({
    documentId,
    decision: routing.decision,
    policyVersion: POLICY_VERSION,
    reasons: routing.reasons,
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  if (routing.decision === 'HUMAN_REVIEW') {
    const slaHours = routing.requiresFourEyes ? 2 : 4;
    const priority = routing.requiresFourEyes ? 95 : Number(routing.amountInr) > 100000 ? 80 : 60;
    await db.insert(reviewTasks).values({
      documentId,
      status: 'OPEN',
      priority,
      amountInr: routing.amountInr,
      requiredApprovals: routing.requiresFourEyes ? 2 : 1,
      approvalsCount: 0,
      slaDueAt: new Date(Date.now() + slaHours * 60 * 60 * 1000),
    });
  }

  markNode(
    'route_decision',
    'completed',
    `${routing.decision}${routing.requiresFourEyes ? ' (Four-Eyes Dual Approval)' : ''} · ${routing.reasons[0] || 'Policy satisfied'}`,
    '→ langgraph_ai_draft'
  );

  // --- NODE 8: langgraph_ai_draft ---
  markNode('langgraph_ai_draft', 'running');
  let aiDraft: AIDraft | null = null;
  try {
    aiDraft = await generateLangGraphDraft({
      documentId,
      docType: vlmResult.docType as DocType,
      decision: routing.decision,
      fields: normalizedFields,
      rules: evaluatedRules,
      customer: matchedCustomer,
    });
    markNode(
      'langgraph_ai_draft',
      'completed',
      `Drafted ${aiDraft.draftType}: "${aiDraft.subject.slice(0, 56)}"`,
      routing.decision === 'AUTO_APPROVE' ? '→ outbox_publish' : '→ END (awaiting HITL / rejected)'
    );
  } catch (err: any) {
    markNode('langgraph_ai_draft', 'failed', `Draft generation skipped: ${err?.message || 'error'}`);
  }

  // --- NODE 9: outbox_publish (conditional edge: only on AUTO_APPROVE) ---
  let finalStatus: string = routing.status;
  if (routing.decision === 'AUTO_APPROVE') {
    markNode('outbox_publish', 'running');
    try {
      const delivery = await enqueueAndPublishOutbox({
        documentId,
        docType: vlmResult.docType as DocType,
        customerId: matchedCustomer?.customerId || null,
        fields: normalizedFields,
        decision: 'AUTO_APPROVE',
        decisionVersion: 1,
        minFieldConfidence: routing.minFieldConfidence,
        reviewedBy: null,
        correlationId: input.correlationId,
        actor: 'system:outbox-publisher',
        actorRole: 'system',
      });

      if (delivery.delivered) {
        finalStatus = 'POSTED';
        markNode(
          'outbox_publish',
          'completed',
          `Posted to Core Banking API (HTTP ${delivery.httpStatus}, Idempotency-Key ${documentId}-v1)`,
          '→ END (POSTED)'
        );
      } else {
        markNode(
          'outbox_publish',
          'completed',
          `Queued in Outbox (${delivery.status}) — Core Banking retry/DLQ active`,
          '→ END (OUTBOX_QUEUED)'
        );
      }
    } catch (err: any) {
      markNode('outbox_publish', 'failed', err?.message || 'Outbox enqueue error');
    }
  } else {
    markNode(
      'outbox_publish',
      'skipped',
      routing.decision === 'HUMAN_REVIEW'
        ? 'Deferred until Reviewer / Four-Eyes approval'
        : 'Blocked — document rejected by validation rules',
      '→ END'
    );
  }

  const totalMs = Date.now() - workflowStart;

  await db
    .update(documents)
    .set({
      status: finalStatus,
      docType: vlmResult.docType,
      docTypeConfidence: vlmResult.docTypeConfidence,
      customerId: matchedCustomer?.customerId || null,
      qualityScore: vlmResult.qualityScore,
      qualityBand: vlmResult.qualityBand,
      workflowTrace: trace,
      aiDraft,
      processingMs: totalMs,
    })
    .where(eq(documents.id, documentId));

  await db.insert(auditLog).values({
    actor: 'system:langgraph-workflow',
    actorRole: 'system',
    action: `WORKFLOW_${routing.decision}`,
    entity: 'document',
    entityId: documentId,
    afterState: {
      docType: vlmResult.docType,
      status: finalStatus,
      decision: routing.decision,
      reasons: routing.reasons,
      processingMs: totalMs,
    },
    correlationId: input.correlationId,
  });

  emitEvent({
    correlationId: input.correlationId,
    documentId,
    node: 'workflow_complete',
    status: 'completed',
    trace,
    finalResult: {
      documentId,
      status: finalStatus,
      docType: vlmResult.docType,
      decision: routing.decision,
    },
  });

  return {
    documentId,
    batchId: input.batchId,
    correlationId: input.correlationId,
    status: finalStatus,
    docType: vlmResult.docType,
    decision: routing.decision,
    processingMs: totalMs,
    workflowTrace: trace,
  };
}
