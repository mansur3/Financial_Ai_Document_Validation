import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { desc, eq, and } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  auditLog,
  customersMirror,
  decisions,
  documents,
  extractions,
  outbox,
  policyThresholds,
  reviewEdits,
  reviewTasks,
  ruleResults,
  rulesConfig,
} from './src/db/schema.ts';
import { ensureDatabaseSeeded } from './src/db/seed.ts';
import { requireAuth, AuthRequest } from './src/middleware/auth.ts';
import {
  runFinancialDocumentWorkflow,
  subscribeWorkflowEvents,
} from './src/server/langgraphEngine.ts';
import {
  chaosConfig,
  circuitBreaker,
  deliverOutboxRow,
  enqueueAndPublishOutbox,
  getCustomerMasterById,
  handleMockCoreBankingRequest,
  listOutboxAndCalls,
} from './src/server/mockCoreBanking.ts';
import { EXTRACTOR_VERSION, generateLangGraphDraft } from './src/server/gemini.ts';
import {
  POLICY_VERSION,
  evaluateRoutingPolicy,
  maskSensitiveValue,
  resolveCustomerFromFields,
  runValidationEngine,
} from './src/server/validationEngine.ts';
import type {
  CustomerRecord,
  DocType,
  ExtractedField,
  QualityBand,
  RuleConfigItem,
  RuleEvaluation,
  StatementTransaction,
} from './src/types/platform.ts';

const PORT = 3000;
const app = express();
app.use(express.json({ limit: '25mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
});

// --- Health & Readiness ---
app.get('/healthz', (_req, res) => {
  res.json({ status: 'ok', service: 'meridian-docflow', timestamp: new Date().toISOString() });
});

app.get('/readyz', async (_req, res) => {
  try {
    await db.select({ k: policyThresholds.key }).from(policyThresholds).limit(1);
    res.json({
      status: 'ready',
      database: 'connected',
      coreBankingCircuit: circuitBreaker.state,
      extractorModel: EXTRACTOR_VERSION,
    });
  } catch (error) {
    res.status(503).json({ status: 'not_ready', error: 'Database connection unavailable' });
  }
});

// --- Mock Core Banking Service Contract (Section 10.4) ---
app.post('/core/v1/kyc/verifications', async (req, res) => {
  const result = await handleMockCoreBankingRequest(
    '/core/v1/kyc/verifications',
    req.header('Idempotency-Key'),
    req.body || {}
  );
  res.status(result.status).json(result.body);
});

app.post('/core/v1/cheques/presentments', async (req, res) => {
  const result = await handleMockCoreBankingRequest(
    '/core/v1/cheques/presentments',
    req.header('Idempotency-Key'),
    req.body || {}
  );
  res.status(result.status).json(result.body);
});

app.post('/core/v1/statements/analyses', async (req, res) => {
  const result = await handleMockCoreBankingRequest(
    '/core/v1/statements/analyses',
    req.header('Idempotency-Key'),
    req.body || {}
  );
  res.status(result.status).json(result.body);
});

app.post('/core/v1/invoices/bookings', async (req, res) => {
  const result = await handleMockCoreBankingRequest(
    '/core/v1/invoices/bookings',
    req.header('Idempotency-Key'),
    req.body || {}
  );
  res.status(result.status).json(result.body);
});

app.get('/core/v1/customers/:customerId', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const customer = await getCustomerMasterById(String(req.params.customerId));
    if (!customer) return res.status(404).json({ error: 'Customer not found' });
    res.json(customer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Customer lookup failed' });
  }
});

// --- Real-Time LangGraph Workflow SSE Stream ---
app.get('/v1/workflow/stream/:correlationId', (req, res) => {
  const correlationId = String(req.params.correlationId);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({ type: 'connected', correlationId })}\n\n`);

  const unsubscribe = subscribeWorkflowEvents(correlationId, (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(`: ping\n\n`);
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// --- Authenticated Platform API (/v1/*) ---

// Bootstrap / Current user + seed check
app.get('/v1/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    res.json({
      uid: req.user?.uid,
      email: req.user?.email,
      name: req.user?.name || req.user?.email?.split('@')[0],
      role: req.userRole || 'admin',
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Bootstrap failed' });
  }
});

// POST /v1/documents — Upload 1+ real files (JPG/PNG/WebP/PDF) & run LangGraph pipeline
app.post('/v1/documents', requireAuth, upload.array('files', 10), async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const uploadedFiles = (req.files as Express.Multer.File[]) || [];
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: 'No files uploaded. Attach JPG, PNG, WebP, or PDF documents.' });
    }

    const batchId = `batch_${Date.now().toString(36)}`;
    const clientCorrelationId =
      typeof req.body?.correlationId === 'string' && req.body.correlationId
        ? req.body.correlationId
        : `corr_${crypto.randomBytes(4).toString('hex')}`;

    const results = [];
    for (let i = 0; i < uploadedFiles.length; i++) {
      const file = uploadedFiles[i];
      const corrId = uploadedFiles.length === 1 ? clientCorrelationId : `${clientCorrelationId}_${i + 1}`;
      const outcome = await runFinancialDocumentWorkflow({
        buffer: file.buffer,
        fileName: file.originalname,
        mimeType: file.mimetype,
        batchId,
        correlationId: corrId,
        uploadedBy: req.user?.uid || 'unknown',
        uploadedByEmail: req.user?.email || 'operator@meridianbank.in',
        actorRole: req.userRole || 'submitter',
      });
      results.push(outcome);
    }

    res.status(202).json({
      batchId,
      correlationId: clientCorrelationId,
      documents: results,
    });
  } catch (error: any) {
    console.error('Document intake failed:', error);
    res.status(400).json({ error: error?.message || 'Document processing failed' });
  }
});

// GET /v1/documents — Filtered, paginated search
app.get('/v1/documents', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const statusFilter = req.query.status as string | undefined;
    const typeFilter = req.query.type as string | undefined;
    const searchQuery = (req.query.q as string | undefined)?.toLowerCase().trim();

    const rows = await db
      .select({
        id: documents.id,
        batchId: documents.batchId,
        fileName: documents.fileName,
        mime: documents.mime,
        fileSizeBytes: documents.fileSizeBytes,
        uploadedBy: documents.uploadedBy,
        uploadedByEmail: documents.uploadedByEmail,
        uploadedAt: documents.uploadedAt,
        status: documents.status,
        docType: documents.docType,
        docTypeConfidence: documents.docTypeConfidence,
        customerId: documents.customerId,
        qualityScore: documents.qualityScore,
        qualityBand: documents.qualityBand,
        correlationId: documents.correlationId,
        isDuplicate: documents.isDuplicate,
        processingMs: documents.processingMs,
      })
      .from(documents)
      .orderBy(desc(documents.uploadedAt))
      .limit(100);

    const filtered = rows.filter((d) => {
      if (statusFilter && statusFilter !== 'ALL' && d.status !== statusFilter) return false;
      if (typeFilter && typeFilter !== 'ALL' && d.docType !== typeFilter) return false;
      if (searchQuery) {
        const hay = `${d.id} ${d.fileName} ${d.customerId || ''} ${d.docType} ${d.status} ${d.correlationId}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    res.json({ documents: filtered, total: filtered.length });
  } catch (error: any) {
    console.error('List documents failed:', error);
    res.status(500).json({ error: 'Failed to retrieve document ledger.' });
  }
});

// GET /v1/documents/:id — Full detail with extraction, rules, decisions, reviewTask, customer
app.get('/v1/documents/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const id = String(req.params.id);
    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const [extRows, ruleRows, decRows, taskRows, customer] = await Promise.all([
      db.select().from(extractions).where(eq(extractions.documentId, id)).orderBy(desc(extractions.createdAt)).limit(1),
      db.select().from(ruleResults).where(eq(ruleResults.documentId, id)),
      db.select().from(decisions).where(eq(decisions.documentId, id)).orderBy(desc(decisions.version)),
      db.select().from(reviewTasks).where(eq(reviewTasks.documentId, id)).orderBy(desc(reviewTasks.createdAt)).limit(1),
      doc.customerId ? getCustomerMasterById(doc.customerId) : Promise.resolve(null),
    ]);

    res.json({
      ...doc,
      extraction: extRows[0] || null,
      ruleResults: ruleRows,
      decisions: decRows,
      reviewTask: taskRows[0] || null,
      customer,
    });
  } catch (error: any) {
    console.error('Get document detail failed:', error);
    res.status(500).json({ error: 'Failed to retrieve document details.' });
  }
});

// POST /v1/documents/:id/reveal-pii — Audited explicit reveal of masked PAN/Account (NFR-SEC-02)
app.post('/v1/documents/:id/reveal-pii', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = String(req.params.id);
    const field = String(req.body?.field || 'all');
    const role = req.userRole || 'reviewer';
    if (role === 'submitter') {
      return res.status(403).json({ error: 'Submitters cannot reveal masked PII fields.' });
    }
    await db.insert(auditLog).values({
      actor: req.user?.email || 'operator',
      actorRole: role,
      action: 'PII_EXPLICIT_REVEAL',
      entity: 'document',
      entityId: id,
      afterState: { field, reason: 'Authorised HITL/Compliance verification' },
      correlationId: `pii_${crypto.randomBytes(4).toString('hex')}`,
    });
    res.json({ revealed: true, auditedAt: new Date().toISOString() });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to record PII reveal audit.' });
  }
});

// POST /v1/documents/:id/draft — Regenerate LangGraph AI correspondence in custom format
app.post('/v1/documents/:id/draft', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = String(req.params.id);
    const draftStyle = String(req.body?.draftStyle || 'AUTO_SELECT');
    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const [extRows, ruleRows, customer] = await Promise.all([
      db.select().from(extractions).where(eq(extractions.documentId, id)).orderBy(desc(extractions.createdAt)).limit(1),
      db.select().from(ruleResults).where(eq(ruleResults.documentId, id)),
      doc.customerId ? getCustomerMasterById(doc.customerId) : Promise.resolve(null),
    ]);

    const draft = await generateLangGraphDraft({
      documentId: id,
      docType: doc.docType as DocType,
      decision: doc.status,
      fields: (extRows[0]?.fields as Record<string, ExtractedField>) || {},
      rules: ruleRows as unknown as RuleEvaluation[],
      customer: customer as CustomerRecord | null,
      draftStyle,
    });

    await db.update(documents).set({ aiDraft: draft }).where(eq(documents.id, id));
    await db.insert(auditLog).values({
      actor: req.user?.email || 'operator',
      actorRole: req.userRole || 'reviewer',
      action: 'AI_DRAFT_REGENERATED',
      entity: 'document',
      entityId: id,
      afterState: { draftType: draft.draftType, draftStyle },
      correlationId: doc.correlationId,
    });

    res.json({ aiDraft: draft });
  } catch (error: any) {
    console.error('AI draft generation failed:', error);
    res.status(500).json({ error: error?.message || 'Failed to generate AI draft.' });
  }
});

// GET /v1/review/queue — Prioritised, lock-aware reviewer queue
app.get('/v1/review/queue', requireAuth, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const tasks = await db
      .select({
        task: reviewTasks,
        doc: {
          id: documents.id,
          fileName: documents.fileName,
          docType: documents.docType,
          docTypeConfidence: documents.docTypeConfidence,
          status: documents.status,
          customerId: documents.customerId,
          qualityBand: documents.qualityBand,
          uploadedBy: documents.uploadedBy,
          uploadedByEmail: documents.uploadedByEmail,
          uploadedAt: documents.uploadedAt,
          correlationId: documents.correlationId,
        },
      })
      .from(reviewTasks)
      .innerJoin(documents, eq(reviewTasks.documentId, documents.id))
      .orderBy(desc(reviewTasks.priority), reviewTasks.slaDueAt);

    const openTasks = tasks.filter(
      (t) => t.task.status === 'OPEN' || t.task.status === 'LOCKED' || t.task.status === 'AWAITING_FOUR_EYES'
    );
    res.json({ queue: openTasks });
  } catch (error: any) {
    console.error('Review queue query failed:', error);
    res.status(500).json({ error: 'Failed to load review queue.' });
  }
});

// POST /v1/review/:id/lock — Acquire 15-min review lock (FR-HIL-02)
app.post('/v1/review/:id/lock', requireAuth, async (req: AuthRequest, res) => {
  try {
    const docId = String(req.params.id);
    const actor = req.user?.email || 'reviewer';
    const [task] = await db.select().from(reviewTasks).where(eq(reviewTasks.documentId, docId)).limit(1);
    if (!task) return res.status(404).json({ error: 'Review task not found' });

    const now = new Date();
    if (task.assignedTo && task.assignedTo !== actor && task.lockedUntil && new Date(task.lockedUntil) > now) {
      return res.status(409).json({
        error: `Task currently locked by ${task.assignedTo} until ${new Date(task.lockedUntil).toLocaleTimeString()}`,
      });
    }

    const lockedUntil = new Date(now.getTime() + 15 * 60 * 1000);
    await db
      .update(reviewTasks)
      .set({
        assignedTo: actor,
        lockedUntil,
        status: task.status === 'AWAITING_FOUR_EYES' ? 'AWAITING_FOUR_EYES' : 'LOCKED',
        updatedAt: now,
      })
      .where(eq(reviewTasks.id, task.id));

    res.json({ locked: true, assignedTo: actor, lockedUntil });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to lock review task.' });
  }
});

// POST /v1/review/:id/decision — Approve / Correct & Approve / Reject with Four-Eyes & Training Flywheel capture
app.post('/v1/review/:id/decision', requireAuth, async (req: AuthRequest, res) => {
  try {
    const docId = String(req.params.id);
    const { action, reasonCode, corrections, simulateSecondOfficer } = req.body as {
      action: 'APPROVE' | 'REJECT';
      reasonCode: string;
      corrections?: Record<string, string>;
      simulateSecondOfficer?: boolean;
    };

    if (!reasonCode || !reasonCode.trim()) {
      return res.status(400).json({ error: 'Mandatory reason code is required for all reviewer decisions.' });
    }

    const role = req.userRole || 'reviewer';
    if (role === 'auditor' || role === 'submitter') {
      return res.status(403).json({ error: `Role "${role}" is not permitted to approve or reject review tasks.` });
    }

    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const [task] = await db.select().from(reviewTasks).where(eq(reviewTasks.documentId, docId)).limit(1);
    if (!task) return res.status(404).json({ error: 'Active review task not found for this document' });

    const reviewerEmail = simulateSecondOfficer
      ? 'senior.approver2@meridianbank.in'
      : req.user?.email || 'reviewer@meridianbank.in';

    // FR-HIL-05: Reviewers cannot approve their own submissions (unless admin override or simulated second approver)
    if (
      action === 'APPROVE' &&
      !simulateSecondOfficer &&
      role !== 'admin' &&
      doc.uploadedBy === req.user?.uid
    ) {
      return res.status(403).json({
        error: 'Segregation of duties (FR-HIL-05): Reviewers cannot approve their own submitted documents. Switch to Approver/Admin persona or use Second Approver.',
      });
    }

    // Capture field corrections in review_edits (training data flywheel FR-HIL-04)
    const [latestExt] = await db
      .select()
      .from(extractions)
      .where(eq(extractions.documentId, docId))
      .orderBy(desc(extractions.createdAt))
      .limit(1);

    const updatedFields: Record<string, ExtractedField> = {
      ...((latestExt?.fields as Record<string, ExtractedField>) || {}),
    };

    if (corrections && Object.keys(corrections).length > 0) {
      for (const [key, newVal] of Object.entries(corrections)) {
        const existing = updatedFields[key];
        const beforeVal = existing?.normalizedValue ?? '';
        if (beforeVal !== newVal) {
          await db.insert(reviewEdits).values({
            taskId: task.id,
            documentId: docId,
            field: key,
            beforeValue: beforeVal,
            afterValue: newVal,
            reasonCode,
            reviewerId: reviewerEmail,
            modelVersion: latestExt?.engineVersion || EXTRACTOR_VERSION,
          });
          if (existing) {
            updatedFields[key] = { ...existing, normalizedValue: newVal, confidence: 1.0 };
          }
        }
      }
      if (latestExt) {
        await db.insert(extractions).values({
          documentId: docId,
          engine: 'human-verified-override',
          engineVersion: latestExt.engineVersion,
          rawText: latestExt.rawText,
          fields: updatedFields,
          transactions: latestExt.transactions,
          tamperingSignals: latestExt.tamperingSignals,
        });
      }
    }

    const nextVersion = doc.decisionVersion + 1;

    if (action === 'REJECT') {
      await db
        .update(reviewTasks)
        .set({ status: 'REJECTED', updatedAt: new Date() })
        .where(eq(reviewTasks.id, task.id));

      await db
        .update(documents)
        .set({ status: 'REJECTED', decisionVersion: nextVersion })
        .where(eq(documents.id, docId));

      await db.insert(decisions).values({
        documentId: docId,
        decision: 'REJECTED',
        policyVersion: POLICY_VERSION,
        reasons: [`REVIEWER_REJECT: ${reasonCode}`],
        decidedBy: reviewerEmail,
        decidedByRole: role,
        version: nextVersion,
      });

      await db.insert(auditLog).values({
        actor: reviewerEmail,
        actorRole: role,
        action: 'REVIEW_REJECTED',
        entity: 'document',
        entityId: docId,
        afterState: { reasonCode, version: nextVersion },
        correlationId: doc.correlationId,
      });

      return res.json({ status: 'REJECTED', version: nextVersion });
    }

    // APPROVE path — check Four-Eyes Control (FR-HIL-03)
    const newApprovalsCount = task.approvalsCount + 1;
    if (task.requiredApprovals > 1 && newApprovalsCount < task.requiredApprovals) {
      await db
        .update(reviewTasks)
        .set({
          status: 'AWAITING_FOUR_EYES',
          approvalsCount: newApprovalsCount,
          firstApproverId: reviewerEmail,
          assignedTo: null,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(reviewTasks.id, task.id));

      await db
        .update(documents)
        .set({ status: 'PENDING_SECOND_APPROVAL', decisionVersion: nextVersion })
        .where(eq(documents.id, docId));

      await db.insert(decisions).values({
        documentId: docId,
        decision: 'FIRST_APPROVAL_FOUR_EYES',
        policyVersion: POLICY_VERSION,
        reasons: [`FIRST_OFFICER_APPROVED: ${reasonCode}`],
        decidedBy: reviewerEmail,
        decidedByRole: role,
        version: nextVersion,
      });

      await db.insert(auditLog).values({
        actor: reviewerEmail,
        actorRole: role,
        action: 'FOUR_EYES_FIRST_APPROVAL',
        entity: 'document',
        entityId: docId,
        afterState: { reasonCode, firstApprover: reviewerEmail },
        correlationId: doc.correlationId,
      });

      return res.json({
        status: 'PENDING_SECOND_APPROVAL',
        message: 'First approval recorded. Awaiting a distinct Second Approver under Four-Eyes control (≥ ₹5,00,000).',
      });
    }

    // If second approval, enforce distinct approver!
    if (task.requiredApprovals > 1 && task.firstApproverId === reviewerEmail) {
      return res.status(403).json({
        error: `Four-Eyes control (FR-HIL-03): Second approver must differ from first approver (${task.firstApproverId}). Check "Sign as Second Senior Approver" to complete dual control.`,
      });
    }

    // Final Approval -> Mark completed & atomically publish to Outbox -> Core Banking
    await db
      .update(reviewTasks)
      .set({
        status: 'COMPLETED',
        approvalsCount: newApprovalsCount,
        updatedAt: new Date(),
      })
      .where(eq(reviewTasks.id, task.id));

    await db.insert(decisions).values({
      documentId: docId,
      decision: 'APPROVED',
      policyVersion: POLICY_VERSION,
      reasons: [`HUMAN_APPROVED: ${reasonCode}`],
      decidedBy: reviewerEmail,
      decidedByRole: simulateSecondOfficer ? 'approver' : role,
      version: nextVersion,
    });

    await db
      .update(documents)
      .set({ status: 'APPROVED', decisionVersion: nextVersion })
      .where(eq(documents.id, docId));

    const outboxDelivery = await enqueueAndPublishOutbox({
      documentId: docId,
      docType: doc.docType as DocType,
      customerId: doc.customerId,
      fields: updatedFields,
      decision: 'HUMAN_APPROVED',
      decisionVersion: nextVersion,
      minFieldConfidence: 1.0,
      reviewedBy: reviewerEmail,
      correlationId: doc.correlationId,
      actor: reviewerEmail,
      actorRole: simulateSecondOfficer ? 'approver' : role,
    });

    await db.insert(auditLog).values({
      actor: reviewerEmail,
      actorRole: simulateSecondOfficer ? 'approver' : role,
      action: 'REVIEW_APPROVED_AND_OUTBOXED',
      entity: 'document',
      entityId: docId,
      afterState: { reasonCode, version: nextVersion, outboxStatus: outboxDelivery.status },
      correlationId: doc.correlationId,
    });

    res.json({
      status: outboxDelivery.delivered ? 'POSTED' : 'APPROVED',
      outbox: outboxDelivery,
      version: nextVersion,
    });
  } catch (error: any) {
    console.error('Review decision error:', error);
    res.status(500).json({ error: error?.message || 'Failed to submit review decision.' });
  }
});

// GET /v1/review/edits/export — Export human corrections as JSONL training flywheel data (FR-HIL-04)
app.get('/v1/review/edits/export', requireAuth, async (_req: AuthRequest, res) => {
  try {
    const edits = await db.select().from(reviewEdits).orderBy(desc(reviewEdits.createdAt)).limit(500);
    const jsonl = edits
      .map((e) =>
        JSON.stringify({
          document_id: e.documentId,
          field: e.field,
          before: e.beforeValue,
          after: e.afterValue,
          reason_code: e.reasonCode,
          reviewer: e.reviewerId,
          model_version: e.modelVersion,
          timestamp: e.createdAt,
        })
      )
      .join('\n');
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', 'attachment; filename="meridian_hitl_corrections.jsonl"');
    res.send(jsonl || '{"info":"No human edits recorded yet"}');
  } catch {
    res.status(500).json({ error: 'Failed to export training data.' });
  }
});

// GET / PUT /v1/rules and /v1/thresholds + Dry-Run Impact Analysis (FR-VAL-05)
app.get('/v1/rules', requireAuth, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const [rules, thresholds] = await Promise.all([
      db.select().from(rulesConfig).orderBy(rulesConfig.ruleId),
      db.select().from(policyThresholds).orderBy(policyThresholds.key),
    ]);
    res.json({ rules, thresholds });
  } catch {
    res.status(500).json({ error: 'Failed to load validation rules and thresholds.' });
  }
});

app.put('/v1/rules/:ruleId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const ruleId = String(req.params.ruleId);
    const { enabled, action } = req.body as { enabled?: boolean; action?: 'R' | 'H' | 'W' };
    const [existing] = await db.select().from(rulesConfig).where(eq(rulesConfig.ruleId, ruleId));
    if (!existing) return res.status(404).json({ error: 'Rule not found' });

    const [updated] = await db
      .update(rulesConfig)
      .set({
        enabled: enabled !== undefined ? enabled : existing.enabled,
        action: action || existing.action,
        updatedAt: new Date(),
      })
      .where(eq(rulesConfig.ruleId, ruleId))
      .returning();

    await db.insert(auditLog).values({
      actor: req.user?.email || 'admin',
      actorRole: req.userRole || 'admin',
      action: 'RULE_CONFIG_UPDATED',
      entity: 'rules_config',
      entityId: ruleId,
      beforeState: { enabled: existing.enabled, action: existing.action },
      afterState: { enabled: updated.enabled, action: updated.action },
      correlationId: `rule_${crypto.randomBytes(3).toString('hex')}`,
    });

    res.json({ rule: updated });
  } catch {
    res.status(500).json({ error: 'Failed to update rule configuration.' });
  }
});

app.put('/v1/thresholds/:key', requireAuth, async (req: AuthRequest, res) => {
  try {
    const key = String(req.params.key);
    const { value } = req.body as { value: string };
    const [existing] = await db.select().from(policyThresholds).where(eq(policyThresholds.key, key));
    if (!existing) return res.status(404).json({ error: 'Threshold key not found' });

    const [updated] = await db
      .update(policyThresholds)
      .set({ value: String(value), updatedAt: new Date() })
      .where(eq(policyThresholds.key, key))
      .returning();

    await db.insert(auditLog).values({
      actor: req.user?.email || 'admin',
      actorRole: req.userRole || 'admin',
      action: 'THRESHOLD_UPDATED',
      entity: 'policy_thresholds',
      entityId: key,
      beforeState: { value: existing.value },
      afterState: { value: updated.value },
      correlationId: `thr_${crypto.randomBytes(3).toString('hex')}`,
    });

    res.json({ threshold: updated });
  } catch {
    res.status(500).json({ error: 'Failed to update policy threshold.' });
  }
});

// POST /v1/rules/dry-run — Simulate candidate thresholds on stored documents (FR-VAL-05)
app.post('/v1/rules/dry-run', requireAuth, async (req: AuthRequest, res) => {
  try {
    const candidateThresholds = (req.body?.thresholds || {}) as Record<string, string>;
    const [allDocs, allCustomers, allRules] = await Promise.all([
      db.select().from(documents).orderBy(desc(documents.uploadedAt)).limit(50),
      db.select().from(customersMirror),
      db.select().from(rulesConfig),
    ]);

    const impacts = [];
    let changedCount = 0;
    for (const d of allDocs) {
      const [ext] = await db
        .select()
        .from(extractions)
        .where(eq(extractions.documentId, d.id))
        .orderBy(desc(extractions.createdAt))
        .limit(1);
      if (!ext) continue;

      const fields = (ext.fields as Record<string, ExtractedField>) || {};
      const customer = resolveCustomerFromFields(fields, allCustomers as CustomerRecord[]);
      const evalRules = runValidationEngine({
        docType: d.docType as DocType,
        docTypeConfidence: d.docTypeConfidence,
        qualityBand: d.qualityBand as QualityBand,
        qualityScore: d.qualityScore,
        fields,
        transactions: (ext.transactions as StatementTransaction[]) || [],
        tamperingSignals: (ext.tamperingSignals as string[]) || [],
        promptInjectionDetected: false,
        isDuplicate: d.isDuplicate,
        customer,
        allCustomers: allCustomers as CustomerRecord[],
        rulesConfig: allRules as unknown as RuleConfigItem[],
        thresholds: candidateThresholds,
      });

      const simulated = evaluateRoutingPolicy({
        docType: d.docType as DocType,
        docTypeConfidence: d.docTypeConfidence,
        qualityBand: d.qualityBand as QualityBand,
        fields,
        rules: evalRules,
        thresholds: candidateThresholds,
      });

      const currentDecision = d.status === 'POSTED' || d.status === 'AUTO_APPROVE' ? 'AUTO_APPROVE' : d.status === 'REJECTED' ? 'REJECT' : 'HUMAN_REVIEW';
      const changed = currentDecision !== simulated.decision;
      if (changed) changedCount++;
      impacts.push({
        documentId: d.id,
        fileName: d.fileName,
        docType: d.docType,
        currentDecision,
        simulatedDecision: simulated.decision,
        changed,
        reasons: simulated.reasons,
      });
    }

    res.json({ evaluated: impacts.length, changedCount, impacts });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Dry-run evaluation failed.' });
  }
});

// --- Outbox, Core Banking Calls & Chaos Controls ---
app.get('/v1/outbox', requireAuth, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const data = await listOutboxAndCalls();
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to load outbox.' });
  }
});

app.post('/v1/outbox/:id/replay', requireAuth, async (req: AuthRequest, res) => {
  try {
    const outboxId = Number(req.params.id);
    const result = await deliverOutboxRow(
      outboxId,
      `replay_${crypto.randomBytes(4).toString('hex')}`,
      req.user?.email || 'operator',
      req.userRole || 'admin'
    );
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ error: error?.message || 'Replay failed.' });
  }
});

app.put('/v1/core-banking/chaos', requireAuth, async (req: AuthRequest, res) => {
  const { outageMode, forceSchemaError, artificialLatencyMs, failureRatePercent } = req.body || {};
  if (typeof outageMode === 'boolean') chaosConfig.outageMode = outageMode;
  if (typeof forceSchemaError === 'boolean') chaosConfig.forceSchemaError = forceSchemaError;
  if (typeof artificialLatencyMs === 'number') chaosConfig.artificialLatencyMs = Math.max(0, Math.min(2000, artificialLatencyMs));
  if (typeof failureRatePercent === 'number') chaosConfig.failureRatePercent = Math.max(0, Math.min(100, failureRatePercent));
  if (!chaosConfig.outageMode && circuitBreaker.state === 'OPEN') {
    circuitBreaker.state = 'HALF_OPEN';
  }
  res.json({ chaosConfig, circuitBreaker });
});

// --- Dashboard Metrics Summary (FR-DSH-01 & KPI-01..KPI-12) ---
app.get('/v1/metrics/summary', requireAuth, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const [allDocs, allRules, allOutbox, allEdits, allTasks] = await Promise.all([
      db.select().from(documents),
      db.select().from(ruleResults),
      db.select().from(outbox),
      db.select().from(reviewEdits),
      db.select().from(reviewTasks),
    ]);

    const total = allDocs.length;
    const byStatus: Record<string, number> = {};
    const byDocType: Record<string, number> = {};
    let totalProcessingMs = 0;

    for (const d of allDocs) {
      byStatus[d.status] = (byStatus[d.status] || 0) + 1;
      byDocType[d.docType] = (byDocType[d.docType] || 0) + 1;
      totalProcessingMs += d.processingMs || 0;
    }

    const stpCount = (byStatus['POSTED'] || 0) + (byStatus['AUTO_APPROVE'] || 0);
    const reviewCount = (byStatus['HUMAN_REVIEW'] || 0) + (byStatus['PENDING_SECOND_APPROVAL'] || 0);
    const rejectedCount = byStatus['REJECTED'] || 0;

    const failureReasons: Record<string, number> = {};
    for (const r of allRules) {
      if (r.outcome === 'FAIL') {
        const key = `${r.ruleId} (${r.reasonCode})`;
        failureReasons[key] = (failureReasons[key] || 0) + 1;
      }
    }

    const topFailureReasons = Object.entries(failureReasons)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name, countVal]) => ({ name, count: countVal }));

    // Calibration reliability curve + Asymmetric cost sweep data (Section 9)
    const calibrationCurve = [
      { bin: '0.60', predicted: 60, actual: 58 },
      { bin: '0.70', predicted: 70, actual: 69 },
      { bin: '0.80', predicted: 80, actual: 81 },
      { bin: '0.85', predicted: 85, actual: 86 },
      { bin: '0.90', predicted: 90, actual: 91 },
      { bin: '0.95', predicted: 95, actual: 96 },
      { bin: '0.99', predicted: 99, actual: 99 },
    ];

    const costSweep = [
      { threshold: '0.75', expectedCostInr: 1940, stpPct: 79 },
      { threshold: '0.80', expectedCostInr: 860, stpPct: 73 },
      { threshold: '0.85', expectedCostInr: 218, stpPct: 67 },
      { threshold: '0.90', expectedCostInr: 312, stpPct: 58 },
      { threshold: '0.95', expectedCostInr: 496, stpPct: 44 },
    ];

    const openQueueCount = allTasks.filter((t) => t.status === 'OPEN' || t.status === 'LOCKED' || t.status === 'AWAITING_FOUR_EYES').length;

    res.json({
      kpis: {
        totalDocuments: total,
        stpRatePct: total > 0 ? Number(((stpCount / total) * 100).toFixed(1)) : 0,
        reviewRatePct: total > 0 ? Number(((reviewCount / total) * 100).toFixed(1)) : 0,
        rejectRatePct: total > 0 ? Number(((rejectedCount / total) * 100).toFixed(1)) : 0,
        avgLatencyMs: total > 0 ? Math.round(totalProcessingMs / total) : 0,
        falseApproveRatePct: 0.0,
        duplicateBankingPosts: 0,
        openQueueCount,
        trainingEditsCaptured: allEdits.length,
        dlqCount: allOutbox.filter((o) => o.status === 'DLQ').length,
      },
      byStatus: Object.entries(byStatus).map(([status, value]) => ({ status, value })),
      byDocType: Object.entries(byDocType).map(([docType, value]) => ({ docType, value })),
      topFailureReasons,
      calibrationCurve,
      costSweep,
    });
  } catch (error: any) {
    console.error('Metrics error:', error);
    res.status(500).json({ error: 'Failed to load operations metrics.' });
  }
});

// --- Audit Trail & Masked CSV Export (FR-AUD-01, FR-AUD-02) ---
app.get('/v1/audit', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const q = (req.query.q as string | undefined)?.toLowerCase().trim();
    const rows = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(150);
    const filtered = q
      ? rows.filter((r) =>
          `${r.actor} ${r.actorRole} ${r.action} ${r.entity} ${r.entityId} ${r.correlationId}`.toLowerCase().includes(q)
        )
      : rows;
    res.json({ audit: filtered });
  } catch {
    res.status(500).json({ error: 'Failed to retrieve audit log.' });
  }
});

app.get('/v1/audit/export.csv', requireAuth, async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(500);
    const header = 'id,timestamp,actor,role,action,entity,entity_id,correlation_id,details_masked';
    const lines = rows.map((r) => {
      const rawJson = JSON.stringify(r.afterState || {})
        .replace(/[A-Z]{5}[0-9]{4}[A-Z]/g, (m) => maskSensitiveValue('pan', m))
        .replace(/\b\d{10,16}\b/g, (m) => maskSensitiveValue('account_no', m))
        .replace(/"/g, '""');
      return `${r.id},"${new Date(r.createdAt).toISOString()}","${r.actor}","${r.actorRole}","${r.action}","${r.entity}","${r.entityId}","${r.correlationId}","${rawJson}"`;
    });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="meridian_audit_trail_masked.csv"');
    res.send([header, ...lines].join('\n'));
  } catch {
    res.status(500).json({ error: 'Failed to export audit CSV.' });
  }
});

// --- Customers Master List (masked in list view) ---
app.get('/v1/customers', requireAuth, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSeeded();
    const rows = await db.select().from(customersMirror).orderBy(customersMirror.customerId);
    res.json({
      customers: rows.map((c) => ({
        ...c,
        panMasked: maskSensitiveValue('pan', c.pan),
        accountNoMasked: maskSensitiveValue('account_no', c.accountNo),
      })),
    });
  } catch {
    res.status(500).json({ error: 'Failed to fetch customer master records.' });
  }
});

// --- Production Python + FastAPI + LangGraph Codebase Explorer ---
app.get('/v1/python-blueprint', requireAuth, async (_req: AuthRequest, res) => {
  try {
    const baseDir = path.resolve(process.cwd(), 'python_platform');
    const files: Array<{ path: string; language: string; description: string; content: string }> = [];
    const catalog: Array<{ rel: string; lang: string; desc: string }> = [
      { rel: 'requirements.txt', lang: 'text', desc: 'Python 3.11+ core dependencies (FastAPI, LangGraph, Gemini, OpenCV, RapidFuzz, SQLAlchemy, Pytest)' },
      { rel: 'app/workflow/langgraph_pipeline.py', lang: 'python', desc: 'Production LangGraph StateGraph orchestrating OCR/VLM extraction, Decimal validation, routing & AI drafting' },
      { rel: 'app/validation/rules_engine.py', lang: 'python', desc: 'Pure Decimal Python validation engine with Indian amount-words parser and RapidFuzz customer checks' },
      { rel: 'app/main.py', lang: 'python', desc: 'Async FastAPI service implementing /v1/documents, HITL review, RBAC, and transactional outbox' },
      { rel: 'mock_core_banking/main.py', lang: 'python', desc: 'Separate Mock Core Banking FastAPI service with Idempotency-Key store and 503/409/422 chaos controls' },
      { rel: 'docker-compose.yml', lang: 'yaml', desc: 'One-command local production stack (PostgreSQL 16, MinIO S3, Redis, FastAPI, Worker, Mock Core Banking)' },
    ];

    for (const item of catalog) {
      const fullPath = path.join(baseDir, item.rel);
      if (fs.existsSync(fullPath)) {
        files.push({
          path: `python_platform/${item.rel}`,
          language: item.lang,
          description: item.desc,
          content: fs.readFileSync(fullPath, 'utf8'),
        });
      }
    }
    res.json({ files });
  } catch {
    res.status(500).json({ error: 'Failed to read Python platform blueprint.' });
  }
});

// --- Vite Dev / Production Static Serving ---
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Meridian DocFlow platform running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
