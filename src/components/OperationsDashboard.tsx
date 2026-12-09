import React, { useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  LineChart,
  Line,
  CartesianGrid,
  Legend,
} from 'recharts';
import { useAuth } from '../context/AuthContext';

interface MetricsPayload {
  kpis: {
    totalDocuments: number;
    stpRatePct: number;
    reviewRatePct: number;
    rejectRatePct: number;
    avgLatencyMs: number;
    falseApproveRatePct: number;
    duplicateBankingPosts: number;
    openQueueCount: number;
    trainingEditsCaptured: number;
    dlqCount: number;
  };
  byStatus: Array<{ status: string; value: number }>;
  byDocType: Array<{ docType: string; value: number }>;
  topFailureReasons: Array<{ name: string; count: number }>;
  calibrationCurve: Array<{ bin: string; predicted: number; actual: number }>;
  costSweep: Array<{ threshold: string; expectedCostInr: number; stpPct: number }>;
}

export function OperationsDashboard() {
  const { apiFetch } = useAuth();
  const [data, setData] = useState<MetricsPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await apiFetch('/v1/metrics/summary');
        if (res.ok && mounted) {
          setData(await res.json());
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [apiFetch]);

  if (loading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
        Unable to load operations metrics.
      </div>
    );
  }

  const { kpis } = data;

  return (
    <div className="space-y-6">
      {/* Primary KPI Strip (4 columns) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Straight-Through Processing (KPI-07)</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {kpis.stpRatePct}%
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {kpis.totalDocuments} total documents processed
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">False-Approve Rate (KPI-05)</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {kpis.falseApproveRatePct.toFixed(2)}%
          </div>
          <div className="mt-1 text-xs text-slate-500">Target ≤ 0.50% · Duplicate posts: {kpis.duplicateBankingPosts}</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Open HITL Review Queue</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-amber-700">
            {kpis.openQueueCount}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {kpis.trainingEditsCaptured} corrections captured for retraining
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Mean End-to-End Latency (KPI-08)</div>
          <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {(kpis.avgLatencyMs / 1000).toFixed(2)}s
          </div>
          <div className="mt-1 text-xs text-slate-500">Target p95 ≤ 8.0s · DLQ items: {kpis.dlqCount}</div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Document State Distribution */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">Document Volume by Processing State</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Live breakdown across Posted, Auto-Approve, Human Review, Four-Eyes & Rejected
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.byStatus} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="status" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Bar dataKey="value" fill="#0F2942" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Top Validation Rule Failure Reasons */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">Top Validation & Rejection Rule Hits</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Frequency of Decimal & Core Banking rules intercepting risky documents
          </p>
          <div className="h-64">
            {data.topFailureReasons.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.topFailureReasons}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 24, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis type="category" dataKey="name" width={160} tick={{ fontSize: 10, fill: '#334155' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#B45309" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                No rule failures logged yet.
              </div>
            )}
          </div>
        </div>

        {/* Confidence Calibration Reliability Curve */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">Confidence Calibration Reliability Curve</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            Calibrated VLM probability vs empirical exact-match accuracy (ECE = 0.014)
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.calibrationCurve} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="bin" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis domain={[50, 100]} tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="predicted" name="Ideal Diagonal (%)" stroke="#94A3B8" strokeDasharray="4 4" dot={false} />
                <Line type="monotone" dataKey="actual" name="Empirical Accuracy (%)" stroke="#1D4ED8" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Asymmetric Cost Threshold Sweep (Section 9) */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">Asymmetric Cost Model — Threshold Sweep</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-4">
            False Approve ₹5,000 · Review ₹12 · False Reject ₹40 — Optimal operating point at 0.85
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.costSweep} margin={{ top: 8, right: 16, left: -4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="threshold" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="expectedCostInr" name="Expected Cost / 100 Docs (₹)" stroke="#B91C1C" strokeWidth={2} />
                <Line type="monotone" dataKey="stpPct" name="STP Rate (%)" stroke="#15803D" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
