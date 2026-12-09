import React, { useEffect, useState, useCallback } from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCw,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Copy,
  RefreshCw,
  Download,
  Lock,
  ShieldAlert,
  Layers,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { DocumentDetail, ExtractedField } from '../types/platform';

interface QueueRow {
  task: {
    id: number;
    documentId: string;
    status: string;
    priority: number;
    amountInr: string;
    assignedTo: string | null;
    lockedUntil: string | null;
    requiredApprovals: number;
    approvalsCount: number;
    firstApproverId: string | null;
    slaDueAt: string;
  };
  doc: {
    id: string;
    fileName: string;
    docType: string;
    docTypeConfidence: number;
    status: string;
    customerId: string | null;
    qualityBand: string;
    uploadedByEmail: string;
    uploadedAt: string;
  };
}

interface ReviewerWorkspaceProps {
  selectedDocId: string | null;
  onSelectDoc: (id: string) => void;
  onRefreshCounts: () => void;
  mode: 'queue' | 'inspect';
}

function maskVal(key: string, val: string): string {
  if (!val) return '—';
  if (key === 'pan' && val.length >= 6) return `${val.slice(0, 2)}XXXX${val.slice(-4)}`;
  if (key === 'account_no' && val.length > 4) return `${'X'.repeat(val.length - 4)}${val.slice(-4)}`;
  return val;
}

const REASON_CODES = [
  'OCR_DIGIT_CORRECTED_VERIFIED',
  'VISUAL_INSPECTION_PASSED',
  'FOUR_EYES_HIGH_VALUE_CLEARED',
  'CTS_CODE_15_AMOUNT_MISMATCH',
  'CTS_CODE_33_STALE_OR_POST_DATED',
  'SIGNATURE_MISSING_OR_TAMPERED',
  'KYC_CORE_RECORD_MISMATCH',
  'UNSUPPORTED_OR_UNREADABLE_SCAN',
];

export function ReviewerWorkspace({
  selectedDocId,
  onSelectDoc,
  onRefreshCounts,
  mode,
}: ReviewerWorkspaceProps) {
  const { apiFetch, role } = useAuth();
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Viewer controls
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [showBoxes, setShowBoxes] = useState(true);
  const [activeFieldKey, setActiveFieldKey] = useState<string | null>(null);
  const [piiRevealed, setPiiRevealed] = useState(false);

  // Right pane tabs
  const [activeTab, setActiveTab] = useState<'fields' | 'draft' | 'trace' | 'ledger'>('fields');

  // Edits & Decision state
  const [editedFields, setEditedFields] = useState<Record<string, string>>({});
  const [reasonCode, setReasonCode] = useState(REASON_CODES[0]);
  const [simulateSecondOfficer, setSimulateSecondOfficer] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // AI Draft regeneration
  const [draftStyle, setDraftStyle] = useState('AUTO_SELECT');
  const [regeneratingDraft, setRegeneratingDraft] = useState(false);
  const [copiedDraft, setCopiedDraft] = useState(false);

  const loadQueue = useCallback(async () => {
    try {
      const res = await apiFetch('/v1/review/queue');
      if (res.ok) {
        const data = await res.json();
        setQueue(data.queue || []);
        if (!selectedDocId && data.queue?.length > 0) {
          onSelectDoc(data.queue[0].doc.id);
        }
      }
    } catch {
      // ignore
    }
  }, [apiFetch, selectedDocId, onSelectDoc]);

  const loadDocument = useCallback(
    async (docId: string) => {
      setLoading(true);
      setError(null);
      setActionMsg(null);
      setPiiRevealed(false);
      setSimulateSecondOfficer(false);
      try {
        const res = await apiFetch(`/v1/documents/${docId}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load document');
        setDoc(data);

        const initEdits: Record<string, string> = {};
        const fields = (data.extraction?.fields || {}) as Record<string, ExtractedField>;
        for (const [k, f] of Object.entries(fields)) {
          initEdits[k] = f.normalizedValue ?? f.rawValue ?? '';
        }
        setEditedFields(initEdits);

        // Auto-lock review task if open
        if (data.reviewTask && (data.reviewTask.status === 'OPEN' || data.reviewTask.status === 'AWAITING_FOUR_EYES')) {
          await apiFetch(`/v1/review/${docId}/lock`, { method: 'POST' });
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to load document');
      } finally {
        setLoading(false);
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (selectedDocId) {
      loadDocument(selectedDocId);
    }
  }, [selectedDocId, loadDocument]);

  const handleRevealPii = async () => {
    if (!doc) return;
    if (piiRevealed) {
      setPiiRevealed(false);
      return;
    }
    const res = await apiFetch(`/v1/documents/${doc.id}/reveal-pii`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'all_sensitive' }),
    });
    if (res.ok) {
      setPiiRevealed(true);
    } else {
      const b = await res.json();
      setActionMsg({ type: 'err', text: b.error || 'PII reveal denied for current role.' });
    }
  };

  const handleDecision = async (action: 'APPROVE' | 'REJECT') => {
    if (!doc) return;
    setSubmitting(true);
    setActionMsg(null);
    try {
      const res = await apiFetch(`/v1/review/${doc.id}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reasonCode,
          corrections: editedFields,
          simulateSecondOfficer,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Decision failed');

      setActionMsg({
        type: 'ok',
        text:
          data.message ||
          `Document ${action === 'APPROVE' ? 'approved & posted to Core Banking outbox' : 'rejected'} (Status: ${data.status}).`,
      });
      await loadDocument(doc.id);
      await loadQueue();
      onRefreshCounts();
    } catch (err: any) {
      setActionMsg({ type: 'err', text: err?.message || 'Unable to record decision' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegenerateDraft = async () => {
    if (!doc) return;
    setRegeneratingDraft(true);
    try {
      const res = await apiFetch(`/v1/documents/${doc.id}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ draftStyle }),
      });
      const data = await res.json();
      if (res.ok && data.aiDraft) {
        setDoc((prev) => (prev ? { ...prev, aiDraft: data.aiDraft } : prev));
      }
    } finally {
      setRegeneratingDraft(false);
    }
  };

  const handleExportTrainingJsonl = async () => {
    const res = await apiFetch('/v1/review/edits/export');
    if (!res.ok) return;
    const text = await res.text();
    const blob = new Blob([text], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meridian_hitl_corrections.jsonl';
    a.click();
    URL.revokeObjectURL(url);
  };

  const fieldsList: ExtractedField[] = doc?.extraction?.fields
    ? Object.values(doc.extraction.fields)
    : [];

  const isReviewable =
    doc?.reviewTask &&
    ['OPEN', 'LOCKED', 'AWAITING_FOUR_EYES'].includes(doc.reviewTask.status);

  return (
    <div className="space-y-5">
      {/* Queue Strip (when in queue mode or queue has items) */}
      {mode === 'queue' && (
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div className="flex items-center gap-2 text-sm">
              <h2 className="font-semibold text-slate-900">Prioritised HITL Review Queue</h2>
              <span className="text-slate-300">·</span>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {queue.length} open task{queue.length === 1 ? '' : 's'} sorted by SLA & value
              </span>
            </div>
            <button
              type="button"
              onClick={handleExportTrainingJsonl}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Export HITL Edits (JSONL)
            </button>
          </div>

          {queue.length === 0 ? (
            <div className="py-6 text-center text-sm text-slate-500">
              Review queue is clear. All pending exceptions have been verified and dispatched.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {queue.map((item) => {
                const active = item.doc.id === selectedDocId;
                return (
                  <button
                    key={item.task.id}
                    type="button"
                    onClick={() => onSelectDoc(item.doc.id)}
                    className={`text-left p-3.5 rounded-md border transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-50'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {item.doc.fileName}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                        P{item.task.priority}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
                      <span>{item.doc.docType}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums text-slate-700">
                        ₹{Number(item.task.amountInr || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                      </span>
                      {item.task.requiredApprovals > 1 && (
                        <>
                          <span>·</span>
                          <span className="font-medium text-amber-700">
                            Four-Eyes ({item.task.approvalsCount}/{item.task.requiredApprovals})
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {loading && (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center text-sm text-slate-500">
          Loading document artifacts, bounding boxes, and rule evaluations…
        </div>
      )}

      {error && (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>
      )}

      {!loading && !doc && !error && (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center text-sm text-slate-500">
          Select a document from the queue or Document Ledger to inspect extracted fields and LangGraph output.
        </div>
      )}

      {!loading && doc && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* LEFT PANE: Document Viewer with Zoom/Rotate & SVG Bounding Boxes */}
          <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">{doc.fileName}</div>
                <div className="text-xs text-slate-500 flex items-center gap-2 mt-0.5">
                  <span className="font-mono">{doc.id}</span>
                  <span>·</span>
                  <span>{doc.docType}</span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{(doc.docTypeConfidence * 100).toFixed(1)}% conf</span>
                  <span>·</span>
                  <span>Quality: {doc.qualityBand}</span>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowBoxes((v) => !v)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded border transition-colors inline-flex items-center gap-1 ${
                    showBoxes
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                  title="Toggle OCR/VLM bounding boxes"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Boxes
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
                  className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
                  className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="p-1.5 text-slate-600 hover:text-slate-900 border border-slate-200 rounded"
                  aria-label="Rotate 90 degrees"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="p-4 bg-slate-100 min-h-[420px] max-h-[620px] overflow-auto flex items-center justify-center">
              {doc.mime === 'application/pdf' && doc.imageDataUrl ? (
                <iframe
                  src={doc.imageDataUrl}
                  title={doc.fileName}
                  className="w-full h-[540px] rounded border border-slate-200 bg-white"
                />
              ) : doc.imageDataUrl ? (
                <div
                  className="relative inline-block origin-center transition-transform duration-150"
                  style={{ transform: `scale(${zoom}) rotate(${rotation}deg)` }}
                >
                  <img
                    src={doc.imageDataUrl}
                    alt={doc.fileName}
                    referrerPolicy="no-referrer"
                    className="max-w-full h-auto rounded shadow-xs block bg-white"
                  />
                  {showBoxes && fieldsList.some((f) => f.bbox) && (
                    <svg
                      viewBox="0 0 1000 1000"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {fieldsList.map((f) => {
                        if (!f.bbox) return null;
                        const isSelected = activeFieldKey === f.key;
                        const stroke =
                          f.confidence < 0.85
                            ? '#DC2626'
                            : f.confidence < 0.92
                              ? '#D97706'
                              : '#15803D';
                        return (
                          <g key={f.key}>
                            <rect
                              x={f.bbox.x}
                              y={f.bbox.y}
                              width={f.bbox.w}
                              height={f.bbox.h}
                              fill={isSelected ? `${stroke}28` : 'transparent'}
                              stroke={stroke}
                              strokeWidth={isSelected ? 6 : 3}
                              rx={6}
                            />
                          </g>
                        );
                      })}
                    </svg>
                  )}
                </div>
              ) : (
                <div className="text-xs text-slate-500">Binary derivative stored in encrypted object vault ({doc.storageUri})</div>
              )}
            </div>

            {/* Document Metadata Footer Strip */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span>Status:</span>
                <span
                  className={`font-semibold ${
                    doc.status === 'POSTED' || doc.status === 'AUTO_APPROVE' || doc.status === 'APPROVED'
                      ? 'text-emerald-700'
                      : doc.status === 'REJECTED'
                        ? 'text-red-700'
                        : 'text-amber-700'
                  }`}
                >
                  {doc.status}
                </span>
                <span>·</span>
                <span className="font-mono">Corr: {doc.correlationId}</span>
              </div>
              <div className="font-mono text-[11px] text-slate-500">
                SHA-256: {doc.sha256.slice(0, 14)}… · {doc.extraction?.engineVersion || 'vlm'}
              </div>
            </div>
          </div>

          {/* RIGHT PANE: Tabs for Fields & Rules, LangGraph AI Draft, Workflow Trace, Ledger */}
          <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 pt-3 pb-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    ['fields', 'Fields & Rules'],
                    ['draft', 'LangGraph AI Draft'],
                    ['trace', 'Workflow Trace'],
                    ['ledger', 'Table / OCR'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveTab(key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      activeTab === key
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleRevealPii}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {piiRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {piiRevealed ? 'Mask PII' : 'Reveal PII'}
              </button>
            </div>

            <div className="p-5 max-h-[680px] overflow-y-auto space-y-5">
              {/* TAB 1: Extracted Fields + Core Customer Master + Rules Engine */}
              {activeTab === 'fields' && (
                <>
                  {/* Core Customer Master Match */}
                  <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200">
                    <div className="text-xs font-semibold text-slate-900">
                      Core Banking Customer Master Verification
                    </div>
                    {doc.customer ? (
                      <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-600">
                        <div>
                          Customer: <span className="font-medium text-slate-900">{doc.customer.name}</span> ({doc.customer.customerId})
                        </div>
                        <div>
                          Account:{' '}
                          <span className="font-mono text-slate-900">
                            {piiRevealed ? doc.customer.accountNo : maskVal('account_no', doc.customer.accountNo)}
                          </span>
                        </div>
                        <div>
                          IFSC: <span className="font-mono text-slate-900">{doc.customer.ifsc}</span>
                        </div>
                        <div>
                          PAN:{' '}
                          <span className="font-mono text-slate-900">
                            {piiRevealed ? doc.customer.pan : maskVal('pan', doc.customer.pan)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-1 text-xs text-amber-700">
                        No exact customer master match resolved automatically. Verify extracted identifiers below.
                      </div>
                    )}
                  </div>

                  {/* Extracted Fields Editor */}
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 mb-2.5">
                      Extracted Fields ({fieldsList.length}) — Click a row to highlight bounding box
                    </h3>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                      {fieldsList.map((f) => {
                        const isSensitive = Boolean(f.sensitive);
                        const val = editedFields[f.key] ?? f.normalizedValue;
                        const lowConf = f.confidence < 0.85;
                        return (
                          <div
                            key={f.key}
                            onClick={() => setActiveFieldKey(f.key)}
                            className={`px-3 py-2.5 flex items-center justify-between gap-3 cursor-pointer ${
                              activeFieldKey === f.key ? 'bg-slate-50' : 'hover:bg-slate-50/50'
                            }`}
                          >
                            <div className="w-36 shrink-0">
                              <div className="text-xs font-medium text-slate-800">{f.label}</div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {f.key}
                                {f.critical ? ' *' : ''}
                              </div>
                            </div>
                            <div className="flex-1 min-w-0">
                              {isReviewable ? (
                                <input
                                  type="text"
                                  value={isSensitive && !piiRevealed ? maskVal(f.key, val) : val}
                                  readOnly={isSensitive && !piiRevealed}
                                  onChange={(e) =>
                                    setEditedFields((prev) => ({ ...prev, [f.key]: e.target.value }))
                                  }
                                  className={`w-full px-2.5 py-1.5 text-xs font-mono rounded border bg-white focus:outline-none focus:ring-1 focus:ring-slate-900 ${
                                    lowConf ? 'border-red-300 text-red-900' : 'border-slate-200 text-slate-900'
                                  }`}
                                />
                              ) : (
                                <div className="text-xs font-mono text-slate-900 break-words">
                                  {isSensitive && !piiRevealed ? maskVal(f.key, val) : val || '—'}
                                </div>
                              )}
                            </div>
                            <div className="w-16 text-right shrink-0">
                              <span
                                className={`text-xs font-mono tabular-nums font-medium ${
                                  f.confidence < 0.85
                                    ? 'text-red-700'
                                    : f.confidence < 0.92
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                                }`}
                              >
                                {(f.confidence * 100).toFixed(0)}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Validation Rules Results */}
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900 mb-2.5">
                      Validation Rules Engine ({doc.ruleResults?.length || 0} evaluated)
                    </h3>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                      {(doc.ruleResults || []).map((r, i) => (
                        <div key={`${r.ruleId}-${i}`} className="px-3 py-2.5 flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2 min-w-0">
                            {r.outcome === 'PASS' && <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />}
                            {r.outcome === 'WARN' && <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />}
                            {r.outcome === 'FAIL' && <XCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />}
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-900 flex items-center gap-1.5">
                                <span className="font-mono">{r.ruleId}</span>
                                <span className="text-slate-300">·</span>
                                <span className="font-mono text-slate-600">{r.reasonCode}</span>
                              </div>
                              <p className="text-xs text-slate-600 mt-0.5">{r.message}</p>
                            </div>
                          </div>
                          <span
                            className={`text-xs font-mono font-semibold shrink-0 ${
                              r.outcome === 'PASS'
                                ? 'text-emerald-700'
                                : r.outcome === 'WARN'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {r.outcome} ({r.action})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* TAB 2: LangGraph AI Draft */}
              {activeTab === 'draft' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        LangGraph Correspondence & Notice Draft
                      </h3>
                      <p className="text-xs text-slate-500">
                        Auto-generated from verified fields & validation outcomes with PII masking enforced
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={draftStyle}
                        onChange={(e) => setDraftStyle(e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
                      >
                        <option value="AUTO_SELECT">Auto-Select Banking Notice</option>
                        <option value="FORMAL_BANK_LETTER">Formal Branch Letter</option>
                        <option value="CUSTOMER_CLARIFICATION_EMAIL">Customer Clarification Email</option>
                        <option value="INTERNAL_RISK_MEMO">Internal Credit & Risk Memo</option>
                        <option value="RBI_COMPLIANCE_AUDIT_NOTE">RBI Compliance Audit Note</option>
                      </select>
                      <button
                        type="button"
                        disabled={regeneratingDraft}
                        onClick={handleRegenerateDraft}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${regeneratingDraft ? 'animate-spin' : ''}`} />
                        {regeneratingDraft ? 'Drafting…' : 'Regenerate Draft'}
                      </button>
                    </div>
                  </div>

                  {doc.aiDraft ? (
                    <div className="space-y-4">
                      <div className="p-4 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="text-xs text-slate-500">
                              {doc.aiDraft.draftType} · Recipient: {doc.aiDraft.recipient}
                            </div>
                            <div className="text-sm font-semibold text-slate-900 mt-0.5">
                              {doc.aiDraft.subject}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(
                                `Subject: ${doc.aiDraft?.subject}\nTo: ${doc.aiDraft?.recipient}\n\n${doc.aiDraft?.body}`
                              );
                              setCopiedDraft(true);
                              setTimeout(() => setCopiedDraft(false), 1800);
                            }}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 inline-flex items-center gap-1 shrink-0"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            {copiedDraft ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 leading-relaxed pt-2 border-t border-slate-200">
                          {doc.aiDraft.body}
                        </pre>
                      </div>

                      {doc.aiDraft.actionItems?.length > 0 && (
                        <div>
                          <div className="text-xs font-semibold text-slate-900 mb-1.5">Recommended Operational Actions</div>
                          <ul className="space-y-1 text-xs text-slate-700 list-disc pl-4">
                            {doc.aiDraft.actionItems.map((a, idx) => (
                              <li key={idx}>{a}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="text-xs text-slate-500 pt-2 border-t border-slate-100">
                        Compliance Note: {doc.aiDraft.complianceNotes} · Model: {doc.aiDraft.modelVersion}
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-slate-500 py-8 text-center">
                      No AI draft stored yet. Click "Regenerate Draft" to invoke the LangGraph drafting agent.
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: Workflow Execution Trace */}
              {activeTab === 'trace' && (
                <div className="divide-y divide-slate-100">
                  {(doc.workflowTrace || []).map((step, i) => (
                    <div key={`${step.node}-${i}`} className="py-2.5 flex items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-slate-900">
                          {i + 1}. {step.label}{' '}
                          <span className="font-mono font-normal text-slate-400">({step.node})</span>
                        </div>
                        {step.summary && <div className="text-xs text-slate-600 mt-0.5">{step.summary}</div>}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs font-medium text-slate-700">{step.status}</div>
                        {step.durationMs ? (
                          <div className="text-[11px] font-mono tabular-nums text-slate-400">{step.durationMs} ms</div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* TAB 4: Extracted Statement Table / Raw OCR */}
              {activeTab === 'ledger' && (
                <div className="space-y-4">
                  {doc.extraction?.transactions && doc.extraction.transactions.length > 0 ? (
                    <div className="overflow-x-auto border border-slate-200 rounded-md">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="text-left px-3 py-2 font-semibold">Date</th>
                            <th className="text-left px-3 py-2 font-semibold">Narration</th>
                            <th className="text-right px-3 py-2 font-semibold">Debit</th>
                            <th className="text-right px-3 py-2 font-semibold">Credit</th>
                            <th className="text-right px-3 py-2 font-semibold">Balance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {doc.extraction.transactions.map((tx, idx) => (
                            <tr key={idx}>
                              <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">{tx.date}</td>
                              <td className="px-3 py-2 text-slate-800">{tx.narration}</td>
                              <td className="px-3 py-2 font-mono tabular-nums text-right text-red-700">{tx.debit}</td>
                              <td className="px-3 py-2 font-mono tabular-nums text-right text-emerald-700">{tx.credit}</td>
                              <td className="px-3 py-2 font-mono tabular-nums text-right font-medium">{tx.balance}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">No tabular statement rows extracted for this document type.</div>
                  )}

                  <div>
                    <div className="text-xs font-semibold text-slate-900 mb-1.5">Raw OCR / VLM Transcript</div>
                    <pre className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs font-mono text-slate-700 whitespace-pre-wrap max-h-56 overflow-y-auto">
                      {doc.extraction?.rawText || 'No raw transcript available.'}
                    </pre>
                  </div>
                </div>
              )}

              {/* HITL DECISION BAR (Only shown when task is open/awaiting Four-Eyes) */}
              {isReviewable && doc.reviewTask && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-slate-600" />
                      Human Review Decision ({role})
                    </div>
                    {doc.reviewTask.requiredApprovals > 1 && (
                      <div className="font-medium text-amber-700 inline-flex items-center gap-1">
                        <ShieldAlert className="w-3.5 h-3.5" />
                        Four-Eyes Control: {doc.reviewTask.approvalsCount}/{doc.reviewTask.requiredApprovals} approvals
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Mandatory Reason Code (FR-HIL-01)
                      </label>
                      <select
                        value={reasonCode}
                        onChange={(e) => setReasonCode(e.target.value)}
                        className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      >
                        {REASON_CODES.map((rc) => (
                          <option key={rc} value={rc}>
                            {rc}
                          </option>
                        ))}
                      </select>
                    </div>
                    {doc.reviewTask.requiredApprovals > 1 && doc.reviewTask.approvalsCount === 1 && (
                      <label className="flex items-center gap-2 text-xs text-slate-800 pt-5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={simulateSecondOfficer}
                          onChange={(e) => setSimulateSecondOfficer(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        Sign as Second Senior Approver (Dual Control)
                      </label>
                    )}
                  </div>

                  {actionMsg && (
                    <div
                      className={`p-3 rounded-md text-xs border ${
                        actionMsg.type === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-red-50 border-red-200 text-red-800'
                      }`}
                    >
                      {actionMsg.text}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleDecision('APPROVE')}
                      className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      {doc.reviewTask.requiredApprovals > 1 && doc.reviewTask.approvalsCount === 0
                        ? 'Record 1st Approval (Four-Eyes)'
                        : 'Save Corrections & Approve → Core Banking'}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleDecision('REJECT')}
                      className="px-4 py-2 text-xs font-medium text-red-700 bg-white border border-red-300 hover:bg-red-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      Reject Document
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
