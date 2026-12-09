import React, { useState, useEffect, useCallback } from 'react';
import {
  Upload,
  Inbox,
  FileSpreadsheet,
  BarChart3,
  Scale,
  Server,
  ShieldCheck,
  Code2,
  LogOut,
  Landmark,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { IntakeWorkspace } from './components/IntakeWorkspace';
import { ReviewerWorkspace } from './components/ReviewerWorkspace';
import { OperationsDashboard } from './components/OperationsDashboard';
import { RulesPolicyPanel } from './components/RulesPolicyPanel';
import { CoreBankingOutboxPanel } from './components/CoreBankingOutboxPanel';
import {
  AuditTrailView,
  DocumentLedgerView,
  PythonBlueprintView,
} from './components/AuditAndBlueprintPanels';
import type { BankRole } from './types/platform';

type SectionId =
  | 'intake'
  | 'review'
  | 'ledger'
  | 'dashboard'
  | 'rules'
  | 'outbox'
  | 'audit'
  | 'python';

const SECTION_LABELS: Record<SectionId, string> = {
  intake: 'Intake & LangGraph Pipeline',
  review: 'HITL Review Queue',
  ledger: 'Document Ledger',
  dashboard: 'Operations & KPIs',
  rules: 'Validation Rules & Policy',
  outbox: 'Core Banking & Outbox',
  audit: 'Compliance Audit Trail',
  python: 'Python & LangGraph Stack',
};

function SignInScreen() {
  const { signInWithGoogle, authError } = useAuth();
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-8 space-y-6">
        <div className="space-y-2">
          <div className="w-10 h-10 rounded-md bg-slate-900 text-white flex items-center justify-center">
            <Landmark className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">Meridian DocFlow</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Intelligent Financial Document Processing Platform for Meridian National Bank. Sign in with your authorised Google account to access document ingestion, LangGraph orchestration, and HITL clearing workflows.
          </p>
        </div>

        {authError && (
          <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
            {authError}
          </div>
        )}

        <button
          type="button"
          onClick={signInWithGoogle}
          className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors"
        >
          Sign in with Google
        </button>

        <div className="pt-4 border-t border-slate-100 text-xs text-slate-500 space-y-1">
          <div>Security Controls: OIDC / JWT verification · RBAC persona separation</div>
          <div>Compliance: DPDP Act 2023 PII masking · RBI KYC & CTS audit immutability</div>
        </div>
      </div>
    </div>
  );
}

function PlatformShell() {
  const { user, loading, role, setRole, logout, apiFetch } = useAuth();
  const [section, setSection] = useState<SectionId>('intake');
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [reviewMode, setReviewMode] = useState<'queue' | 'inspect'>('queue');
  const [openQueueCount, setOpenQueueCount] = useState<number>(0);

  const refreshCounts = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch('/v1/review/queue');
      if (res.ok) {
        const data = await res.json();
        setOpenQueueCount((data.queue || []).length);
      }
    } catch {
      // ignore
    }
  }, [user, apiFetch]);

  useEffect(() => {
    if (user) {
      apiFetch('/v1/me').then(() => refreshCounts()).catch(() => {});
    }
  }, [user, apiFetch, refreshCounts]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Verifying session…
      </div>
    );
  }

  if (!user) {
    return <SignInScreen />;
  }

  const openDocumentInInspector = (docId: string) => {
    setSelectedDocId(docId);
    setReviewMode('inspect');
    setSection('review');
  };

  const navItems: Array<{ id: SectionId; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }> = [
    { id: 'intake', label: 'Intake & Capture', icon: Upload },
    { id: 'review', label: 'Review Queue', icon: Inbox, count: openQueueCount },
    { id: 'ledger', label: 'Document Ledger', icon: FileSpreadsheet },
    { id: 'dashboard', label: 'Operations & KPIs', icon: BarChart3 },
    { id: 'rules', label: 'Rules & Policy', icon: Scale },
    { id: 'outbox', label: 'Core Banking Outbox', icon: Server },
    { id: 'audit', label: 'Audit Trail', icon: ShieldCheck },
    { id: 'python', label: 'Python & LangGraph', icon: Code2 },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Left Institutional Sidebar (252px) */}
      <aside className="w-[252px] shrink-0 bg-white border-r border-slate-200 flex flex-col justify-between">
        <div>
          <div className="h-14 px-5 border-b border-slate-200 flex items-center gap-2.5">
            <Landmark className="w-4 h-4 text-slate-900 shrink-0" />
            <span className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Meridian DocFlow
            </span>
          </div>

          <nav className="p-3 space-y-0.5" aria-label="Primary Workspace Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'review') setReviewMode('queue');
                    setSection(item.id);
                  }}
                  className={`w-full px-3 py-2 rounded-md text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && item.count > 0 && (
                    <span
                      className={`font-mono tabular-nums text-[11px] ${
                        active ? 'text-slate-300' : 'text-amber-700 font-semibold'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* User Profile & RBAC Persona Switcher */}
        <div className="p-4 border-t border-slate-200 space-y-3">
          <div>
            <label htmlFor="rbac-role" className="block text-[11px] font-medium text-slate-500 mb-1">
              Active RBAC Persona
            </label>
            <select
              id="rbac-role"
              value={role}
              onChange={(e) => setRole(e.target.value as BankRole)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
            >
              <option value="admin">Admin (Full Access)</option>
              <option value="reviewer">Back-Office Reviewer</option>
              <option value="approver">Senior Four-Eyes Approver</option>
              <option value="submitter">Branch Submitter</option>
              <option value="auditor">Compliance Auditor</option>
            </select>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-900 truncate">
                {user.displayName || user.email?.split('@')[0]}
              </div>
              <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
            </div>
            <button
              type="button"
              onClick={logout}
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action button on right */}
        <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-500 whitespace-nowrap shrink-0">Meridian DocFlow</span>
            <span className="text-slate-300">/</span>
            <h1 className="font-semibold text-slate-900 truncate">{SECTION_LABELS[section]}</h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setSection('intake')}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Upload Document
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {section === 'intake' && (
            <IntakeWorkspace
              onOpenDocument={openDocumentInInspector}
              onRefreshCounts={refreshCounts}
            />
          )}
          {section === 'review' && (
            <ReviewerWorkspace
              selectedDocId={selectedDocId}
              onSelectDoc={(id) => setSelectedDocId(id)}
              onRefreshCounts={refreshCounts}
              mode={reviewMode}
            />
          )}
          {section === 'ledger' && <DocumentLedgerView onInspect={openDocumentInInspector} />}
          {section === 'dashboard' && <OperationsDashboard />}
          {section === 'rules' && <RulesPolicyPanel />}
          {section === 'outbox' && <CoreBankingOutboxPanel />}
          {section === 'audit' && <AuditTrailView />}
          {section === 'python' && <PythonBlueprintView />}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <PlatformShell />
    </AuthProvider>
  );
}
