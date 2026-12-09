export type DocType =
  | 'CHEQUE'
  | 'BANK_STATEMENT'
  | 'KYC_PAN_CARD'
  | 'KYC_ADDRESS_PROOF_UTILITY_BILL'
  | 'INVOICE_RECEIPT'
  | 'OTHER_UNSUPPORTED'
  | 'UNKNOWN';

export type DocStatus =
  | 'PROCESSING'
  | 'AUTO_APPROVE'
  | 'HUMAN_REVIEW'
  | 'PENDING_SECOND_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'POSTED'
  | 'FAILED';

export type QualityBand = 'clean' | 'moderate' | 'poor';

export type BankRole = 'submitter' | 'reviewer' | 'approver' | 'auditor' | 'admin';

export interface BoundingBox {
  page: number;
  x: number; // 0-1000 normalized
  y: number; // 0-1000 normalized
  w: number; // 0-1000 normalized
  h: number; // 0-1000 normalized
}

export interface ExtractedField {
  key: string;
  label: string;
  rawValue: string;
  normalizedValue: string;
  confidence: number; // 0..1 calibrated
  bbox?: BoundingBox;
  sourceEngine: string;
  critical?: boolean;
  sensitive?: boolean;
}

export interface StatementTransaction {
  date: string;
  narration: string;
  debit: string; // Decimal string
  credit: string; // Decimal string
  balance: string; // Decimal string
}

export interface RuleEvaluation {
  ruleId: string;
  rulesVersion: string;
  outcome: 'PASS' | 'WARN' | 'FAIL';
  action: 'R' | 'H' | 'W';
  reasonCode: string;
  message: string;
  evidence: Record<string, unknown>;
}

export interface WorkflowNodeStep {
  node: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed';
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  summary?: string;
  edgeTaken?: string;
}

export interface AIDraft {
  draftType:
    | 'CLEARING_CONFIRMATION'
    | 'DISCREPANCY_NOTICE'
    | 'REJECTION_MEMO'
    | 'KYC_VERIFICATION_LETTER'
    | 'RISK_ASSESSMENT_MEMO'
    | 'INVOICE_APPROVAL_NOTE';
  subject: string;
  recipient: string;
  body: string;
  actionItems: string[];
  complianceNotes: string;
  generatedAt: string;
  modelVersion: string;
}

export interface CustomerRecord {
  customerId: string;
  name: string;
  fatherName: string;
  dob: string;
  pan: string;
  accountNo: string;
  ifsc: string;
  bankName: string;
  branch: string;
  address: string;
}

export interface DocumentDetail {
  id: string;
  batchId: string;
  fileName: string;
  sha256: string;
  storageUri: string;
  mime: string;
  pages: number;
  fileSizeBytes: number;
  imageDataUrl: string | null;
  uploadedBy: string;
  uploadedByEmail: string;
  uploadedAt: string;
  status: DocStatus;
  docType: DocType;
  docTypeConfidence: number;
  customerId: string | null;
  qualityScore: number;
  qualityBand: QualityBand;
  correlationId: string;
  workflowTrace: WorkflowNodeStep[];
  aiDraft: AIDraft | null;
  decisionVersion: number;
  isDuplicate: boolean;
  processingMs: number;
  extraction?: {
    id: number;
    engine: string;
    engineVersion: string;
    rawText: string;
    fields: Record<string, ExtractedField>;
    transactions: StatementTransaction[];
    tamperingSignals: string[];
    createdAt: string;
  } | null;
  ruleResults?: RuleEvaluation[];
  decisions?: Array<{
    id: number;
    decision: string;
    policyVersion: string;
    reasons: string[];
    decidedBy: string;
    decidedByRole: string;
    version: number;
    decidedAt: string;
  }>;
  reviewTask?: {
    id: number;
    status: string;
    priority: number;
    amountInr: string;
    assignedTo: string | null;
    lockedUntil: string | null;
    requiredApprovals: number;
    approvalsCount: number;
    firstApproverId: string | null;
    slaDueAt: string;
  } | null;
  customer?: CustomerRecord | null;
}

export interface RuleConfigItem {
  ruleId: string;
  docType: string;
  name: string;
  description: string;
  action: 'R' | 'H' | 'W';
  enabled: boolean;
  version: string;
  params: Record<string, unknown>;
}

export interface PolicyThresholdItem {
  key: string;
  value: string;
  description: string;
  version: string;
}
