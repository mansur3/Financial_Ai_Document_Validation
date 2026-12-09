import crypto from 'crypto';
import { count } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLog,
  bankingCalls,
  customersMirror,
  decisions,
  documents,
  extractions,
  outbox,
  policyThresholds,
  reviewTasks,
  ruleResults,
  rulesConfig,
} from './schema.ts';

function makeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export const SYNTHETIC_CUSTOMERS = [
  {
    customerId: 'CUST1013',
    name: 'Sneha Bose',
    fatherName: 'Subrata Bose',
    dob: '1989-07-14',
    pan: 'AFKPB4821M',
    accountNo: '977630621959',
    ifsc: 'HTBK0214576',
    bankName: 'Harbor Trust Bank',
    branch: 'Salt Lake Sector V, Kolkata',
    address: '42 Block BJ, Salt Lake Sector II, Kolkata, West Bengal 700091',
  },
  {
    customerId: 'CUST1004',
    name: 'Rajeshwar Kulkarni',
    fatherName: 'Madhav Kulkarni',
    dob: '1982-03-22',
    pan: 'BCPPK7742R',
    accountNo: '101948728483',
    ifsc: 'MNBL0004812',
    bankName: 'Meridian National Bank',
    branch: 'Bandra Kurla Complex, Mumbai',
    address: 'Flat 1104, Oceanic Heights, Bandra West, Mumbai, Maharashtra 400050',
  },
  {
    customerId: 'CUST1007',
    name: 'Ananya Deshmukh',
    fatherName: 'Prakash Deshmukh',
    dob: '1991-11-05',
    pan: 'CDPPD9123K',
    accountNo: '309482716501',
    ifsc: 'MNBL0001920',
    bankName: 'Meridian National Bank',
    branch: 'Indiranagar, Bengaluru',
    address: '18 12th Main Road, HAL 2nd Stage, Indiranagar, Bengaluru, Karnataka 560038',
  },
  {
    customerId: 'CUST1019',
    name: 'Vikramaditya Nair',
    fatherName: 'Gopalakrishnan Nair',
    dob: '1978-09-30',
    pan: 'DEFPN3318Q',
    accountNo: '504928173645',
    ifsc: 'MNBL0002741',
    bankName: 'Meridian National Bank',
    branch: 'MG Road, Kochi',
    address: '7B Marine Drive Enclave, Ernakulam, Kochi, Kerala 682031',
  },
  {
    customerId: 'CUST1022',
    name: 'Meera Iyer',
    fatherName: 'Sundaram Iyer',
    dob: '1994-01-19',
    pan: 'EGHPI6504L',
    accountNo: '618273645509',
    ifsc: 'MNBL0003105',
    bankName: 'Meridian National Bank',
    branch: 'T Nagar, Chennai',
    address: '29 Habibullah Road, T Nagar, Chennai, Tamil Nadu 600017',
  },
  {
    customerId: 'CUST1028',
    name: 'Arjun Malhotra',
    fatherName: 'Harish Malhotra',
    dob: '1986-05-11',
    pan: 'FJKPM2940T',
    accountNo: '729184650213',
    ifsc: 'MNBL0000514',
    bankName: 'Meridian National Bank',
    branch: 'Connaught Place, New Delhi',
    address: 'D-14 Greater Kailash Part I, New Delhi 110048',
  },
];

export const DEFAULT_RULES = [
  { ruleId: 'CHQ-01', docType: 'CHEQUE', name: 'Amount Words vs Numerals', description: 'Parsed Indian numbering words must equal numeric amount within ₹0.01.', action: 'H' },
  { ruleId: 'CHQ-02', docType: 'CHEQUE', name: 'Cheque Staleness Check', description: 'Cheque date must not be older than 3 months (90 days) from as-of date.', action: 'R' },
  { ruleId: 'CHQ-03', docType: 'CHEQUE', name: 'Post-Dated Cheque Check', description: 'Cheque date must not be in the future relative to as-of date.', action: 'R' },
  { ruleId: 'CHQ-04', docType: 'CHEQUE', name: 'Authorised Signature Presence', description: 'Visible signature must be present in the cheque signatory zone.', action: 'R' },
  { ruleId: 'CHQ-05', docType: 'CHEQUE', name: 'Payee / Amount Tampering Guard', description: 'Flag overwriting, strike-through, or fluid alterations on payee/amount.', action: 'H' },
  { ruleId: 'CHQ-06', docType: 'CHEQUE', name: 'Core Banking Account & Holder Match', description: 'Account number and IFSC exist in core master; holder name fuzzy-matches ≥ 0.85.', action: 'H' },
  { ruleId: 'CHQ-07', docType: 'CHEQUE', name: 'High-Value Four-Eyes Policy Limit', description: 'Cheques ≥ ₹5,00,000 require mandatory human review and dual approvers.', action: 'H' },
  { ruleId: 'STM-01', docType: 'BANK_STATEMENT', name: 'Running Balance Continuity', description: 'Running balance = previous balance + credit − debit per row (₹0.01 tolerance).', action: 'H' },
  { ruleId: 'STM-02', docType: 'BANK_STATEMENT', name: 'Statement Summary Reconciliation', description: 'Opening + total credits − total debits must match printed closing balance.', action: 'H' },
  { ruleId: 'STM-03', docType: 'BANK_STATEMENT', name: 'Statement Holder Verification', description: 'Account holder matches customer master exactly or within fuzzy policy band.', action: 'H' },
  { ruleId: 'STM-04', docType: 'BANK_STATEMENT', name: 'Statement Period Chronology', description: 'All statement transactions fall inside statement period and in ascending date order.', action: 'W' },
  { ruleId: 'KYC-01', docType: 'KYC_PAN_CARD', name: 'PAN Format & Entity Type', description: 'PAN must match ^[A-Z]{5}[0-9]{4}[A-Z]$ with 4th character P for individuals.', action: 'R' },
  { ruleId: 'KYC-02', docType: 'KYC_PAN_CARD', name: 'PAN Holder Core Name Match', description: 'Exact ≥ 0.95 pass; 0.85–0.95 review; below 0.85 reject.', action: 'H' },
  { ruleId: 'KYC-03', docType: 'KYC_PAN_CARD', name: 'PAN DOB & Statutory Age Check', description: 'Date of birth equals customer master and applicant is at least 18 years old.', action: 'R' },
  { ruleId: 'KYC-04', docType: 'KYC_ADDRESS_PROOF_UTILITY_BILL', name: 'Utility Bill Freshness (90 Days)', description: 'Utility bill address proof must be issued within 90 days of as-of date.', action: 'R' },
  { ruleId: 'KYC-05', docType: 'KYC_ADDRESS_PROOF_UTILITY_BILL', name: 'Cross-Document KYC Name Match', description: 'Utility bill holder name matches PAN / customer master.', action: 'H' },
  { ruleId: 'KYC-06', docType: 'KYC_ADDRESS_PROOF_UTILITY_BILL', name: 'Service Address Fuzzy Verification', description: 'Token-level fuzzy match of utility service address against customer master.', action: 'H' },
  { ruleId: 'INV-01', docType: 'INVOICE_RECEIPT', name: 'Invoice Arithmetic Reconciliation', description: 'Subtotal + tax must match printed invoice grand total using Decimal precision.', action: 'H' },
  { ruleId: 'GEN-01', docType: 'ANY', name: 'Supported Document Scope Gate', description: 'Reject unsupported receipts, memos, or blank pages as OTHER_UNSUPPORTED.', action: 'R' },
  { ruleId: 'GEN-02', docType: 'ANY', name: 'Image Quality & Critical Confidence Gate', description: 'Route poor-quality scans or critical fields < 0.85 confidence to HITL review.', action: 'H' },
  { ruleId: 'GEN-03', docType: 'ANY', name: '30-Day Duplicate Hash Guard', description: 'Flag exact SHA-256 duplicates submitted within the 30-day window.', action: 'W' },
  { ruleId: 'CUST-01', docType: 'CHEQUE', name: 'IFSC & MICR CTS Consistency (Custom)', description: 'Validate 11-char RBI IFSC pattern and CTS MICR band integrity.', action: 'H' },
  { ruleId: 'CUST-02', docType: 'CHEQUE', name: '6-Digit CTS Cheque Leaf Format (Custom)', description: 'Warn if extracted cheque leaf number deviates from 6-digit CTS standard.', action: 'W' },
  { ruleId: 'CUST-03', docType: 'ANY', name: 'Prompt Injection & Payload Guard (Custom)', description: 'Reject documents containing embedded prompt-injection or instruction override text.', action: 'R' },
];

export const DEFAULT_THRESHOLDS = [
  { key: 'as_of_date', value: '2026-12-01', description: 'Reference business date for cheque staleness and utility bill 90-day rules' },
  { key: 'classification_confidence_min', value: '0.90', description: 'Minimum calibrated classification probability for STP' },
  { key: 'critical_field_confidence_min', value: '0.85', description: 'Minimum per-field confidence across critical fields for STP' },
  { key: 'cheque_auto_approve_limit_inr', value: '500000.00', description: 'Maximum INR cheque amount eligible for STP before Four-Eyes control' },
  { key: 'fuzzy_name_pass_threshold', value: '0.95', description: 'Minimum RapidFuzz name similarity for automatic pass' },
  { key: 'fuzzy_name_review_threshold', value: '0.85', description: 'Lower similarity bound for human review before automatic reject' },
  { key: 'paisa_tolerance', value: '0.01', description: 'Explicit Decimal arithmetic tolerance in INR for balance checks' },
  { key: 'cheque_stale_days', value: '90', description: 'Maximum cheque validity window in days (3 months)' },
  { key: 'utility_bill_max_days', value: '90', description: 'Maximum utility bill age in days per RBI OVD guidelines' },
];

export function renderChequeSvg(opts: {
  bankName: string;
  branch: string;
  ifsc: string;
  chequeNo: string;
  date: string;
  payee: string;
  amountWords: string;
  amountNumeric: string;
  accountNo: string;
  holderName: string;
  signed: boolean;
  tampered?: boolean;
}) {
  const [yyyy, mm, dd] = opts.date.split('-');
  const spacedDate = `${dd} ${mm} ${yyyy}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="420" viewBox="0 0 900 420">
    <rect width="900" height="420" fill="#F6F9FC" stroke="#CBD5E1" stroke-width="3" rx="6"/>
    <rect x="16" y="16" width="868" height="388" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.2" rx="4"/>
    <rect x="16" y="16" width="868" height="62" fill="#0F2942"/>
    <text x="38" y="47" font-family="sans-serif" font-size="22" font-weight="700" fill="#FFFFFF">${opts.bankName}</text>
    <text x="38" y="66" font-family="sans-serif" font-size="11" fill="#CBD5E1">${opts.branch} · IFS CODE: ${opts.ifsc}</text>
    <rect x="650" y="28" width="210" height="36" fill="#FFFFFF" rx="3"/>
    <text x="662" y="42" font-family="monospace" font-size="10" fill="#475569">DATE (DD MM YYYY)</text>
    <text x="662" y="58" font-family="monospace" font-size="16" font-weight="700" fill="#0F172A" letter-spacing="3">${spacedDate}</text>

    <text x="38" y="122" font-family="sans-serif" font-size="13" fill="#475569">PAY</text>
    <line x1="82" y1="126" x2="660" y2="126" stroke="#94A3B8" stroke-width="1"/>
    <text x="90" y="120" font-family="sans-serif" font-size="18" font-weight="600" fill="#0F172A">${opts.payee}</text>
    ${opts.tampered ? '<line x1="90" y1="114" x2="290" y2="114" stroke="#B91C1C" stroke-width="2.5"/><text x="305" y="118" font-family="sans-serif" font-size="16" font-weight="700" fill="#B91C1C">OVERWRITTEN</text>' : ''}
    <text x="680" y="122" font-family="sans-serif" font-size="12" fill="#64748B">OR BEARER</text>

    <text x="38" y="176" font-family="sans-serif" font-size="13" fill="#475569">RUPEES</text>
    <line x1="106" y1="180" x2="620" y2="180" stroke="#94A3B8" stroke-width="1"/>
    <text x="114" y="173" font-family="sans-serif" font-size="16" font-weight="600" fill="#0F172A">${opts.amountWords}</text>

    <rect x="645" y="148" width="215" height="44" fill="#F8FAFC" stroke="#0F2942" stroke-width="1.5" rx="3"/>
    <text x="660" y="177" font-family="monospace" font-size="20" font-weight="700" fill="#0F172A">₹ ${opts.amountNumeric}/-</text>

    <rect x="38" y="216" width="320" height="42" fill="#F1F5F9" stroke="#CBD5E1" rx="3"/>
    <text x="50" y="232" font-family="sans-serif" font-size="10" fill="#475569">A/C NO.</text>
    <text x="50" y="250" font-family="monospace" font-size="16" font-weight="700" fill="#0F172A">${opts.accountNo}</text>

    <text x="620" y="255" font-family="sans-serif" font-size="13" font-weight="600" fill="#0F172A">For ${opts.holderName}</text>
    ${opts.signed ? '<path d="M 635 292 Q 665 265 695 290 T 755 282 T 810 296" fill="none" stroke="#1E3A8A" stroke-width="2.6" stroke-linecap="round"/>' : '<text x="640" y="295" font-family="sans-serif" font-size="12" fill="#94A3B8">[ UNSIGNED ]</text>'}
    <line x1="610" y1="312" x2="850" y2="312" stroke="#64748B" stroke-width="1"/>
    <text x="660" y="328" font-family="sans-serif" font-size="11" fill="#475569">Authorised Signatory</text>

    <rect x="16" y="346" width="868" height="58" fill="#F8FAFC"/>
    <line x1="16" y1="346" x2="884" y2="346" stroke="#E2E8F0" stroke-width="1"/>
    <text x="230" y="382" font-family="monospace" font-size="18" font-weight="700" fill="#0F172A" letter-spacing="4">⑈ ${opts.chequeNo}⑈  400240012⑆  004812⑈ 31</text>
  </svg>`;
}

export function renderStatementSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560" viewBox="0 0 900 560">
    <rect width="900" height="560" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2"/>
    <rect x="0" y="0" width="900" height="72" fill="#0F2942"/>
    <text x="36" y="38" font-family="sans-serif" font-size="22" font-weight="700" fill="#FFFFFF">MERIDIAN NATIONAL BANK</text>
    <text x="36" y="58" font-family="sans-serif" font-size="12" fill="#CBD5E1">STATEMENT OF ACCOUNT · PERIOD: 2026-11-01 TO 2026-11-30</text>
    <text x="36" y="106" font-family="sans-serif" font-size="14" font-weight="700" fill="#0F172A">Account Holder: Ananya Deshmukh</text>
    <text x="36" y="128" font-family="monospace" font-size="13" fill="#334155">Account No: 309482716501 · IFSC: MNBL0001920</text>
    <text x="36" y="148" font-family="sans-serif" font-size="12" fill="#475569">18 12th Main Road, HAL 2nd Stage, Indiranagar, Bengaluru 560038</text>
    <rect x="590" y="90" width="274" height="68" fill="#F8FAFC" stroke="#CBD5E1" rx="4"/>
    <text x="606" y="114" font-family="monospace" font-size="12" fill="#334155">Opening Balance: ₹ 125,000.00</text>
    <text x="606" y="138" font-family="monospace" font-size="12" font-weight="700" fill="#0F172A">Closing Balance: ₹ 168,500.00</text>

    <rect x="36" y="180" width="828" height="32" fill="#F1F5F9"/>
    <text x="48" y="201" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">DATE</text>
    <text x="155" y="201" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">NARRATION</text>
    <text x="520" y="201" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">DEBIT</text>
    <text x="635" y="201" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">CREDIT</text>
    <text x="750" y="201" font-family="sans-serif" font-size="12" font-weight="700" fill="#334155">BALANCE</text>

    <text x="48" y="240" font-family="monospace" font-size="13" fill="#0F172A">2026-11-04</text>
    <text x="155" y="240" font-family="sans-serif" font-size="13" fill="#0F172A">NEFT SALARY CREDIT NOV-2026</text>
    <text x="520" y="240" font-family="monospace" font-size="13" fill="#64748B">0.00</text>
    <text x="635" y="240" font-family="monospace" font-size="13" fill="#15803D">85,000.00</text>
    <text x="750" y="240" font-family="monospace" font-size="13" fill="#0F172A">210,000.00</text>

    <text x="48" y="280" font-family="monospace" font-size="13" fill="#0F172A">2026-11-11</text>
    <text x="155" y="280" font-family="sans-serif" font-size="13" fill="#0F172A">UPI RENT PAYMENT KORAMANGALA</text>
    <text x="520" y="280" font-family="monospace" font-size="13" fill="#B91C1C">32,000.00</text>
    <text x="635" y="280" font-family="monospace" font-size="13" fill="#64748B">0.00</text>
    <text x="750" y="280" font-family="monospace" font-size="13" fill="#B91C1C">173,000.00</text>

    <text x="48" y="320" font-family="monospace" font-size="13" fill="#0F172A">2026-11-22</text>
    <text x="155" y="320" font-family="sans-serif" font-size="13" fill="#0F172A">IMPS CLOUD INFRASTRUCTURE BILL</text>
    <text x="520" y="320" font-family="monospace" font-size="13" fill="#B91C1C">4,500.00</text>
    <text x="635" y="320" font-family="monospace" font-size="13" fill="#64748B">0.00</text>
    <text x="750" y="320" font-family="monospace" font-size="13" fill="#0F172A">168,500.00</text>

    <line x1="36" y1="360" x2="864" y2="360" stroke="#CBD5E1"/>
    <text x="36" y="392" font-family="monospace" font-size="13" font-weight="700" fill="#0F172A">Total Debits: ₹ 36,500.00   |   Total Credits: ₹ 85,000.00   |   Printed Closing: ₹ 168,500.00</text>
  </svg>`;
}

export function renderPanSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="500" viewBox="0 0 840 500">
    <rect width="840" height="500" fill="#EFF6FF" stroke="#93C5FD" stroke-width="3" rx="16"/>
    <rect x="0" y="0" width="840" height="84" fill="#1E3A8A" rx="16"/>
    <text x="36" y="42" font-family="sans-serif" font-size="22" font-weight="700" fill="#FFFFFF">INCOME TAX DEPARTMENT · SYNTHETIC SAMPLE</text>
    <text x="36" y="66" font-family="sans-serif" font-size="13" fill="#BFDBFE">PERMANENT ACCOUNT NUMBER CARD (FICTIONAL TEST ARTIFACT)</text>

    <text x="44" y="138" font-family="sans-serif" font-size="12" fill="#475569">Permanent Account Number</text>
    <text x="44" y="176" font-family="monospace" font-size="32" font-weight="700" fill="#0F172A" letter-spacing="4">EGHPI6504L</text>

    <text x="44" y="232" font-family="sans-serif" font-size="12" fill="#475569">Name</text>
    <text x="44" y="262" font-family="sans-serif" font-size="22" font-weight="700" fill="#0F172A">MEERA IYER</text>

    <text x="44" y="314" font-family="sans-serif" font-size="12" fill="#475569">Father's Name</text>
    <text x="44" y="344" font-family="sans-serif" font-size="20" font-weight="600" fill="#0F172A">SUNDARAM IYER</text>

    <text x="44" y="396" font-family="sans-serif" font-size="12" fill="#475569">Date of Birth</text>
    <text x="44" y="426" font-family="monospace" font-size="20" font-weight="700" fill="#0F172A">1994-01-19</text>

    <rect x="610" y="130" width="180" height="210" fill="#DBEAFE" stroke="#60A5FA" rx="8"/>
    <circle cx="700" cy="205" r="38" fill="#93C5FD"/>
    <path d="M 642 315 Q 700 255 758 315" fill="#93C5FD"/>
    <text x="640" y="388" font-family="monospace" font-size="12" fill="#1E40AF">SYNTHETIC KYC</text>
  </svg>`;
}

let seededOnce = false;

export async function ensureDatabaseSeeded() {
  if (seededOnce) return;
  try {
    // 1. Seed customers_mirror
    for (const c of SYNTHETIC_CUSTOMERS) {
      await db.insert(customersMirror).values(c).onConflictDoNothing({ target: customersMirror.customerId });
    }

    // 2. Seed rules_config
    for (const r of DEFAULT_RULES) {
      await db
        .insert(rulesConfig)
        .values({
          ruleId: r.ruleId,
          docType: r.docType,
          name: r.name,
          description: r.description,
          action: r.action,
          enabled: true,
          version: 'rules-1.4.0',
          params: {},
        })
        .onConflictDoNothing({ target: rulesConfig.ruleId });
    }

    // 3. Seed policy_thresholds
    for (const t of DEFAULT_THRESHOLDS) {
      await db
        .insert(policyThresholds)
        .values({
          key: t.key,
          value: t.value,
          description: t.description,
          version: 'policy-1.4.0',
        })
        .onConflictDoNothing({ target: policyThresholds.key });
    }

    // 4. Seed initial sample documents only if documents table is empty
    const [{ value: docCount }] = await db.select({ value: count() }).from(documents);
    if (Number(docCount) === 0) {
      await seedInitialDemoDocuments();
    }
    seededOnce = true;
  } catch (error) {
    console.error('Database seed warning:', error);
  }
}

async function seedInitialDemoDocuments() {
  const now = new Date();
  const makeTrace = (edgeEnd: string, outboxStatus: 'completed' | 'skipped' = 'completed') => [
    { node: 'intake_gate', label: 'Intake & Magic-Byte Gate', status: 'completed', durationMs: 18, summary: 'Magic bytes verified · SHA-256 unique' },
    { node: 'preprocess_vision', label: 'Vision Quality & Deskew Gate', status: 'completed', durationMs: 142, summary: 'Auto-oriented & quality graded' },
    { node: 'classify_document', label: 'Document Classification', status: 'completed', durationMs: 310, summary: 'Classified with calibrated confidence' },
    { node: 'extract_fields_vlm', label: 'Gemini VLM OCR & Table Extraction', status: 'completed', durationMs: 1420, summary: 'Extracted structured fields & bounding boxes' },
    { node: 'normalize_decimal', label: 'Decimal & Pattern Normalisation', status: 'completed', durationMs: 12, summary: 'Decimal(2) monetary precision applied' },
    { node: 'validate_rules', label: 'Rules Engine & Core Master Check', status: 'completed', durationMs: 28, summary: 'Evaluated active rule catalogue against core master' },
    { node: 'route_decision', label: 'Policy & Confidence Router', status: 'completed', durationMs: 9, summary: edgeEnd },
    { node: 'langgraph_ai_draft', label: 'LangGraph AI Correspondence Draft', status: 'completed', durationMs: 680, summary: 'Generated formal banking correspondence draft' },
    { node: 'outbox_publish', label: 'Transactional Outbox → Core Banking', status: outboxStatus, durationMs: outboxStatus === 'completed' ? 96 : 0, summary: outboxStatus === 'completed' ? 'Posted idempotently to Core Banking API' : 'Deferred / Blocked per routing decision' },
  ];

  // --- DOC 1: Clean Cheque (AUTO_APPROVE -> POSTED) ---
  const doc1Id = 'doc_mnb_chq_001';
  const chq1Svg = makeSvgDataUrl(
    renderChequeSvg({
      bankName: 'Harbor Trust Bank',
      branch: 'Salt Lake Sector V, Kolkata',
      ifsc: 'HTBK0214576',
      chequeNo: '507746',
      date: '2026-11-16',
      payee: 'Sneha Banerjee',
      amountWords: 'Eighteen Thousand Four Hundred Eighteen Only',
      amountNumeric: '18,418.00',
      accountNo: '977630621959',
      holderName: 'Sneha Bose',
      signed: true,
    })
  );
  await db.insert(documents).values({
    id: doc1Id,
    batchId: 'batch_20261201_am',
    fileName: 'cheque_002_sneha_bose.png',
    sha256: crypto.createHash('sha256').update(doc1Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_am/${doc1Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 184320,
    imageDataUrl: chq1Svg,
    uploadedBy: 'branch_kolkata_04',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 95),
    status: 'POSTED',
    docType: 'CHEQUE',
    docTypeConfidence: 0.99,
    customerId: 'CUST1013',
    qualityScore: 0.96,
    qualityBand: 'clean',
    correlationId: 'corr-mnb-001',
    workflowTrace: makeTrace('AUTO_APPROVE · STP Eligible', 'completed'),
    aiDraft: {
      draftType: 'CLEARING_CONFIRMATION',
      subject: 'CTS Clearing Confirmation — Cheque #507746 (₹18,418.00)',
      recipient: 'Sneha Bose (CUST1013)',
      body: 'Dear Ms. Sneha Bose,\n\nYour cheque leaf #507746 drawn on account ending 1959 for ₹18,418.00 in favour of Sneha Banerjee dated 16 Nov 2026 has cleared automated Meridian DocFlow verification and has been queued for CTS clearing under Core Banking presentment reference PRES_507746.\n\nAll intra-document checks (amount reconciliation, signature presence, CTS date validity) and customer master verification passed with Straight-Through Processing (STP).',
      actionItems: ['Monitor CTS Batch Settlement T+1', 'Archive encrypted derivative under RBI 8-year retention'],
      complianceNotes: 'Account number masked (XXXXXXXX1959) per NFR-SEC-02 & DPDP Act 2023.',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 2680,
  });

  await db.insert(extractions).values({
    documentId: doc1Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'Harbor Trust Bank IFSC HTBK0214576 Date 16 11 2026 Pay Sneha Banerjee Rupees Eighteen Thousand Four Hundred Eighteen Only ₹ 18,418.00 A/C 977630621959 Sneha Bose',
    fields: {
      bank_name: { key: 'bank_name', label: 'Bank Name', rawValue: 'Harbor Trust Bank', normalizedValue: 'Harbor Trust Bank', confidence: 0.99, bbox: { page: 1, x: 40, y: 55, w: 320, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      ifsc: { key: 'ifsc', label: 'IFSC Code', rawValue: 'HTBK0214576', normalizedValue: 'HTBK0214576', confidence: 0.98, bbox: { page: 1, x: 260, y: 120, w: 180, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      cheque_no: { key: 'cheque_no', label: 'Cheque Number', rawValue: '507746', normalizedValue: '507746', confidence: 0.99, bbox: { page: 1, x: 255, y: 855, w: 120, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      date: { key: 'date', label: 'Cheque Date', rawValue: '16 11 2026', normalizedValue: '2026-11-16', confidence: 0.97, bbox: { page: 1, x: 720, y: 70, w: 235, h: 85 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      payee: { key: 'payee', label: 'Payee', rawValue: 'Sneha Banerjee', normalizedValue: 'Sneha Banerjee', confidence: 0.96, bbox: { page: 1, x: 95, y: 245, w: 360, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_words: { key: 'amount_words', label: 'Amount in Words', rawValue: 'Eighteen Thousand Four Hundred Eighteen Only', normalizedValue: 'Eighteen Thousand Four Hundred Eighteen Only', confidence: 0.95, bbox: { page: 1, x: 120, y: 375, w: 540, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_numeric: { key: 'amount_numeric', label: 'Amount (INR)', rawValue: '18,418.00', normalizedValue: '18418.00', confidence: 0.99, bbox: { page: 1, x: 715, y: 350, w: 240, h: 105 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      account_no: { key: 'account_no', label: 'Account Number', rawValue: '977630621959', normalizedValue: '977630621959', confidence: 0.99, bbox: { page: 1, x: 42, y: 515, w: 355, h: 100 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      account_holder: { key: 'account_holder', label: 'Account Holder', rawValue: 'Sneha Bose', normalizedValue: 'Sneha Bose', confidence: 0.98, bbox: { page: 1, x: 685, y: 575, w: 220, h: 55 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      signature_present: { key: 'signature_present', label: 'Signature Present', rawValue: 'true', normalizedValue: 'true', confidence: 0.97, bbox: { page: 1, x: 680, y: 635, w: 245, h: 115 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
    },
    transactions: [],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc1Id, ruleId: 'CHQ-01', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'AMOUNT_MATCH', message: 'Numerals (₹18418.00) match parsed Indian words (₹18418.00).', evidence: {} },
    { documentId: doc1Id, ruleId: 'CHQ-02', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'DATE_FRESH', message: 'Cheque age (15 days) within 3-month clearing window.', evidence: {} },
    { documentId: doc1Id, ruleId: 'CHQ-04', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'SIGNATURE_PRESENT', message: 'Signature presence confirmed in signatory zone.', evidence: {} },
    { documentId: doc1Id, ruleId: 'CHQ-06', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'CORE_MASTER_VERIFIED', message: 'Verified against core customer CUST1013 (Sneha Bose, 100%).', evidence: {} },
    { documentId: doc1Id, ruleId: 'CHQ-07', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'WITHIN_STP_LIMIT', message: 'Cheque amount within ₹500000.00 STP threshold.', evidence: {} },
  ]);

  await db.insert(decisions).values({
    documentId: doc1Id,
    decision: 'AUTO_APPROVE',
    policyVersion: 'policy-1.4.0',
    reasons: ['ALL_RULES_PASSED_STP_ELIGIBLE'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  const [ob1] = await db
    .insert(outbox)
    .values({
      documentId: doc1Id,
      eventType: 'CHEQUE_PRESENTMENT_APPROVED',
      targetEndpoint: '/core/v1/cheques/presentments',
      payload: {
        document_id: doc1Id,
        customer_id: 'CUST1013',
        account_no: '977630621959',
        ifsc: 'HTBK0214576',
        cheque_no: '507746',
        cheque_date: '2026-11-16',
        payee: 'Sneha Banerjee',
        amount: { value: '18418.00', currency: 'INR' },
      },
      idempotencyKey: `${doc1Id}-v1`,
      status: 'SENT',
      attempts: 1,
      responseBody: { presentment_id: 'PRES_507746', status: 'QUEUED_FOR_CLEARING' },
    })
    .returning();

  if (ob1) {
    await db.insert(bankingCalls).values({
      outboxId: ob1.id,
      idempotencyKey: `${doc1Id}-v1`,
      endpoint: '/core/v1/cheques/presentments',
      requestPayload: ob1.payload,
      responseStatus: 201,
      responseBody: { presentment_id: 'PRES_507746', status: 'QUEUED_FOR_CLEARING' },
      latencyMs: 84,
    });
  }

  // --- DOC 2: Mismatched-Amount Cheque (HUMAN_REVIEW) ---
  const doc2Id = 'doc_mnb_chq_002';
  const chq2Svg = makeSvgDataUrl(
    renderChequeSvg({
      bankName: 'Meridian National Bank',
      branch: 'Bandra Kurla Complex, Mumbai',
      ifsc: 'MNBL0004812',
      chequeNo: '483920',
      date: '2026-11-10',
      payee: 'Sunrise Traders Pvt Ltd',
      amountWords: 'Forty Thousand Seven Hundred Thirty Five Only',
      amountNumeric: '47,035.00',
      accountNo: '101948728483',
      holderName: 'Rajeshwar Kulkarni',
      signed: true,
    })
  );
  await db.insert(documents).values({
    id: doc2Id,
    batchId: 'batch_20261201_am',
    fileName: 'cheque_019_amount_mismatch.png',
    sha256: crypto.createHash('sha256').update(doc2Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_am/${doc2Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 210440,
    imageDataUrl: chq2Svg,
    uploadedBy: 'branch_mumbai_12',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 52),
    status: 'HUMAN_REVIEW',
    docType: 'CHEQUE',
    docTypeConfidence: 0.98,
    customerId: 'CUST1004',
    qualityScore: 0.91,
    qualityBand: 'clean',
    correlationId: 'corr-mnb-002',
    workflowTrace: makeTrace('HUMAN_REVIEW · CHQ-01: AMOUNT_MISMATCH', 'skipped'),
    aiDraft: {
      draftType: 'DISCREPANCY_NOTICE',
      subject: 'Discrepancy Review Required — Cheque #483920 Amount Mismatch',
      recipient: 'Back-Office Cheque Clearing Desk & Rajeshwar Kulkarni (CUST1004)',
      body: 'Attention Reviewing Officer,\n\nCheque #483920 drawn on account ending 8483 (Rajeshwar Kulkarni) for Sunrise Traders Pvt Ltd has been intercepted by Rule CHQ-01 due to an amount discrepancy:\n- Printed Numerals: ₹47,035.00\n- Written Words: Forty Thousand Seven Hundred Thirty Five Only (₹40,735.00)\n- Variance: ₹6,300.00\n\nPer Section 18 of the Negotiable Instruments Act and Meridian clearing policy, please verify the instrument visually and either correct the extracted figure (if OCR digit transposition occurred) or reject with CTS Reason Code 15 (Words and figures differ).',
      actionItems: [
        'Inspect cheque amount box and written words side-by-side',
        'Confirm whether numerals were misread or customer wrote conflicting figures',
        'Approve corrected figure or issue Return Memo (Code 15)',
      ],
      complianceNotes: 'Account number masked (XXXXXXXX8483); human decision audited under FR-HIL-04.',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 2840,
  });

  await db.insert(extractions).values({
    documentId: doc2Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'Meridian National Bank IFSC MNBL0004812 Date 10 11 2026 Pay Sunrise Traders Pvt Ltd Rupees Forty Thousand Seven Hundred Thirty Five Only ₹ 47,035.00 A/C 101948728483 Rajeshwar Kulkarni',
    fields: {
      bank_name: { key: 'bank_name', label: 'Bank Name', rawValue: 'Meridian National Bank', normalizedValue: 'Meridian National Bank', confidence: 0.99, bbox: { page: 1, x: 40, y: 55, w: 340, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      ifsc: { key: 'ifsc', label: 'IFSC Code', rawValue: 'MNBL0004812', normalizedValue: 'MNBL0004812', confidence: 0.98, bbox: { page: 1, x: 260, y: 120, w: 185, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      cheque_no: { key: 'cheque_no', label: 'Cheque Number', rawValue: '483920', normalizedValue: '483920', confidence: 0.99, bbox: { page: 1, x: 255, y: 855, w: 120, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      date: { key: 'date', label: 'Cheque Date', rawValue: '10 11 2026', normalizedValue: '2026-11-10', confidence: 0.96, bbox: { page: 1, x: 720, y: 70, w: 235, h: 85 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      payee: { key: 'payee', label: 'Payee', rawValue: 'Sunrise Traders Pvt Ltd', normalizedValue: 'Sunrise Traders Pvt Ltd', confidence: 0.97, bbox: { page: 1, x: 95, y: 245, w: 380, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_words: { key: 'amount_words', label: 'Amount in Words', rawValue: 'Forty Thousand Seven Hundred Thirty Five Only', normalizedValue: 'Forty Thousand Seven Hundred Thirty Five Only', confidence: 0.95, bbox: { page: 1, x: 120, y: 375, w: 540, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_numeric: { key: 'amount_numeric', label: 'Amount (INR)', rawValue: '47,035.00', normalizedValue: '47035.00', confidence: 0.78, bbox: { page: 1, x: 715, y: 350, w: 240, h: 105 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      account_no: { key: 'account_no', label: 'Account Number', rawValue: '101948728483', normalizedValue: '101948728483', confidence: 0.99, bbox: { page: 1, x: 42, y: 515, w: 355, h: 100 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      account_holder: { key: 'account_holder', label: 'Account Holder', rawValue: 'Rajeshwar Kulkarni', normalizedValue: 'Rajeshwar Kulkarni', confidence: 0.98, bbox: { page: 1, x: 685, y: 575, w: 230, h: 55 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      signature_present: { key: 'signature_present', label: 'Signature Present', rawValue: 'true', normalizedValue: 'true', confidence: 0.96, bbox: { page: 1, x: 680, y: 635, w: 245, h: 115 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
    },
    transactions: [],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc2Id, ruleId: 'CHQ-01', rulesVersion: 'rules-1.4.0', outcome: 'FAIL', action: 'H', reasonCode: 'AMOUNT_MISMATCH', message: 'Mismatch: numerals ₹47035.00 vs words ₹40735.00 (Δ ₹6300.00).', evidence: { amount_numeric: '47035.00', amount_words_parsed: '40735.00', delta: '6300.00' } },
    { documentId: doc2Id, ruleId: 'CHQ-02', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'DATE_FRESH', message: 'Cheque age (21 days) within 3-month clearing window.', evidence: {} },
    { documentId: doc2Id, ruleId: 'CHQ-04', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'SIGNATURE_PRESENT', message: 'Signature presence confirmed.', evidence: {} },
    { documentId: doc2Id, ruleId: 'CHQ-06', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'CORE_MASTER_VERIFIED', message: 'Verified against core customer CUST1004 (Rajeshwar Kulkarni).', evidence: {} },
  ]);

  await db.insert(decisions).values({
    documentId: doc2Id,
    decision: 'HUMAN_REVIEW',
    policyVersion: 'policy-1.4.0',
    reasons: ['CHQ-01: AMOUNT_MISMATCH', 'LOW_CRITICAL_FIELD_CONFIDENCE (78.0% < 85%)'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  await db.insert(reviewTasks).values({
    documentId: doc2Id,
    status: 'OPEN',
    priority: 82,
    amountInr: '47035.00',
    requiredApprovals: 1,
    approvalsCount: 0,
    slaDueAt: new Date(now.getTime() + 1000 * 60 * 140),
  });

  // --- DOC 3: High-Value Cheque ₹6,50,000 (FOUR-EYES HUMAN_REVIEW) ---
  const doc3Id = 'doc_mnb_chq_003';
  const chq3Svg = makeSvgDataUrl(
    renderChequeSvg({
      bankName: 'Meridian National Bank',
      branch: 'MG Road, Kochi',
      ifsc: 'MNBL0002741',
      chequeNo: '912044',
      date: '2026-11-24',
      payee: 'Kochi Maritime Logistics LLP',
      amountWords: 'Six Lakh Fifty Thousand Only',
      amountNumeric: '6,50,000.00',
      accountNo: '504928173645',
      holderName: 'Vikramaditya Nair',
      signed: true,
    })
  );
  await db.insert(documents).values({
    id: doc3Id,
    batchId: 'batch_20261201_pm',
    fileName: 'cheque_031_high_value_four_eyes.png',
    sha256: crypto.createHash('sha256').update(doc3Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_pm/${doc3Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 196880,
    imageDataUrl: chq3Svg,
    uploadedBy: 'branch_kochi_02',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 35),
    status: 'HUMAN_REVIEW',
    docType: 'CHEQUE',
    docTypeConfidence: 0.99,
    customerId: 'CUST1019',
    qualityScore: 0.97,
    qualityBand: 'clean',
    correlationId: 'corr-mnb-003',
    workflowTrace: makeTrace('HUMAN_REVIEW · CHQ-07 Four-Eyes Required (₹6,50,000.00)', 'skipped'),
    aiDraft: {
      draftType: 'RISK_ASSESSMENT_MEMO',
      subject: 'Four-Eyes Authorisation Request — High-Value Cheque #912044 (₹6,50,000.00)',
      recipient: 'Senior Clearing Approver — Meridian National Bank',
      body: 'High-Value Instrument Summary:\n\nCheque #912044 for ₹6,50,000.00 (Six Lakh Fifty Thousand Only) drawn by Vikramaditya Nair (CUST1019, Account ending 3645) payable to Kochi Maritime Logistics LLP passed all structural, date, amount, signature, and customer-master validations.\n\nBecause the instrument value meets or exceeds the ₹5,00,000.00 Straight-Through Processing ceiling (Rule CHQ-07 / FR-HIL-03), two independent officer approvals (Four-Eyes Control) are required prior to Core Banking clearing release.',
      actionItems: ['Complete First Officer verification', 'Obtain Second Approver Four-Eyes sign-off', 'Verify Positive Pay confirmation if registered'],
      complianceNotes: 'RBI Positive Pay & Four-Eyes dual control enforced for instruments ≥ ₹5,00,000.',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 2510,
  });

  await db.insert(extractions).values({
    documentId: doc3Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'Meridian National Bank IFSC MNBL0002741 Date 24 11 2026 Pay Kochi Maritime Logistics LLP Rupees Six Lakh Fifty Thousand Only ₹ 6,50,000.00 A/C 504928173645 Vikramaditya Nair',
    fields: {
      bank_name: { key: 'bank_name', label: 'Bank Name', rawValue: 'Meridian National Bank', normalizedValue: 'Meridian National Bank', confidence: 0.99, bbox: { page: 1, x: 40, y: 55, w: 340, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      ifsc: { key: 'ifsc', label: 'IFSC Code', rawValue: 'MNBL0002741', normalizedValue: 'MNBL0002741', confidence: 0.99, bbox: { page: 1, x: 260, y: 120, w: 185, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      cheque_no: { key: 'cheque_no', label: 'Cheque Number', rawValue: '912044', normalizedValue: '912044', confidence: 0.99, bbox: { page: 1, x: 255, y: 855, w: 120, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      date: { key: 'date', label: 'Cheque Date', rawValue: '24 11 2026', normalizedValue: '2026-11-24', confidence: 0.98, bbox: { page: 1, x: 720, y: 70, w: 235, h: 85 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      payee: { key: 'payee', label: 'Payee', rawValue: 'Kochi Maritime Logistics LLP', normalizedValue: 'Kochi Maritime Logistics LLP', confidence: 0.97, bbox: { page: 1, x: 95, y: 245, w: 400, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_words: { key: 'amount_words', label: 'Amount in Words', rawValue: 'Six Lakh Fifty Thousand Only', normalizedValue: 'Six Lakh Fifty Thousand Only', confidence: 0.98, bbox: { page: 1, x: 120, y: 375, w: 480, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_numeric: { key: 'amount_numeric', label: 'Amount (INR)', rawValue: '6,50,000.00', normalizedValue: '650000.00', confidence: 0.99, bbox: { page: 1, x: 715, y: 350, w: 240, h: 105 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      account_no: { key: 'account_no', label: 'Account Number', rawValue: '504928173645', normalizedValue: '504928173645', confidence: 0.99, bbox: { page: 1, x: 42, y: 515, w: 355, h: 100 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      account_holder: { key: 'account_holder', label: 'Account Holder', rawValue: 'Vikramaditya Nair', normalizedValue: 'Vikramaditya Nair', confidence: 0.99, bbox: { page: 1, x: 685, y: 575, w: 230, h: 55 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      signature_present: { key: 'signature_present', label: 'Signature Present', rawValue: 'true', normalizedValue: 'true', confidence: 0.98, bbox: { page: 1, x: 680, y: 635, w: 245, h: 115 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
    },
    transactions: [],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc3Id, ruleId: 'CHQ-01', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'AMOUNT_MATCH', message: 'Numerals (₹650000.00) match parsed Indian words (₹650000.00).', evidence: {} },
    { documentId: doc3Id, ruleId: 'CHQ-06', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'CORE_MASTER_VERIFIED', message: 'Verified against core customer CUST1019 (Vikramaditya Nair).', evidence: {} },
    { documentId: doc3Id, ruleId: 'CHQ-07', rulesVersion: 'rules-1.4.0', outcome: 'FAIL', action: 'H', reasonCode: 'HIGH_VALUE_FOUR_EYES_REQUIRED', message: 'Cheque amount ₹650000.00 exceeds STP limit ₹500000.00; mandatory Four-Eyes dual approval required.', evidence: { amountInr: '650000.00', policyLimit: '500000.00' } },
  ]);

  await db.insert(decisions).values({
    documentId: doc3Id,
    decision: 'HUMAN_REVIEW',
    policyVersion: 'policy-1.4.0',
    reasons: ['CHQ-07: HIGH_VALUE_FOUR_EYES_REQUIRED'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  await db.insert(reviewTasks).values({
    documentId: doc3Id,
    status: 'OPEN',
    priority: 95,
    amountInr: '650000.00',
    requiredApprovals: 2,
    approvalsCount: 0,
    slaDueAt: new Date(now.getTime() + 1000 * 60 * 75),
  });

  // --- DOC 4: Bank Statement with Running Balance Break (HUMAN_REVIEW) ---
  const doc4Id = 'doc_mnb_stm_004';
  const stmSvg = makeSvgDataUrl(renderStatementSvg());
  await db.insert(documents).values({
    id: doc4Id,
    batchId: 'batch_20261201_pm',
    fileName: 'statement_ananya_nov2026.png',
    sha256: crypto.createHash('sha256').update(doc4Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_pm/${doc4Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 312900,
    imageDataUrl: stmSvg,
    uploadedBy: 'branch_blr_09',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 28),
    status: 'HUMAN_REVIEW',
    docType: 'BANK_STATEMENT',
    docTypeConfidence: 0.97,
    customerId: 'CUST1007',
    qualityScore: 0.89,
    qualityBand: 'moderate',
    correlationId: 'corr-mnb-004',
    workflowTrace: makeTrace('HUMAN_REVIEW · STM-01: RUNNING_BALANCE_BREAK', 'skipped'),
    aiDraft: {
      draftType: 'DISCREPANCY_NOTICE',
      subject: 'Statement Ledger Anomaly Detected — Account Ending 6501 (Nov 2026)',
      recipient: 'Credit Underwriting & Ananya Deshmukh (CUST1007)',
      body: 'Underwriting Alert,\n\nAutomated Decimal ledger verification flagged an arithmetic discontinuity on the November 2026 statement for Ananya Deshmukh (CUST1007, Account ending 6501):\n- Row 2 (2026-11-11, UPI RENT PAYMENT KORAMANGALA): Previous balance ₹2,10,000.00 minus debit ₹32,000.00 yields ₹1,78,000.00, whereas the printed balance reads ₹1,73,000.00 (₹5,000.00 variance).\n- Summary closing balance also diverges by ₹5,000.00.\n\nPlease request an official digitally signed PDF statement directly from source before proceeding with credit assessment.',
      actionItems: ['Verify Row 2 ledger balance against scanned image', 'Request tamper-evident e-statement if discrepancy persists'],
      complianceNotes: 'Decimal(2) reconciliation applied with ₹0.01 explicit tolerance (FR-VAL-04).',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 3190,
  });

  await db.insert(extractions).values({
    documentId: doc4Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'Meridian National Bank Statement Period 2026-11-01 to 2026-11-30 Ananya Deshmukh Account 309482716501 Opening 125000.00 Closing 168500.00',
    fields: {
      bank_name: { key: 'bank_name', label: 'Bank Name', rawValue: 'Meridian National Bank', normalizedValue: 'Meridian National Bank', confidence: 0.99, bbox: { page: 1, x: 40, y: 20, w: 380, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      account_holder: { key: 'account_holder', label: 'Account Holder', rawValue: 'Ananya Deshmukh', normalizedValue: 'Ananya Deshmukh', confidence: 0.98, bbox: { page: 1, x: 40, y: 155, w: 310, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      account_no: { key: 'account_no', label: 'Account Number', rawValue: '309482716501', normalizedValue: '309482716501', confidence: 0.98, bbox: { page: 1, x: 40, y: 205, w: 300, h: 40 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      period_start: { key: 'period_start', label: 'Period Start', rawValue: '2026-11-01', normalizedValue: '2026-11-01', confidence: 0.96, bbox: { page: 1, x: 310, y: 80, w: 120, h: 35 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      period_end: { key: 'period_end', label: 'Period End', rawValue: '2026-11-30', normalizedValue: '2026-11-30', confidence: 0.96, bbox: { page: 1, x: 455, y: 80, w: 120, h: 35 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      opening_balance: { key: 'opening_balance', label: 'Opening Balance', rawValue: '125,000.00', normalizedValue: '125000.00', confidence: 0.97, bbox: { page: 1, x: 660, y: 168, w: 280, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      closing_balance_printed: { key: 'closing_balance_printed', label: 'Closing Balance', rawValue: '168,500.00', normalizedValue: '168500.00', confidence: 0.96, bbox: { page: 1, x: 660, y: 215, w: 280, h: 45 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
    },
    transactions: [
      { date: '2026-11-04', narration: 'NEFT SALARY CREDIT NOV-2026', debit: '0.00', credit: '85000.00', balance: '210000.00' },
      { date: '2026-11-11', narration: 'UPI RENT PAYMENT KORAMANGALA', debit: '32000.00', credit: '0.00', balance: '173000.00' },
      { date: '2026-11-22', narration: 'IMPS CLOUD INFRASTRUCTURE BILL', debit: '4500.00', credit: '0.00', balance: '168500.00' },
    ],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc4Id, ruleId: 'STM-01', rulesVersion: 'rules-1.4.0', outcome: 'FAIL', action: 'H', reasonCode: 'RUNNING_BALANCE_BREAK', message: '1 row broke running-balance equation (tolerance ₹0.01). Row 2: expected ₹178000.00, printed ₹173000.00.', evidence: { row: 2, expected: '178000.00', found: '173000.00', delta: '5000.00' } },
    { documentId: doc4Id, ruleId: 'STM-02', rulesVersion: 'rules-1.4.0', outcome: 'FAIL', action: 'H', reasonCode: 'SUMMARY_TOTAL_MISMATCH', message: 'Computed closing ₹173500.00 differs from printed closing ₹168500.00 (Δ ₹5000.00).', evidence: {} },
    { documentId: doc4Id, ruleId: 'STM-03', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'HOLDER_MATCH', message: 'Account holder matches core master (100%).', evidence: {} },
  ]);

  await db.insert(decisions).values({
    documentId: doc4Id,
    decision: 'HUMAN_REVIEW',
    policyVersion: 'policy-1.4.0',
    reasons: ['STM-01: RUNNING_BALANCE_BREAK', 'STM-02: SUMMARY_TOTAL_MISMATCH'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  await db.insert(reviewTasks).values({
    documentId: doc4Id,
    status: 'OPEN',
    priority: 74,
    amountInr: '168500.00',
    requiredApprovals: 1,
    approvalsCount: 0,
    slaDueAt: new Date(now.getTime() + 1000 * 60 * 185),
  });

  // --- DOC 5: Stale-Dated Cheque (REJECTED) ---
  const doc5Id = 'doc_mnb_chq_005';
  const chq5Svg = makeSvgDataUrl(
    renderChequeSvg({
      bankName: 'Meridian National Bank',
      branch: 'Connaught Place, New Delhi',
      ifsc: 'MNBL0000514',
      chequeNo: '318902',
      date: '2026-07-12',
      payee: 'Capital Office Supplies',
      amountWords: 'Twenty Two Thousand Five Hundred Only',
      amountNumeric: '22,500.00',
      accountNo: '729184650213',
      holderName: 'Arjun Malhotra',
      signed: true,
    })
  );
  await db.insert(documents).values({
    id: doc5Id,
    batchId: 'batch_20261201_pm',
    fileName: 'cheque_040_stale_dated.png',
    sha256: crypto.createHash('sha256').update(doc5Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_pm/${doc5Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 179100,
    imageDataUrl: chq5Svg,
    uploadedBy: 'branch_del_01',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 18),
    status: 'REJECTED',
    docType: 'CHEQUE',
    docTypeConfidence: 0.99,
    customerId: 'CUST1028',
    qualityScore: 0.95,
    qualityBand: 'clean',
    correlationId: 'corr-mnb-005',
    workflowTrace: makeTrace('REJECT · CHQ-02: STALE_DATED (142 days old)', 'skipped'),
    aiDraft: {
      draftType: 'REJECTION_MEMO',
      subject: 'Cheque Return Memo — Stale Instrument #318902 (CTS Reason Code 33)',
      recipient: 'Arjun Malhotra (CUST1028)',
      body: 'Dear Mr. Arjun Malhotra,\n\nCheque leaf #318902 dated 12 Jul 2026 for ₹22,500.00 payable to Capital Office Supplies drawn on account ending 0213 cannot be accepted for clearing.\n\nReason for Return: Instrument is Stale-Dated (142 days old as of 01 Dec 2026, exceeding the RBI statutory 3-month validity window under Rule CHQ-02).\n\nPlease issue a fresh cheque leaf or remit via NEFT/IMPS.',
      actionItems: ['Return physical/imaged instrument with CTS Reason Code 33', 'Notify presenting branch automatically'],
      complianceNotes: 'RBI Circular DBOD.AML.BC.No.47/14.01.001/2011-12 (3-month cheque validity).',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 2290,
  });

  await db.insert(extractions).values({
    documentId: doc5Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'Meridian National Bank IFSC MNBL0000514 Date 12 07 2026 Pay Capital Office Supplies Rupees Twenty Two Thousand Five Hundred Only ₹ 22,500.00 A/C 729184650213 Arjun Malhotra',
    fields: {
      bank_name: { key: 'bank_name', label: 'Bank Name', rawValue: 'Meridian National Bank', normalizedValue: 'Meridian National Bank', confidence: 0.99, bbox: { page: 1, x: 40, y: 55, w: 340, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      cheque_no: { key: 'cheque_no', label: 'Cheque Number', rawValue: '318902', normalizedValue: '318902', confidence: 0.99, bbox: { page: 1, x: 255, y: 855, w: 120, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      date: { key: 'date', label: 'Cheque Date', rawValue: '12 07 2026', normalizedValue: '2026-07-12', confidence: 0.98, bbox: { page: 1, x: 720, y: 70, w: 235, h: 85 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      payee: { key: 'payee', label: 'Payee', rawValue: 'Capital Office Supplies', normalizedValue: 'Capital Office Supplies', confidence: 0.97, bbox: { page: 1, x: 95, y: 245, w: 360, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_numeric: { key: 'amount_numeric', label: 'Amount (INR)', rawValue: '22,500.00', normalizedValue: '22500.00', confidence: 0.99, bbox: { page: 1, x: 715, y: 350, w: 240, h: 105 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      amount_words: { key: 'amount_words', label: 'Amount in Words', rawValue: 'Twenty Two Thousand Five Hundred Only', normalizedValue: 'Twenty Two Thousand Five Hundred Only', confidence: 0.96, bbox: { page: 1, x: 120, y: 375, w: 500, h: 65 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      account_no: { key: 'account_no', label: 'Account Number', rawValue: '729184650213', normalizedValue: '729184650213', confidence: 0.99, bbox: { page: 1, x: 42, y: 515, w: 355, h: 100 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      account_holder: { key: 'account_holder', label: 'Account Holder', rawValue: 'Arjun Malhotra', normalizedValue: 'Arjun Malhotra', confidence: 0.98, bbox: { page: 1, x: 685, y: 575, w: 220, h: 55 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      signature_present: { key: 'signature_present', label: 'Signature Present', rawValue: 'true', normalizedValue: 'true', confidence: 0.98, bbox: { page: 1, x: 680, y: 635, w: 245, h: 115 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
    },
    transactions: [],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc5Id, ruleId: 'CHQ-01', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'AMOUNT_MATCH', message: 'Numerals match words (₹22500.00).', evidence: {} },
    { documentId: doc5Id, ruleId: 'CHQ-02', rulesVersion: 'rules-1.4.0', outcome: 'FAIL', action: 'R', reasonCode: 'STALE_DATED', message: 'Cheque dated 2026-07-12 is 142 days old (> 90 days as of 2026-12-01).', evidence: { ageDays: 142, maxDays: 90 } },
    { documentId: doc5Id, ruleId: 'CHQ-04', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'SIGNATURE_PRESENT', message: 'Signature present.', evidence: {} },
  ]);

  await db.insert(decisions).values({
    documentId: doc5Id,
    decision: 'REJECT',
    policyVersion: 'policy-1.4.0',
    reasons: ['CHQ-02: STALE_DATED'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  // --- DOC 6: PAN Card KYC (AUTO_APPROVE -> POSTED) ---
  const doc6Id = 'doc_mnb_kyc_006';
  const panSvg = makeSvgDataUrl(renderPanSvg());
  await db.insert(documents).values({
    id: doc6Id,
    batchId: 'batch_20261201_pm',
    fileName: 'kyc_pan_meera_iyer.png',
    sha256: crypto.createHash('sha256').update(doc6Id).digest('hex'),
    storageUri: `s3://mnb-fin-docs-encrypted/batch_20261201_pm/${doc6Id}`,
    mime: 'image/svg+xml',
    pages: 1,
    fileSizeBytes: 142600,
    imageDataUrl: panSvg,
    uploadedBy: 'digital_kyc_app',
    uploadedByEmail: 'branch.ops@meridianbank.in',
    uploadedAt: new Date(now.getTime() - 1000 * 60 * 12),
    status: 'POSTED',
    docType: 'KYC_PAN_CARD',
    docTypeConfidence: 0.99,
    customerId: 'CUST1022',
    qualityScore: 0.98,
    qualityBand: 'clean',
    correlationId: 'corr-mnb-006',
    workflowTrace: makeTrace('AUTO_APPROVE · KYC PAN Verified', 'completed'),
    aiDraft: {
      draftType: 'KYC_VERIFICATION_LETTER',
      subject: 'KYC Identity Verification Completed — Customer CUST1022',
      recipient: 'Meera Iyer (CUST1022)',
      body: 'Dear Ms. Meera Iyer,\n\nYour PAN identity document (EGXXXX504L) has been verified automatically against Meridian National Bank customer records (Name 100% match, DOB 1994-01-19 verified, valid individual PAN structure).\n\nYour KYC profile has been updated in Core Banking under reference KYCV_6504L with zero manual delay.',
      actionItems: ['Proceed to account activation / CKYC registry sync'],
      complianceNotes: 'PAN masked per NFR-SEC-02; stored encrypted under RBI KYC Master Direction.',
      generatedAt: now.toISOString(),
      modelVersion: 'gemini-4-hydrogen-v2026.12',
    },
    processingMs: 2140,
  });

  await db.insert(extractions).values({
    documentId: doc6Id,
    engine: 'gemini-4-hydrogen-vlm',
    engineVersion: 'gemini-4-hydrogen-v2026.12',
    rawText: 'INCOME TAX DEPARTMENT SYNTHETIC SAMPLE PAN EGHPI6504L MEERA IYER SUNDARAM IYER 1994-01-19',
    fields: {
      pan: { key: 'pan', label: 'PAN Number', rawValue: 'EGHPI6504L', normalizedValue: 'EGHPI6504L', confidence: 0.99, bbox: { page: 1, x: 45, y: 270, w: 340, h: 90 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
      name: { key: 'name', label: 'Full Name', rawValue: 'MEERA IYER', normalizedValue: 'MEERA IYER', confidence: 0.99, bbox: { page: 1, x: 45, y: 455, w: 280, h: 75 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true },
      father_name: { key: 'father_name', label: "Father's Name", rawValue: 'SUNDARAM IYER', normalizedValue: 'SUNDARAM IYER', confidence: 0.98, bbox: { page: 1, x: 45, y: 615, w: 310, h: 75 }, sourceEngine: 'gemini-4-hydrogen-vlm' },
      dob: { key: 'dob', label: 'Date of Birth', rawValue: '1994-01-19', normalizedValue: '1994-01-19', confidence: 0.99, bbox: { page: 1, x: 45, y: 785, w: 230, h: 75 }, sourceEngine: 'gemini-4-hydrogen-vlm', critical: true, sensitive: true },
    },
    transactions: [],
    tamperingSignals: [],
  });

  await db.insert(ruleResults).values([
    { documentId: doc6Id, ruleId: 'KYC-01', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'VALID_PAN_FORMAT', message: 'Valid individual PAN structure (EGXXXX504L).', evidence: {} },
    { documentId: doc6Id, ruleId: 'KYC-02', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'H', reasonCode: 'KYC_NAME_MATCH', message: 'PAN name matches customer master (100%).', evidence: {} },
    { documentId: doc6Id, ruleId: 'KYC-03', rulesVersion: 'rules-1.4.0', outcome: 'PASS', action: 'R', reasonCode: 'DOB_VERIFIED', message: 'DOB verified (32 yrs, matches core record).', evidence: {} },
  ]);

  await db.insert(decisions).values({
    documentId: doc6Id,
    decision: 'AUTO_APPROVE',
    policyVersion: 'policy-1.4.0',
    reasons: ['ALL_RULES_PASSED_STP_ELIGIBLE'],
    decidedBy: 'system:langgraph-policy-router',
    decidedByRole: 'system',
    version: 1,
  });

  const [ob6] = await db
    .insert(outbox)
    .values({
      documentId: doc6Id,
      eventType: 'KYC_VERIFICATION_APPROVED',
      targetEndpoint: '/core/v1/kyc/verifications',
      payload: {
        document_id: doc6Id,
        customer_id: 'CUST1022',
        doc_type: 'KYC_PAN_CARD',
        name: 'MEERA IYER',
        dob: '1994-01-19',
      },
      idempotencyKey: `${doc6Id}-v1`,
      status: 'SENT',
      attempts: 1,
      responseBody: { verification_id: 'KYCV_6504L', status: 'REGISTERED' },
    })
    .returning();

  if (ob6) {
    await db.insert(bankingCalls).values({
      outboxId: ob6.id,
      idempotencyKey: `${doc6Id}-v1`,
      endpoint: '/core/v1/kyc/verifications',
      requestPayload: ob6.payload,
      responseStatus: 201,
      responseBody: { verification_id: 'KYCV_6504L', status: 'REGISTERED' },
      latencyMs: 62,
    });
  }

  // Initial audit trail entries
  await db.insert(auditLog).values([
    {
      actor: 'system:langgraph-workflow',
      actorRole: 'system',
      action: 'WORKFLOW_AUTO_APPROVE',
      entity: 'document',
      entityId: doc1Id,
      afterState: { docType: 'CHEQUE', status: 'POSTED', presentmentId: 'PRES_507746' },
      correlationId: 'corr-mnb-001',
    },
    {
      actor: 'system:langgraph-workflow',
      actorRole: 'system',
      action: 'WORKFLOW_HUMAN_REVIEW',
      entity: 'document',
      entityId: doc2Id,
      afterState: { docType: 'CHEQUE', reason: 'CHQ-01: AMOUNT_MISMATCH' },
      correlationId: 'corr-mnb-002',
    },
    {
      actor: 'system:langgraph-workflow',
      actorRole: 'system',
      action: 'WORKFLOW_FOUR_EYES_ROUTED',
      entity: 'document',
      entityId: doc3Id,
      afterState: { docType: 'CHEQUE', amountInr: '650000.00', requiredApprovals: 2 },
      correlationId: 'corr-mnb-003',
    },
    {
      actor: 'system:langgraph-workflow',
      actorRole: 'system',
      action: 'WORKFLOW_REJECT',
      entity: 'document',
      entityId: doc5Id,
      afterState: { docType: 'CHEQUE', reason: 'CHQ-02: STALE_DATED' },
      correlationId: 'corr-mnb-005',
    },
  ]);
}
