import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  doublePrecision,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default('Bank Operator'),
  role: text('role').notNull().default('reviewer'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const customersMirror = pgTable('customers_mirror', {
  customerId: text('customer_id').primaryKey(),
  name: text('name').notNull(),
  fatherName: text('father_name').notNull(),
  dob: text('dob').notNull(),
  pan: text('pan').notNull(),
  accountNo: text('account_no').notNull(),
  ifsc: text('ifsc').notNull(),
  bankName: text('bank_name').notNull(),
  branch: text('branch').notNull(),
  address: text('address').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const documents = pgTable('documents', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull(),
  fileName: text('file_name').notNull(),
  sha256: text('sha256').notNull(),
  storageUri: text('storage_uri').notNull(),
  mime: text('mime').notNull(),
  pages: integer('pages').notNull().default(1),
  fileSizeBytes: integer('file_size_bytes').notNull().default(0),
  imageDataUrl: text('image_data_url'),
  uploadedBy: text('uploaded_by').notNull(),
  uploadedByEmail: text('uploaded_by_email').notNull(),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
  status: text('status').notNull().default('PROCESSING'),
  docType: text('doc_type').notNull().default('UNKNOWN'),
  docTypeConfidence: doublePrecision('doc_type_confidence').notNull().default(0),
  customerId: text('customer_id'),
  qualityScore: doublePrecision('quality_score').notNull().default(0),
  qualityBand: text('quality_band').notNull().default('clean'),
  correlationId: text('correlation_id').notNull(),
  workflowTrace: jsonb('workflow_trace').default([]),
  aiDraft: jsonb('ai_draft'),
  decisionVersion: integer('decision_version').notNull().default(1),
  isDuplicate: boolean('is_duplicate').notNull().default(false),
  processingMs: integer('processing_ms').notNull().default(0),
});

export const extractions = pgTable('extractions', {
  id: serial('id').primaryKey(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  engine: text('engine').notNull(),
  engineVersion: text('engine_version').notNull(),
  rawText: text('raw_text').notNull().default(''),
  fields: jsonb('fields').notNull().default({}),
  transactions: jsonb('transactions').notNull().default([]),
  tamperingSignals: jsonb('tampering_signals').notNull().default([]),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const ruleResults = pgTable('rule_results', {
  id: serial('id').primaryKey(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  ruleId: text('rule_id').notNull(),
  rulesVersion: text('rules_version').notNull(),
  outcome: text('outcome').notNull(), // PASS, WARN, FAIL
  action: text('action').notNull(), // R, H, W
  reasonCode: text('reason_code').notNull(),
  message: text('message').notNull(),
  evidence: jsonb('evidence').notNull().default({}),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const decisions = pgTable('decisions', {
  id: serial('id').primaryKey(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  decision: text('decision').notNull(), // AUTO_APPROVE, HUMAN_REVIEW, REJECT, APPROVED, REJECTED
  policyVersion: text('policy_version').notNull(),
  reasons: jsonb('reasons').notNull().default([]),
  decidedBy: text('decided_by').notNull(),
  decidedByRole: text('decided_by_role').notNull(),
  version: integer('version').notNull().default(1),
  supersedesId: integer('supersedes_id'),
  decidedAt: timestamp('decided_at').defaultNow().notNull(),
});

export const reviewTasks = pgTable('review_tasks', {
  id: serial('id').primaryKey(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  status: text('status').notNull().default('OPEN'), // OPEN, LOCKED, AWAITING_FOUR_EYES, COMPLETED, REJECTED
  priority: integer('priority').notNull().default(50),
  amountInr: text('amount_inr').notNull().default('0.00'),
  assignedTo: text('assigned_to'),
  lockedUntil: timestamp('locked_until'),
  requiredApprovals: integer('required_approvals').notNull().default(1),
  approvalsCount: integer('approvals_count').notNull().default(0),
  firstApproverId: text('first_approver_id'),
  slaDueAt: timestamp('sla_due_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const reviewEdits = pgTable('review_edits', {
  id: serial('id').primaryKey(),
  taskId: integer('task_id')
    .references(() => reviewTasks.id, { onDelete: 'cascade' })
    .notNull(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  field: text('field').notNull(),
  beforeValue: text('before_value').notNull(),
  afterValue: text('after_value').notNull(),
  reasonCode: text('reason_code').notNull(),
  reviewerId: text('reviewer_id').notNull(),
  modelVersion: text('model_version').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const outbox = pgTable('outbox', {
  id: serial('id').primaryKey(),
  documentId: text('document_id')
    .references(() => documents.id, { onDelete: 'cascade' })
    .notNull(),
  eventType: text('event_type').notNull(),
  targetEndpoint: text('target_endpoint').notNull(),
  payload: jsonb('payload').notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  status: text('status').notNull().default('PENDING'), // PENDING, SENT, RETRYING, DLQ
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at').defaultNow().notNull(),
  lastError: text('last_error'),
  responseBody: jsonb('response_body'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const bankingCalls = pgTable('banking_calls', {
  id: serial('id').primaryKey(),
  outboxId: integer('outbox_id')
    .references(() => outbox.id, { onDelete: 'cascade' })
    .notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  endpoint: text('endpoint').notNull(),
  requestPayload: jsonb('request_payload').notNull(),
  responseStatus: integer('response_status').notNull(),
  responseBody: jsonb('response_body').notNull(),
  latencyMs: integer('latency_ms').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const auditLog = pgTable('audit_log', {
  id: serial('id').primaryKey(),
  actor: text('actor').notNull(),
  actorRole: text('actor_role').notNull(),
  action: text('action').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull(),
  beforeState: jsonb('before_state'),
  afterState: jsonb('after_state'),
  correlationId: text('correlation_id').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const rulesConfig = pgTable('rules_config', {
  ruleId: text('rule_id').primaryKey(),
  docType: text('doc_type').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  action: text('action').notNull(), // R, H, W
  enabled: boolean('enabled').notNull().default(true),
  version: text('version').notNull().default('rules-1.4.0'),
  params: jsonb('params').notNull().default({}),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const policyThresholds = pgTable('policy_thresholds', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  description: text('description').notNull(),
  version: text('version').notNull().default('policy-1.4.0'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
