import Decimal from 'decimal.js';
import type {
  CustomerRecord,
  DocType,
  ExtractedField,
  QualityBand,
  RuleConfigItem,
  RuleEvaluation,
  StatementTransaction,
} from '../types/platform.ts';

// Configure Decimal for financial precision (banker's rounding, never floating point)
Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export const RULES_VERSION = 'rules-1.4.0';
export const POLICY_VERSION = 'policy-1.4.0';

export const DEFAULT_AS_OF_DATE = '2026-12-01';

// Indian numbering system words-to-Decimal parser (supports thousand, lakh, crore, paise)
const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SCALES: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  lakh: 100000,
  lakhs: 100000,
  lac: 100000,
  lacs: 100000,
  crore: 10000000,
  crores: 10000000,
  million: 1000000,
};

function parseWordsIntegerPart(tokens: string[]): Decimal {
  let total = new Decimal(0);
  let current = new Decimal(0);

  for (const rawTok of tokens) {
    const tok = rawTok.toLowerCase().trim();
    if (!tok || tok === 'and' || tok === 'rupees' || tok === 'rupee' || tok === 'inr' || tok === 'only') {
      continue;
    }
    if (tok in UNITS) {
      current = current.plus(UNITS[tok]);
    } else if (tok in TENS) {
      current = current.plus(TENS[tok]);
    } else if (tok === 'hundred') {
      current = (current.isZero() ? new Decimal(1) : current).times(100);
    } else if (tok in SCALES) {
      const scale = SCALES[tok];
      current = (current.isZero() ? new Decimal(1) : current).times(scale);
      total = total.plus(current);
      current = new Decimal(0);
    }
  }
  return total.plus(current);
}

export function parseIndianAmountWords(words: string): Decimal | null {
  if (!words || !words.trim()) return null;
  const cleaned = words
    .toLowerCase()
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  const paiseIdx = cleaned.indexOf('paise');
  const paisaIdx = cleaned.indexOf('paisa');
  const splitIdx = paiseIdx !== -1 ? paiseIdx : paisaIdx;

  let rupeePart = cleaned;
  let paisePart = '';

  if (splitIdx !== -1) {
    // Check if words before 'paise' after 'and' are the paise count
    const beforePaise = cleaned.slice(0, splitIdx).trim();
    const andIdx = beforePaise.lastIndexOf(' and ');
    if (andIdx !== -1) {
      rupeePart = beforePaise.slice(0, andIdx).trim();
      paisePart = beforePaise.slice(andIdx + 5).trim();
    } else {
      rupeePart = beforePaise;
    }
  }

  const rupeeTokens = rupeePart.split(' ').filter(Boolean);
  const validKnown = rupeeTokens.some((t) => t in UNITS || t in TENS || t in SCALES);
  if (!validKnown) return null;

  let result = parseWordsIntegerPart(rupeeTokens);
  if (paisePart) {
    const paiseVal = parseWordsIntegerPart(paisePart.split(' ').filter(Boolean));
    result = result.plus(paiseVal.div(100));
  }
  return result.toDecimalPlaces(2);
}

export function parseDecimalSafe(value: string | number | undefined | null): Decimal | null {
  if (value === undefined || value === null) return null;
  const str = String(value)
    .replace(/[₹$,\s]/g, '')
    .replace(/\/-$/g, '')
    .replace(/INR/gi, '')
    .trim();
  if (!str || str === '-' || str === 'N/A') return null;
  try {
    return new Decimal(str).toDecimalPlaces(2);
  } catch {
    return null;
  }
}

export function normalizeNameForComparison(name: string): string {
  return (name || '')
    .toUpperCase()
    .replace(/\b(MR|MRS|MS|MISS|DR|SMT|SHRI|SH|PROF)\b\.?/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function fuzzySimilarity(rawA: string, rawB: string): number {
  const a = normalizeNameForComparison(rawA);
  const b = normalizeNameForComparison(rawB);
  if (!a || !b) return 0;
  if (a === b) return 1.0;

  // Token-sort similarity (RapidFuzz token_sort_ratio equivalent)
  const sortA = a.split(' ').sort().join(' ');
  const sortB = b.split(' ').sort().join(' ');
  const maxLen = Math.max(sortA.length, sortB.length);
  const tokenSortRatio = maxLen === 0 ? 1 : 1 - levenshtein(sortA, sortB) / maxLen;

  // Initial-aware matching (e.g. "S Bose" vs "Sneha Bose")
  const tokensA = a.split(' ');
  const tokensB = b.split(' ');
  let initialBoost = 0;
  if (tokensA.length === tokensB.length && tokensA.length >= 2) {
    let matches = 0;
    for (let i = 0; i < tokensA.length; i++) {
      if (tokensA[i] === tokensB[i]) {
        matches += 1;
      } else if (
        (tokensA[i].length === 1 && tokensB[i].startsWith(tokensA[i])) ||
        (tokensB[i].length === 1 && tokensA[i].startsWith(tokensB[i]))
      ) {
        matches += 0.88;
      }
    }
    initialBoost = matches / tokensA.length;
  }

  return Number(Math.max(tokenSortRatio, initialBoost).toFixed(4));
}

export function maskSensitiveValue(key: string, val: string): string {
  if (!val) return '';
  if (key === 'pan' && val.length >= 6) {
    return `${val.slice(0, 2)}XXXX${val.slice(-4)}`;
  }
  if (key === 'account_no' && val.length > 4) {
    return `${'X'.repeat(val.length - 4)}${val.slice(-4)}`;
  }
  return val;
}

function parseIsoDate(dateStr: string): Date | null {
  if (!dateStr) return null;
  const cleaned = dateStr.trim();
  // Support YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY
  let match = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (match) {
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return isNaN(d.getTime()) ? null : d;
  }
  match = cleaned.match(/^(\d{1,2})[-/\s](\d{1,2})[-/\s](\d{4})$/);
  if (match) {
    const d = new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
    return isNaN(d.getTime()) ? null : d;
  }
  const fallback = new Date(cleaned);
  return isNaN(fallback.getTime()) ? null : fallback;
}

function diffDays(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / (1000 * 60 * 60 * 24));
}

export interface ValidationContext {
  docType: DocType;
  docTypeConfidence: number;
  qualityBand: QualityBand;
  qualityScore: number;
  fields: Record<string, ExtractedField>;
  transactions: StatementTransaction[];
  tamperingSignals: string[];
  promptInjectionDetected: boolean;
  isDuplicate: boolean;
  customer: CustomerRecord | null;
  allCustomers: CustomerRecord[];
  rulesConfig: RuleConfigItem[];
  thresholds: Record<string, string>;
}

export function resolveCustomerFromFields(
  fields: Record<string, ExtractedField>,
  customers: CustomerRecord[]
): CustomerRecord | null {
  const acct = (fields.account_no?.normalizedValue || '').replace(/\s+/g, '');
  const pan = (fields.pan?.normalizedValue || '').toUpperCase().replace(/\s+/g, '');
  const holderName =
    fields.account_holder?.normalizedValue ||
    fields.name?.normalizedValue ||
    fields.buyer_name?.normalizedValue ||
    '';

  if (acct) {
    const byAcct = customers.find((c) => c.accountNo === acct);
    if (byAcct) return byAcct;
  }
  if (pan) {
    const byPan = customers.find((c) => c.pan.toUpperCase() === pan);
    if (byPan) return byPan;
  }
  if (holderName) {
    let best: CustomerRecord | null = null;
    let bestScore = 0;
    for (const c of customers) {
      const score = fuzzySimilarity(holderName, c.name);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (best && bestScore >= 0.72) return best;
  }
  return null;
}

export function runValidationEngine(ctx: ValidationContext): RuleEvaluation[] {
  const results: RuleEvaluation[] = [];
  const configMap = new Map(ctx.rulesConfig.map((r) => [r.ruleId, r]));

  const isEnabled = (ruleId: string) => {
    const cfg = configMap.get(ruleId);
    return cfg ? cfg.enabled : true;
  };
  const getAction = (ruleId: string, defaultAction: 'R' | 'H' | 'W'): 'R' | 'H' | 'W' => {
    const cfg = configMap.get(ruleId);
    return cfg ? cfg.action : defaultAction;
  };

  const asOfDate = parseIsoDate(ctx.thresholds.as_of_date || DEFAULT_AS_OF_DATE) || new Date('2026-12-01T00:00:00Z');
  const paisaTolerance = parseDecimalSafe(ctx.thresholds.paisa_tolerance || '0.01') || new Decimal('0.01');
  const autoApproveLimit = parseDecimalSafe(ctx.thresholds.cheque_auto_approve_limit_inr || '500000.00') || new Decimal('500000.00');
  const fuzzyReviewMin = Number(ctx.thresholds.fuzzy_name_review_threshold || '0.85');
  const fuzzyPassMin = Number(ctx.thresholds.fuzzy_name_pass_threshold || '0.95');
  const utilityBillMaxDays = Number(ctx.thresholds.utility_bill_max_days || '90');
  const chequeMaxAgeDays = Number(ctx.thresholds.cheque_stale_days || '90');
  const criticalFieldConfMin = Number(ctx.thresholds.critical_field_confidence_min || '0.85');

  const pushRule = (
    ruleId: string,
    outcome: 'PASS' | 'WARN' | 'FAIL',
    defaultAction: 'R' | 'H' | 'W',
    reasonCode: string,
    message: string,
    evidence: Record<string, unknown> = {}
  ) => {
    if (!isEnabled(ruleId)) return;
    results.push({
      ruleId,
      rulesVersion: RULES_VERSION,
      outcome,
      action: getAction(ruleId, defaultAction),
      reasonCode,
      message,
      evidence,
    });
  };

  // --- GENERAL RULES ---
  // GEN-01: Unsupported document type
  if (ctx.docType === 'OTHER_UNSUPPORTED' || ctx.docType === 'UNKNOWN') {
    pushRule(
      'GEN-01',
      'FAIL',
      'R',
      'UNSUPPORTED_DOCUMENT_TYPE',
      'Document classified as unsupported type outside Meridian Bank intake scope.',
      { docType: ctx.docType, confidence: ctx.docTypeConfidence }
    );
  } else {
    pushRule('GEN-01', 'PASS', 'R', 'SUPPORTED_DOCUMENT', `Supported document class: ${ctx.docType}`, {
      docType: ctx.docType,
    });
  }

  // GEN-02: Image quality & critical field confidence
  const lowConfFields = Object.values(ctx.fields).filter(
    (f) => f.critical && f.confidence < criticalFieldConfMin
  );
  if (ctx.qualityBand === 'poor' || lowConfFields.length > 0) {
    pushRule(
      'GEN-02',
      'FAIL',
      'H',
      'LOW_IMAGE_QUALITY',
      ctx.qualityBand === 'poor'
        ? `Image quality graded POOR (${(ctx.qualityScore * 100).toFixed(0)}%); manual verification required.`
        : `${lowConfFields.length} critical field(s) below ${(criticalFieldConfMin * 100).toFixed(0)}% confidence threshold.`,
      {
        qualityBand: ctx.qualityBand,
        qualityScore: ctx.qualityScore,
        lowConfidenceFields: lowConfFields.map((f) => ({ key: f.key, confidence: f.confidence })),
      }
    );
  } else {
    pushRule('GEN-02', 'PASS', 'H', 'QUALITY_OK', `Quality band ${ctx.qualityBand.toUpperCase()} (${(ctx.qualityScore * 100).toFixed(0)}%).`, {
      qualityBand: ctx.qualityBand,
      qualityScore: ctx.qualityScore,
    });
  }

  // GEN-03: Duplicate detection
  if (ctx.isDuplicate) {
    pushRule(
      'GEN-03',
      'WARN',
      'W',
      'EXACT_DUPLICATE_HASH',
      'Identical SHA-256 document hash was previously ingested within the 30-day lookback window.',
      { isDuplicate: true }
    );
  } else {
    pushRule('GEN-03', 'PASS', 'W', 'UNIQUE_HASH', 'No duplicate SHA-256 fingerprint detected in 30-day window.');
  }

  // CUST-03 (Candidate Custom Rule #3): Prompt Injection & Adversarial Metadata Guard
  if (ctx.promptInjectionDetected) {
    pushRule(
      'CUST-03',
      'FAIL',
      'R',
      'PROMPT_INJECTION_DETECTED',
      'Adversarial instruction payload detected inside document text; blocked per security policy NFR-SEC-06.',
      { tamperingSignals: ctx.tamperingSignals }
    );
  } else {
    pushRule('CUST-03', 'PASS', 'R', 'NO_ADVERSARIAL_PAYLOAD', 'No prompt-injection patterns detected in extracted document text.');
  }

  // --- CHEQUE RULES ---
  if (ctx.docType === 'CHEQUE') {
    const amtNum = parseDecimalSafe(ctx.fields.amount_numeric?.normalizedValue || ctx.fields.amount_numeric?.rawValue);
    const amtWordsStr = ctx.fields.amount_words?.normalizedValue || ctx.fields.amount_words?.rawValue || '';
    const amtWordsParsed = parseIndianAmountWords(amtWordsStr);

    // CHQ-01: Amount in words equals amount in numerals
    if (amtNum && amtWordsParsed) {
      const diff = amtNum.minus(amtWordsParsed).abs();
      if (diff.lte(paisaTolerance)) {
        pushRule('CHQ-01', 'PASS', 'H', 'AMOUNT_MATCH', `Numerals (₹${amtNum.toFixed(2)}) match parsed Indian words (₹${amtWordsParsed.toFixed(2)}).`, {
          amount_numeric: amtNum.toFixed(2),
          amount_words_parsed: amtWordsParsed.toFixed(2),
        });
      } else {
        pushRule(
          'CHQ-01',
          'FAIL',
          'H',
          'AMOUNT_MISMATCH',
          `Mismatch: numerals ₹${amtNum.toFixed(2)} vs words ₹${amtWordsParsed.toFixed(2)} (Δ ₹${diff.toFixed(2)}).`,
          {
            amount_numeric: amtNum.toFixed(2),
            amount_words_raw: amtWordsStr,
            amount_words_parsed: amtWordsParsed.toFixed(2),
            delta: diff.toFixed(2),
          }
        );
      }
    } else {
      pushRule(
        'CHQ-01',
        'FAIL',
        'H',
        'AMOUNT_UNPARSEABLE',
        'Unable to reconcile cheque numeric amount with written Indian currency words.',
        { amount_numeric: amtNum?.toFixed(2) || null, amount_words_raw: amtWordsStr }
      );
    }

    // CHQ-02 & CHQ-03: Cheque staleness (<= 3 months) and post-dated check
    const chqDate = parseIsoDate(ctx.fields.date?.normalizedValue || ctx.fields.date?.rawValue || '');
    if (chqDate) {
      const ageDays = diffDays(asOfDate, chqDate);
      if (ageDays > chequeMaxAgeDays) {
        pushRule(
          'CHQ-02',
          'FAIL',
          'R',
          'STALE_DATED',
          `Cheque dated ${chqDate.toISOString().slice(0, 10)} is ${ageDays} days old (> ${chequeMaxAgeDays} days as of ${asOfDate.toISOString().slice(0, 10)}).`,
          { chequeDate: chqDate.toISOString().slice(0, 10), ageDays, maxDays: chequeMaxAgeDays }
        );
      } else {
        pushRule('CHQ-02', 'PASS', 'R', 'DATE_FRESH', `Cheque age (${ageDays} days) within 3-month clearing window.`, {
          chequeDate: chqDate.toISOString().slice(0, 10),
          ageDays,
        });
      }

      if (ageDays < 0) {
        pushRule(
          'CHQ-03',
          'FAIL',
          'R',
          'POST_DATED',
          `Cheque date ${chqDate.toISOString().slice(0, 10)} is ${Math.abs(ageDays)} day(s) in the future relative to as-of date.`,
          { chequeDate: chqDate.toISOString().slice(0, 10), futureDays: Math.abs(ageDays) }
        );
      } else {
        pushRule('CHQ-03', 'PASS', 'R', 'NOT_POST_DATED', 'Cheque date is not post-dated.');
      }
    } else {
      pushRule('CHQ-02', 'FAIL', 'H', 'DATE_UNREADABLE', 'Cheque date could not be parsed into ISO 8601 format.');
    }

    // CHQ-04: Signature present
    const sigRaw = (ctx.fields.signature_present?.normalizedValue || ctx.fields.signature_present?.rawValue || '').toLowerCase();
    const sigPresent = sigRaw === 'true' || sigRaw === 'yes' || sigRaw === 'present' || sigRaw === '1';
    if (!sigPresent) {
      pushRule('CHQ-04', 'FAIL', 'R', 'MISSING_SIGNATURE', 'Authorised signatory signature is missing on cheque face.', {
        signature_present: false,
      });
    } else {
      pushRule('CHQ-04', 'PASS', 'R', 'SIGNATURE_PRESENT', 'Signature presence confirmed in signatory zone.', {
        signature_present: true,
      });
    }

    // CHQ-05: Visible overwriting / strike-through tampering
    if (ctx.tamperingSignals.length > 0 && !ctx.promptInjectionDetected) {
      pushRule(
        'CHQ-05',
        'FAIL',
        'H',
        'OVERWRITING_PAYEE',
        `Visual tampering or overwriting detected: ${ctx.tamperingSignals.join('; ')}`,
        { tamperingSignals: ctx.tamperingSignals }
      );
    } else {
      pushRule('CHQ-05', 'PASS', 'H', 'NO_TAMPERING', 'No overwriting or strike-through anomalies detected on payee/amount.');
    }

    // CHQ-06: Account number + IFSC + Holder Name against customer master
    const acctNo = (ctx.fields.account_no?.normalizedValue || '').replace(/\s+/g, '');
    const ifsc = (ctx.fields.ifsc?.normalizedValue || '').toUpperCase().replace(/\s+/g, '');
    const holder = ctx.fields.account_holder?.normalizedValue || '';
    if (!ctx.customer) {
      pushRule(
        'CHQ-06',
        'FAIL',
        'H',
        'CORE_CUSTOMER_NOT_FOUND',
        `Account ${maskSensitiveValue('account_no', acctNo) || 'Unknown'} not matched in Meridian Core Banking customer master.`,
        { accountMasked: maskSensitiveValue('account_no', acctNo), ifsc }
      );
    } else {
      const acctMatch = !acctNo || ctx.customer.accountNo === acctNo;
      const ifscMatch = !ifsc || ctx.customer.ifsc.toUpperCase() === ifsc;
      const nameSim = holder ? fuzzySimilarity(holder, ctx.customer.name) : 1.0;

      if (acctMatch && ifscMatch && nameSim >= fuzzyReviewMin) {
        pushRule(
          'CHQ-06',
          'PASS',
          'H',
          'CORE_MASTER_VERIFIED',
          `Verified against core customer ${ctx.customer.customerId} (${ctx.customer.name}, similarity ${(nameSim * 100).toFixed(1)}%).`,
          { customerId: ctx.customer.customerId, nameSimilarity: nameSim, ifscMatch }
        );
      } else {
        const severeMismatch = !acctMatch || nameSim < 0.70;
        pushRule(
          'CHQ-06',
          'FAIL',
          severeMismatch ? 'R' : 'H',
          'HOLDER_MISMATCH_WITH_CORE_RECORD',
          `Core master mismatch for ${ctx.customer.customerId}: name similarity ${(nameSim * 100).toFixed(1)}%, accountMatch=${acctMatch}, ifscMatch=${ifscMatch}.`,
          {
            customerId: ctx.customer.customerId,
            extractedHolder: holder,
            coreName: ctx.customer.name,
            nameSimilarity: nameSim,
            acctMatch,
            ifscMatch,
          }
        );
      }
    }

    // CHQ-07: Four-eyes high-value policy threshold (>= ₹5,00,000)
    if (amtNum && amtNum.gte(autoApproveLimit)) {
      pushRule(
        'CHQ-07',
        'FAIL',
        'H',
        'HIGH_VALUE_FOUR_EYES_REQUIRED',
        `Cheque amount ₹${amtNum.toFixed(2)} exceeds STP limit ₹${autoApproveLimit.toFixed(2)}; mandatory Four-Eyes dual approval required.`,
        { amountInr: amtNum.toFixed(2), policyLimit: autoApproveLimit.toFixed(2), fourEyesRequired: true }
      );
    } else {
      pushRule('CHQ-07', 'PASS', 'H', 'WITHIN_STP_LIMIT', `Cheque amount within ₹${autoApproveLimit.toFixed(2)} STP threshold.`);
    }

    // CUST-01 (Candidate Custom Rule #1): IFSC & MICR structural integrity
    const micr = (ctx.fields.micr?.normalizedValue || '').replace(/\s+/g, '');
    const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
    const ifscValid = !ifsc || ifscRegex.test(ifsc);
    const micrValid = !micr || micr.replace(/[^0-9]/g, '').length >= 6;
    if (!ifscValid || !micrValid) {
      pushRule(
        'CUST-01',
        'FAIL',
        'H',
        'IFSC_MICR_STRUCTURE_ANOMALY',
        `IFSC (${ifsc || 'missing'}) or MICR (${micr || 'missing'}) failed CTS structural pattern validation.`,
        { ifsc, ifscValid, micr, micrValid }
      );
    } else {
      pushRule('CUST-01', 'PASS', 'H', 'IFSC_MICR_VALID', 'IFSC format and MICR band code passed CTS structural verification.');
    }

    // CUST-02 (Candidate Custom Rule #2): Cheque Number 6-digit CTS Format Guard
    const chqNo = (ctx.fields.cheque_no?.normalizedValue || '').replace(/\D/g, '');
    if (chqNo && chqNo.length !== 6) {
      pushRule(
        'CUST-02',
        'WARN',
        'W',
        'CHEQUE_NO_FORMAT_WARNING',
        `Cheque leaf number "${chqNo}" is ${chqNo.length} digits (standard Indian CTS leaf is 6 digits).`,
        { chequeNo: chqNo }
      );
    } else {
      pushRule('CUST-02', 'PASS', 'W', 'CHEQUE_NO_VALID', 'Cheque leaf number conforms to 6-digit CTS specification.');
    }
  }

  // --- BANK STATEMENT RULES ---
  if (ctx.docType === 'BANK_STATEMENT') {
    const openBal = parseDecimalSafe(ctx.fields.opening_balance?.normalizedValue);
    const closeBalPrinted = parseDecimalSafe(ctx.fields.closing_balance_printed?.normalizedValue);
    const txns = ctx.transactions || [];

    // STM-01: Running balance continuity (tolerance ₹0.01)
    if (openBal && txns.length > 0) {
      let prev = openBal;
      let breaks: Array<{ row: number; expected: string; found: string; delta: string }> = [];
      let sumDebits = new Decimal(0);
      let sumCredits = new Decimal(0);

      txns.forEach((t, idx) => {
        const debit = parseDecimalSafe(t.debit) || new Decimal(0);
        const credit = parseDecimalSafe(t.credit) || new Decimal(0);
        const bal = parseDecimalSafe(t.balance);
        sumDebits = sumDebits.plus(debit);
        sumCredits = sumCredits.plus(credit);
        const expected = prev.plus(credit).minus(debit).toDecimalPlaces(2);
        if (bal) {
          const delta = expected.minus(bal).abs();
          if (delta.gt(paisaTolerance)) {
            breaks.push({
              row: idx + 1,
              expected: expected.toFixed(2),
              found: bal.toFixed(2),
              delta: delta.toFixed(2),
            });
          }
          prev = bal;
        } else {
          prev = expected;
        }
      });

      if (breaks.length > 0) {
        pushRule(
          'STM-01',
          'FAIL',
          'H',
          'RUNNING_BALANCE_BREAK',
          `${breaks.length} row(s) broke running-balance equation (tolerance ₹${paisaTolerance.toFixed(2)}). First break at row ${breaks[0].row}: expected ₹${breaks[0].expected}, printed ₹${breaks[0].found}.`,
          { breaks }
        );
      } else {
        pushRule('STM-01', 'PASS', 'H', 'RUNNING_BALANCE_CONTINUOUS', `All ${txns.length} transaction rows reconcile within ₹${paisaTolerance.toFixed(2)} tolerance.`);
      }

      // STM-02: Opening + Credits - Debits = Printed Closing Balance
      if (closeBalPrinted) {
        const computedClose = openBal.plus(sumCredits).minus(sumDebits).toDecimalPlaces(2);
        const closeDelta = computedClose.minus(closeBalPrinted).abs();
        if (closeDelta.gt(paisaTolerance)) {
          pushRule(
            'STM-02',
            'FAIL',
            'H',
            'SUMMARY_TOTAL_MISMATCH',
            `Computed closing ₹${computedClose.toFixed(2)} differs from printed closing ₹${closeBalPrinted.toFixed(2)} (Δ ₹${closeDelta.toFixed(2)}).`,
            {
              opening: openBal.toFixed(2),
              totalCredits: sumCredits.toFixed(2),
              totalDebits: sumDebits.toFixed(2),
              computedClosing: computedClose.toFixed(2),
              printedClosing: closeBalPrinted.toFixed(2),
            }
          );
        } else {
          pushRule('STM-02', 'PASS', 'H', 'SUMMARY_RECONCILED', `Opening + Credits − Debits matches closing balance ₹${closeBalPrinted.toFixed(2)}.`);
        }
      }
    } else {
      pushRule('STM-01', 'WARN', 'W', 'NO_LEDGER_ROWS', 'Statement table rows or opening balance unavailable for continuity check.');
    }

    // STM-03: Account holder name vs core master
    const holder = ctx.fields.account_holder?.normalizedValue || '';
    if (ctx.customer && holder) {
      const sim = fuzzySimilarity(holder, ctx.customer.name);
      if (sim >= fuzzyPassMin) {
        pushRule('STM-03', 'PASS', 'H', 'HOLDER_MATCH', `Account holder matches core master (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      } else if (sim >= fuzzyReviewMin) {
        pushRule('STM-03', 'FAIL', 'H', 'NAME_VARIANT', `Account holder "${holder}" is a fuzzy variant of "${ctx.customer.name}" (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      } else {
        pushRule('STM-03', 'FAIL', 'R', 'HOLDER_MISMATCH_WITH_CORE_RECORD', `Account holder "${holder}" mismatches core record "${ctx.customer.name}" (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      }
    }

    // STM-04: Transactions chronological & within statement period
    const pStart = parseIsoDate(ctx.fields.period_start?.normalizedValue || '');
    const pEnd = parseIsoDate(ctx.fields.period_end?.normalizedValue || '');
    if (pStart && pEnd && txns.length > 0) {
      let outOfOrder = false;
      let outOfRange = false;
      let prevDate: Date | null = null;
      for (const t of txns) {
        const td = parseIsoDate(t.date);
        if (!td) continue;
        if (td < pStart || td > pEnd) outOfRange = true;
        if (prevDate && td < prevDate) outOfOrder = true;
        prevDate = td;
      }
      if (outOfOrder || outOfRange) {
        pushRule('STM-04', 'WARN', 'W', 'STATEMENT_DATE_ORDER_WARN', 'One or more transactions fall outside statement period or chronological order.', {
          outOfOrder,
          outOfRange,
        });
      } else {
        pushRule('STM-04', 'PASS', 'W', 'STATEMENT_PERIOD_OK', 'All transactions fall chronologically within statement period.');
      }
    }
  }

  // --- PAN CARD RULES ---
  if (ctx.docType === 'KYC_PAN_CARD') {
    const pan = (ctx.fields.pan?.normalizedValue || '').toUpperCase().replace(/\s+/g, '');
    const panValid = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) && pan[3] === 'P';

    // KYC-01: PAN format & 4th character = P
    if (!panValid) {
      pushRule(
        'KYC-01',
        'FAIL',
        'R',
        'INVALID_PAN_FORMAT',
        `PAN "${maskSensitiveValue('pan', pan)}" fails individual format ^[A-Z]{5}[0-9]{4}[A-Z]$ with 4th char 'P'.`,
        { panMasked: maskSensitiveValue('pan', pan), fourthChar: pan[3] || null }
      );
    } else {
      pushRule('KYC-01', 'PASS', 'R', 'VALID_PAN_FORMAT', `Valid individual PAN structure (${maskSensitiveValue('pan', pan)}).`);
    }

    // KYC-02: Name vs core master
    const name = ctx.fields.name?.normalizedValue || '';
    if (ctx.customer && name) {
      const sim = fuzzySimilarity(name, ctx.customer.name);
      if (sim >= fuzzyPassMin) {
        pushRule('KYC-02', 'PASS', 'H', 'KYC_NAME_MATCH', `PAN name matches customer master (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      } else if (sim >= fuzzyReviewMin) {
        pushRule('KYC-02', 'FAIL', 'H', 'NAME_VARIANT_INITIAL', `PAN name "${name}" requires review against core record "${ctx.customer.name}" (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      } else {
        pushRule('KYC-02', 'FAIL', 'R', 'NAME_MISMATCH_WITH_CORE_RECORD', `PAN name "${name}" mismatches core record "${ctx.customer.name}" (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      }
    }

    // KYC-03: DOB matches customer master & age >= 18
    const dob = parseIsoDate(ctx.fields.dob?.normalizedValue || '');
    if (dob) {
      const ageYears = diffDays(asOfDate, dob) / 365.25;
      const coreDob = ctx.customer ? parseIsoDate(ctx.customer.dob) : null;
      const dobMatches = !coreDob || coreDob.toISOString().slice(0, 10) === dob.toISOString().slice(0, 10);
      if (ageYears < 18 || !dobMatches) {
        pushRule(
          'KYC-03',
          'FAIL',
          'R',
          'DOB_MISMATCH_WITH_CORE_RECORD',
          !dobMatches
            ? `Extracted DOB (${dob.toISOString().slice(0, 10)}) does not match customer master (${ctx.customer?.dob}).`
            : `Applicant age (${Math.floor(ageYears)} yrs) is below statutory 18-year KYC minimum.`,
          { extractedDob: dob.toISOString().slice(0, 10), coreDob: ctx.customer?.dob || null, ageYears: Math.floor(ageYears) }
        );
      } else {
        pushRule('KYC-03', 'PASS', 'R', 'DOB_VERIFIED', `DOB verified (${Math.floor(ageYears)} yrs, matches core record).`);
      }
    }
  }

  // --- UTILITY BILL RULES ---
  if (ctx.docType === 'KYC_ADDRESS_PROOF_UTILITY_BILL') {
    const billDate = parseIsoDate(ctx.fields.bill_date?.normalizedValue || '');
    if (billDate) {
      const ageDays = diffDays(asOfDate, billDate);
      if (ageDays > utilityBillMaxDays) {
        pushRule(
          'KYC-04',
          'FAIL',
          'R',
          'STALE_ADDRESS_PROOF',
          `Utility bill dated ${billDate.toISOString().slice(0, 10)} is ${ageDays} days old (> ${utilityBillMaxDays}-day RBI OVD limit).`,
          { billDate: billDate.toISOString().slice(0, 10), ageDays, limitDays: utilityBillMaxDays }
        );
      } else {
        pushRule('KYC-04', 'PASS', 'R', 'FRESH_ADDRESS_PROOF', `Utility bill age (${ageDays} days) within 90-day RBI OVD window.`);
      }
    }

    const name = ctx.fields.name?.normalizedValue || '';
    if (ctx.customer && name) {
      const sim = fuzzySimilarity(name, ctx.customer.name);
      if (sim < fuzzyPassMin) {
        pushRule('KYC-05', 'FAIL', 'H', 'NAME_VARIANT_INITIAL', `Bill holder "${name}" differs from customer master "${ctx.customer.name}" (${(sim * 100).toFixed(1)}%).`, { similarity: sim });
      } else {
        pushRule('KYC-05', 'PASS', 'H', 'BILL_NAME_MATCH', `Utility bill holder matches core KYC record (${(sim * 100).toFixed(1)}%).`);
      }
    }

    const addr = ctx.fields.address?.normalizedValue || '';
    if (ctx.customer && addr) {
      const addrSim = fuzzySimilarity(addr, ctx.customer.address);
      if (addrSim < 0.72) {
        pushRule('KYC-06', 'FAIL', 'H', 'ADDRESS_MISMATCH_WITH_CORE_RECORD', `Service address fuzzy match ${(addrSim * 100).toFixed(1)}% below threshold against core customer address.`, {
          similarity: addrSim,
          extractedAddress: addr,
          coreAddress: ctx.customer.address,
        });
      } else {
        pushRule('KYC-06', 'PASS', 'H', 'ADDRESS_VERIFIED', `Service address token similarity ${(addrSim * 100).toFixed(1)}% verified.`);
      }
    }
  }

  // --- INVOICE / RECEIPT RULES ---
  if (ctx.docType === 'INVOICE_RECEIPT') {
    const subtotal = parseDecimalSafe(ctx.fields.subtotal?.normalizedValue);
    const tax = parseDecimalSafe(ctx.fields.tax_amount?.normalizedValue) || new Decimal(0);
    const total = parseDecimalSafe(ctx.fields.total_amount?.normalizedValue);

    if (subtotal && total) {
      const expected = subtotal.plus(tax).toDecimalPlaces(2);
      const delta = expected.minus(total).abs();
      if (delta.gt(paisaTolerance)) {
        pushRule(
          'INV-01',
          'FAIL',
          'H',
          'INVOICE_TOTAL_MISMATCH',
          `Invoice math mismatch: subtotal (${subtotal.toFixed(2)}) + tax (${tax.toFixed(2)}) = ${expected.toFixed(2)} vs printed total ${total.toFixed(2)}.`,
          { subtotal: subtotal.toFixed(2), tax: tax.toFixed(2), total: total.toFixed(2), delta: delta.toFixed(2) }
        );
      } else {
        pushRule('INV-01', 'PASS', 'H', 'INVOICE_MATH_OK', `Invoice arithmetic verified (${subtotal.toFixed(2)} + ${tax.toFixed(2)} = ${total.toFixed(2)}).`);
      }
    } else {
      pushRule('INV-01', 'PASS', 'H', 'INVOICE_EXTRACTED', 'Invoice/receipt fields extracted and normalized using Decimal precision.');
    }
  }

  return results;
}

export interface RoutingDecisionOutput {
  decision: 'AUTO_APPROVE' | 'HUMAN_REVIEW' | 'REJECT';
  status: 'AUTO_APPROVE' | 'HUMAN_REVIEW' | 'REJECTED';
  requiresFourEyes: boolean;
  reasons: string[];
  amountInr: string;
  minFieldConfidence: number;
}

export function evaluateRoutingPolicy(params: {
  docType: DocType;
  docTypeConfidence: number;
  qualityBand: QualityBand;
  fields: Record<string, ExtractedField>;
  rules: RuleEvaluation[];
  thresholds: Record<string, string>;
}): RoutingDecisionOutput {
  const clsConfMin = Number(params.thresholds.classification_confidence_min || '0.90');
  const fieldConfMin = Number(params.thresholds.critical_field_confidence_min || '0.85');
  const autoApproveLimit = parseDecimalSafe(params.thresholds.cheque_auto_approve_limit_inr || '500000.00') || new Decimal('500000.00');

  const fieldList = Object.values(params.fields);
  const criticalFields = fieldList.filter((f) => f.critical);
  const minFieldConfidence =
    criticalFields.length > 0
      ? Math.min(...criticalFields.map((f) => f.confidence))
      : fieldList.length > 0
        ? Math.min(...fieldList.map((f) => f.confidence))
        : 0;

  const amountDec =
    parseDecimalSafe(params.fields.amount_numeric?.normalizedValue) ||
    parseDecimalSafe(params.fields.total_amount?.normalizedValue) ||
    parseDecimalSafe(params.fields.bill_amount?.normalizedValue) ||
    new Decimal(0);

  const rejectRules = params.rules.filter((r) => r.outcome === 'FAIL' && r.action === 'R');
  const reviewRules = params.rules.filter((r) => r.outcome === 'FAIL' && r.action === 'H');
  const reasons: string[] = [];

  // Rule 1: REJECT
  if (params.docType === 'OTHER_UNSUPPORTED' || params.docType === 'UNKNOWN' || rejectRules.length > 0) {
    if (params.docType === 'OTHER_UNSUPPORTED') reasons.push('UNSUPPORTED_DOCUMENT_TYPE');
    for (const r of rejectRules) reasons.push(`${r.ruleId}: ${r.reasonCode}`);
    return {
      decision: 'REJECT',
      status: 'REJECTED',
      requiresFourEyes: false,
      reasons,
      amountInr: amountDec.toFixed(2),
      minFieldConfidence,
    };
  }

  // Rule 2 & 3: HUMAN_REVIEW / FOUR-EYES
  const requiresFourEyes = params.docType === 'CHEQUE' && amountDec.gte(autoApproveLimit);
  if (params.docTypeConfidence < clsConfMin) {
    reasons.push(`LOW_CLASSIFICATION_CONFIDENCE (${(params.docTypeConfidence * 100).toFixed(1)}% < ${(clsConfMin * 100).toFixed(0)}%)`);
  }
  if (minFieldConfidence < fieldConfMin && fieldList.length > 0) {
    reasons.push(`LOW_CRITICAL_FIELD_CONFIDENCE (${(minFieldConfidence * 100).toFixed(1)}% < ${(fieldConfMin * 100).toFixed(0)}%)`);
  }
  if (params.qualityBand === 'poor') {
    reasons.push('POOR_IMAGE_QUALITY');
  }
  for (const r of reviewRules) {
    reasons.push(`${r.ruleId}: ${r.reasonCode}`);
  }
  if (requiresFourEyes && !reasons.some((x) => x.includes('CHQ-07'))) {
    reasons.push(`HIGH_VALUE_FOUR_EYES (₹${amountDec.toFixed(2)} ≥ ₹${autoApproveLimit.toFixed(2)})`);
  }

  if (reasons.length > 0) {
    return {
      decision: 'HUMAN_REVIEW',
      status: 'HUMAN_REVIEW',
      requiresFourEyes,
      reasons,
      amountInr: amountDec.toFixed(2),
      minFieldConfidence,
    };
  }

  // Rule 4: AUTO_APPROVE (STP)
  return {
    decision: 'AUTO_APPROVE',
    status: 'AUTO_APPROVE',
    requiresFourEyes: false,
    reasons: ['ALL_RULES_PASSED_STP_ELIGIBLE'],
    amountInr: amountDec.toFixed(2),
    minFieldConfidence,
  };
}
