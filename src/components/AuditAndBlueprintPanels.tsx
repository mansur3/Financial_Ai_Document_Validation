import React, { useEffect, useState, useCallback } from 'react';
import { Search, Download, Copy, Check, ArrowUpRight, FileCode2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface LedgerRow {
  id: string;
  fileName: string;
  docType: string;
  docTypeConfidence: number;
  status: string;
  customerId: string | null;
  qualityBand: string;
  uploadedByEmail: string;
  uploadedAt: string;
  correlationId: string;
  processingMs: number;
}

export function DocumentLedgerView({ onInspect }: { onInspect: (docId: string) => void }) {
  const { apiFetch } = useAuth();
  const [docs, setDocs] = useState<LedgerRow[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (typeFilter !== 'ALL') params.set('type', typeFilter);
      if (query.trim()) params.set('q', query.trim());
      const res = await apiFetch(`/v1/documents?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setDocs(data.documents || []);
      }
    } finally {
      setLoading(false);
    }
  }, [apiFetch, statusFilter, typeFilter, query]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by document ID, filename, customer ID, correlation…"
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-slate-900"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">All Document Types</option>
            <option value="CHEQUE">Cheque</option>
            <option value="BANK_STATEMENT">Bank Statement</option>
            <option value="KYC_PAN_CARD">KYC PAN Card</option>
            <option value="KYC_ADDRESS_PROOF_UTILITY_BILL">Utility Bill</option>
            <option value="INVOICE_RECEIPT">Invoice / Receipt</option>
            <option value="OTHER_UNSUPPORTED">Unsupported</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
          >
            <option value="ALL">All States</option>
            <option value="POSTED">Posted</option>
            <option value="AUTO_APPROVE">Auto-Approve</option>
            <option value="HUMAN_REVIEW">Human Review</option>
            <option value="PENDING_SECOND_APPROVAL">Awaiting Four-Eyes</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="text-left px-4 py-2.5 font-semibold">Document</th>
              <th className="text-left px-4 py-2.5 font-semibold">Type & Conf</th>
              <th className="text-left px-4 py-2.5 font-semibold">Customer</th>
              <th className="text-left px-4 py-2.5 font-semibold">Status</th>
              <th className="text-right px-4 py-2.5 font-semibold">Latency</th>
              <th className="text-right px-4 py-2.5 font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  Loading document ledger…
                </td>
              </tr>
            ) : docs.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  No documents match the current filters.
                </td>
              </tr>
            ) : (
              docs.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{d.fileName}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {d.id} · {new Date(d.uploadedAt).toLocaleString()}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-mono text-slate-800">{d.docType}</div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500">
                      {(d.docTypeConfidence * 100).toFixed(1)}% · {d.qualityBand}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-700">{d.customerId || 'Unresolved'}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`font-semibold ${
                        d.status === 'POSTED' || d.status === 'AUTO_APPROVE' || d.status === 'APPROVED'
                          ? 'text-emerald-700'
                          : d.status === 'REJECTED'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {d.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {(d.processingMs / 1000).toFixed(2)}s
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onInspect(d.id)}
                      className="text-xs font-medium text-slate-900 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      Inspect <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AuditTrailView() {
  const { apiFetch } = useAuth();
  const [entries, setEntries] = useState<
    Array<{
      id: number;
      actor: string;
      actorRole: string;
      action: string;
      entity: string;
      entityId: string;
      afterState: Record<string, unknown> | null;
      correlationId: string;
      createdAt: string;
    }>
  >([]);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch(`/v1/audit${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    if (res.ok) {
      const data = await res.json();
      setEntries(data.audit || []);
    }
  }, [apiFetch, query]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    const res = await apiFetch('/v1/audit/export.csv');
    if (!res.ok) return;
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'meridian_audit_trail_masked.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Immutable Compliance Audit Trail (FR-AUD-01 / FR-AUD-02)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Append-only log capturing ingestion, rule decisions, PII reveals, human edits, and Core Banking postings.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter actor, action, correlation…"
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
            />
          </div>
          <button
            type="button"
            onClick={exportCsv}
            className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export Masked CSV
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="text-left px-4 py-2.5 font-semibold">Timestamp</th>
              <th className="text-left px-4 py-2.5 font-semibold">Actor & Role</th>
              <th className="text-left px-4 py-2.5 font-semibold">Action</th>
              <th className="text-left px-4 py-2.5 font-semibold">Entity</th>
              <th className="text-left px-4 py-2.5 font-semibold">Correlation ID</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {entries.map((e) => (
              <tr key={e.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  {new Date(e.createdAt).toLocaleString()}
                </td>
                <td className="px-4 py-2">
                  <span className="font-medium text-slate-900">{e.actor}</span>{' '}
                  <span className="text-slate-400">·</span>{' '}
                  <span className="font-mono text-slate-600">{e.actorRole}</span>
                </td>
                <td className="px-4 py-2 font-mono font-semibold text-slate-900">{e.action}</td>
                <td className="px-4 py-2 font-mono text-slate-600">
                  {e.entity}/{e.entityId}
                </td>
                <td className="px-4 py-2 font-mono text-slate-500">{e.correlationId}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function PythonBlueprintView() {
  const { apiFetch } = useAuth();
  const [files, setFiles] = useState<
    Array<{ path: string; language: string; description: string; content: string }>
  >([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    (async () => {
      const res = await apiFetch('/v1/python-blueprint');
      if (res.ok) {
        const data = await res.json();
        setFiles(data.files || []);
      }
    })();
  }, [apiFetch]);

  const active = files[selectedIdx];

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="text-sm font-semibold text-slate-900">
          Production Python 3.11 + FastAPI + LangGraph Backend Stack
        </h2>
        <p className="text-xs text-slate-600 mt-1">
          Complete deployable Python repository generated in <span className="font-mono">python_platform/</span> alongside this live web platform: LangGraph <span className="font-mono">StateGraph</span>, OpenCV preprocessing, Decimal validation engine, Async FastAPI, Mock Core Banking service, and Docker Compose orchestration.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden">
          {files.map((f, i) => (
            <button
              key={f.path}
              type="button"
              onClick={() => setSelectedIdx(i)}
              className={`w-full text-left px-4 py-3 transition-colors ${
                i === selectedIdx ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-900'
              }`}
            >
              <div className="text-xs font-mono font-semibold flex items-center gap-2">
                <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{f.path}</span>
              </div>
              <div
                className={`text-[11px] mt-1 leading-snug ${
                  i === selectedIdx ? 'text-slate-300' : 'text-slate-500'
                }`}
              >
                {f.description}
              </div>
            </button>
          ))}
        </div>

        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {active ? (
            <>
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
                <span className="text-xs font-mono font-semibold text-slate-900">{active.path}</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(active.content);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 inline-flex items-center gap-1"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy File'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50/40 overflow-x-auto max-h-[600px] leading-relaxed">
                {active.content}
              </pre>
            </>
          ) : (
            <div className="p-8 text-center text-xs text-slate-500">Loading Python codebase files…</div>
          )}
        </div>
      </div>
    </div>
  );
}
