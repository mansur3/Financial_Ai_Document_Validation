import React, { useEffect, useState, useCallback } from 'react';
import { FlaskConical, Save } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { PolicyThresholdItem, RuleConfigItem } from '../types/platform';

interface DryRunResult {
  evaluated: number;
  changedCount: number;
  impacts: Array<{
    documentId: string;
    fileName: string;
    docType: string;
    currentDecision: string;
    simulatedDecision: string;
    changed: boolean;
    reasons: string[];
  }>;
}

export function RulesPolicyPanel() {
  const { apiFetch } = useAuth();
  const [rules, setRules] = useState<RuleConfigItem[]>([]);
  const [thresholds, setThresholds] = useState<PolicyThresholdItem[]>([]);
  const [draftThresholds, setDraftThresholds] = useState<Record<string, string>>({});
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [runningDryRun, setRunningDryRun] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    const res = await apiFetch('/v1/rules');
    if (res.ok) {
      const data = await res.json();
      setRules(data.rules || []);
      setThresholds(data.thresholds || []);
      const map: Record<string, string> = {};
      for (const t of data.thresholds || []) map[t.key] = t.value;
      setDraftThresholds(map);
    }
  }, [apiFetch]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const toggleRule = async (rule: RuleConfigItem) => {
    const res = await apiFetch(`/v1/rules/${rule.ruleId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !rule.enabled }),
    });
    if (res.ok) {
      setRules((prev) =>
        prev.map((r) => (r.ruleId === rule.ruleId ? { ...r, enabled: !r.enabled } : r))
      );
      setSavedNotice(`Rule ${rule.ruleId} ${!rule.enabled ? 'enabled' : 'disabled'} and logged to audit trail.`);
    }
  };

  const updateAction = async (ruleId: string, action: 'R' | 'H' | 'W') => {
    const res = await apiFetch(`/v1/rules/${ruleId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      setRules((prev) => prev.map((r) => (r.ruleId === ruleId ? { ...r, action } : r)));
      setSavedNotice(`Rule ${ruleId} action updated to ${action}.`);
    }
  };

  const saveThreshold = async (key: string) => {
    const res = await apiFetch(`/v1/thresholds/${key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: draftThresholds[key] }),
    });
    if (res.ok) {
      setSavedNotice(`Threshold "${key}" saved (${draftThresholds[key]}).`);
      loadConfig();
    }
  };

  const handleDryRun = async () => {
    setRunningDryRun(true);
    try {
      const res = await apiFetch('/v1/rules/dry-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thresholds: draftThresholds }),
      });
      if (res.ok) {
        setDryRun(await res.json());
      }
    } finally {
      setRunningDryRun(false);
    }
  };

  return (
    <div className="space-y-6">
      {savedNotice && (
        <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {savedNotice}
        </div>
      )}

      {/* Policy Thresholds + Dry Run Simulator */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Configurable Policy Thresholds & Dry-Run Impact Simulator (FR-VAL-03 / FR-VAL-05)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero hard-coded limits. Test threshold changes against stored documents before committing.
            </p>
          </div>
          <button
            type="button"
            disabled={runningDryRun}
            onClick={handleDryRun}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {runningDryRun ? 'Simulating…' : 'Run Dry-Run Simulation'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          {thresholds.map((t) => (
            <div key={t.key} className="p-3.5 rounded-md border border-slate-200 bg-slate-50/50 space-y-2">
              <div className="text-xs font-mono font-semibold text-slate-900">{t.key}</div>
              <div className="text-[11px] text-slate-500 leading-snug">{t.description}</div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  value={draftThresholds[t.key] ?? t.value}
                  onChange={(e) =>
                    setDraftThresholds((prev) => ({ ...prev, [t.key]: e.target.value }))
                  }
                  className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded bg-white text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => saveThreshold(t.key)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 inline-flex items-center gap-1"
                >
                  <Save className="w-3 h-3" /> Save
                </button>
              </div>
            </div>
          ))}
        </div>

        {dryRun && (
          <div className="mt-5 p-4 rounded-md border border-slate-200 bg-slate-50">
            <div className="text-xs font-semibold text-slate-900">
              Dry-Run Report: Evaluated {dryRun.evaluated} stored documents ·{' '}
              <span className={dryRun.changedCount > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                {dryRun.changedCount} routing decision{dryRun.changedCount === 1 ? '' : 's'} would change
              </span>
            </div>
            <div className="mt-2.5 divide-y divide-slate-200 text-xs">
              {dryRun.impacts.slice(0, 8).map((imp) => (
                <div key={imp.documentId} className="py-1.5 flex items-center justify-between gap-4">
                  <span className="font-mono text-slate-700 truncate">{imp.fileName}</span>
                  <div className="flex items-center gap-2 shrink-0 font-mono">
                    <span className="text-slate-500">{imp.currentDecision}</span>
                    <span>→</span>
                    <span className={imp.changed ? 'font-bold text-amber-700' : 'text-emerald-700'}>
                      {imp.simulatedDecision}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Declarative Rule Catalogue Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Declarative Validation Rule Catalogue ({rules.length} Rules · rules-1.4.0)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Covers Section 8 baseline rules (CHQ, STM, KYC, GEN) plus invoice reconciliation & 3 custom fraud/security guards.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">Rule ID</th>
                <th className="text-left px-4 py-2.5 font-semibold">Doc Type</th>
                <th className="text-left px-4 py-2.5 font-semibold">Rule & Specification</th>
                <th className="text-left px-4 py-2.5 font-semibold">Action</th>
                <th className="text-right px-4 py-2.5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rules.map((r) => (
                <tr key={r.ruleId} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                    {r.ruleId}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">{r.docType}</td>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{r.name}</div>
                    <div className="text-slate-500 mt-0.5">{r.description}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    <select
                      value={r.action}
                      onChange={(e) => updateAction(r.ruleId, e.target.value as 'R' | 'H' | 'W')}
                      className="px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white text-slate-800"
                    >
                      <option value="R">R (Reject)</option>
                      <option value="H">H (Human Review)</option>
                      <option value="W">W (Warn)</option>
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => toggleRule(r)}
                      className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors ${
                        r.enabled
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-500 border-slate-300'
                      }`}
                    >
                      {r.enabled ? 'Enabled' : 'Disabled'}
                    </button>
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
