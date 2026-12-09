import React, { useEffect, useState, useCallback } from 'react';
import { RefreshCw, RotateCcw, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface OutboxPayload {
  outbox: Array<{
    id: number;
    documentId: string;
    eventType: string;
    targetEndpoint: string;
    idempotencyKey: string;
    status: string;
    attempts: number;
    lastError: string | null;
    responseBody: Record<string, unknown> | null;
    createdAt: string;
  }>;
  bankingCalls: Array<{
    id: number;
    outboxId: number;
    idempotencyKey: string;
    endpoint: string;
    responseStatus: number;
    responseBody: Record<string, unknown>;
    latencyMs: number;
    createdAt: string;
  }>;
  chaosConfig: {
    outageMode: boolean;
    forceSchemaError: boolean;
    artificialLatencyMs: number;
    failureRatePercent: number;
  };
  circuitBreaker: {
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    consecutiveFailures: number;
    openedAt: string | null;
    lastError: string | null;
  };
}

export function CoreBankingOutboxPanel() {
  const { apiFetch } = useAuth();
  const [data, setData] = useState<OutboxPayload | null>(null);
  const [replayingId, setReplayingId] = useState<number | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const res = await apiFetch('/v1/outbox');
    if (res.ok) {
      setData(await res.json());
    }
  }, [apiFetch]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const updateChaos = async (patch: Partial<OutboxPayload['chaosConfig']>) => {
    const res = await apiFetch('/v1/core-banking/chaos', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      await loadData();
    }
  };

  const replayOutbox = async (id: number) => {
    setReplayingId(id);
    setBanner(null);
    try {
      const res = await apiFetch(`/v1/outbox/${id}/replay`, { method: 'POST' });
      const body = await res.json();
      if (res.ok) {
        setBanner(
          body.delivered
            ? `Outbox #${id} delivered (HTTP ${body.httpStatus}${body.response?.idempotent_replay ? ' · Idempotent Replay — Zero Duplicates' : ''}).`
            : `Outbox #${id} status: ${body.status} (HTTP ${body.httpStatus || 'Circuit OPEN'}).`
        );
        await loadData();
      }
    } finally {
      setReplayingId(null);
    }
  };

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        Loading Core Banking Outbox & Circuit Breaker state…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Chaos Controls & Circuit Breaker Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Mock Core Banking API & Failure-Drill Simulator (FR-INT-01..04)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Test 503 Core Banking outages, 422 DLQ parking, Circuit Breaker trips, and idempotent replay with zero duplicates.
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-500">Circuit Breaker:</span>
            <span
              className={`font-mono font-semibold ${
                data.circuitBreaker.state === 'CLOSED'
                  ? 'text-emerald-700'
                  : data.circuitBreaker.state === 'HALF_OPEN'
                    ? 'text-amber-700'
                    : 'text-red-700'
              }`}
            >
              {data.circuitBreaker.state} ({data.circuitBreaker.consecutiveFailures} fails)
            </span>
            <button
              type="button"
              onClick={loadData}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-3.5 rounded-md border border-slate-200 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-900">Simulate 503 Outage</div>
              <div className="text-[11px] text-slate-500">Core Banking offline; outbox retries & opens circuit</div>
            </div>
            <button
              type="button"
              onClick={() => updateChaos({ outageMode: !data.chaosConfig.outageMode })}
              className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                data.chaosConfig.outageMode
                  ? 'bg-red-700 text-white border-red-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              {data.chaosConfig.outageMode ? 'Outage ON' : 'Healthy'}
            </button>
          </div>

          <div className="p-3.5 rounded-md border border-slate-200 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-900">Simulate 422 Schema Error</div>
              <div className="text-[11px] text-slate-500">Routes permanent 4xx errors directly to DLQ</div>
            </div>
            <button
              type="button"
              onClick={() => updateChaos({ forceSchemaError: !data.chaosConfig.forceSchemaError })}
              className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                data.chaosConfig.forceSchemaError
                  ? 'bg-amber-700 text-white border-amber-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              {data.chaosConfig.forceSchemaError ? '422 Active' : 'Valid Schema'}
            </button>
          </div>

          <div className="p-3.5 rounded-md border border-slate-200 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-900">Simulated Latency</div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                {data.chaosConfig.artificialLatencyMs} ms upstream delay
              </div>
            </div>
            <select
              value={data.chaosConfig.artificialLatencyMs}
              onChange={(e) => updateChaos({ artificialLatencyMs: Number(e.target.value) })}
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white text-slate-800"
            >
              <option value={50}>50 ms</option>
              <option value={90}>90 ms</option>
              <option value={500}>500 ms</option>
              <option value={1200}>1200 ms</option>
            </select>
          </div>
        </div>

        {banner && (
          <div className="mt-4 p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-800">
            {banner}
          </div>
        )}
      </div>

      {/* Transactional Outbox Queue */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Transactional Outbox & Dead-Letter Queue ({data.outbox.length})
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Click Replay on any item (even SENT) to prove Idempotency-Key deduplication (HTTP 200 replay, zero duplicate clearing posts).
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">Idempotency Key</th>
                <th className="text-left px-4 py-2.5 font-semibold">Event & Endpoint</th>
                <th className="text-left px-4 py-2.5 font-semibold">Status</th>
                <th className="text-right px-4 py-2.5 font-semibold">Attempts</th>
                <th className="text-right px-4 py-2.5 font-semibold">Operator Tool</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.outbox.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-mono text-slate-900 whitespace-nowrap">
                    {item.idempotencyKey}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{item.eventType}</div>
                    <div className="font-mono text-[11px] text-slate-500">{item.targetEndpoint}</div>
                    {item.lastError && <div className="text-red-700 mt-0.5">{item.lastError}</div>}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span
                      className={`font-semibold inline-flex items-center gap-1 ${
                        item.status === 'SENT'
                          ? 'text-emerald-700'
                          : item.status === 'DLQ'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {item.status === 'SENT' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      {item.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {item.attempts}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={replayingId === item.id}
                      onClick={() => replayOutbox(item.id)}
                      className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {replayingId === item.id ? 'Replaying…' : 'Replay'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Banking API Call Log */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Core Banking HTTP Delivery Ledger ({data.bankingCalls.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">Timestamp</th>
                <th className="text-left px-4 py-2.5 font-semibold">Endpoint</th>
                <th className="text-left px-4 py-2.5 font-semibold">Idempotency-Key</th>
                <th className="text-right px-4 py-2.5 font-semibold">HTTP</th>
                <th className="text-right px-4 py-2.5 font-semibold">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.bankingCalls.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {new Date(c.createdAt).toLocaleTimeString()}
                  </td>
                  <td className="px-4 py-2 font-mono text-slate-800">{c.endpoint}</td>
                  <td className="px-4 py-2 font-mono text-slate-600">{c.idempotencyKey}</td>
                  <td
                    className={`px-4 py-2 text-right font-mono font-semibold ${
                      c.responseStatus < 300
                        ? 'text-emerald-700'
                        : c.responseStatus < 500
                          ? 'text-amber-700'
                          : 'text-red-700'
                    }`}
                  >
                    {c.responseStatus}
                  </td>
                  <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600">
                    {c.latencyMs} ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
