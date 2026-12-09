import React, { useState, useRef, useEffect } from 'react';
import {
  Upload,
  Camera,
  FileText,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowRight,
  Loader2,
  X,
  Play,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { WorkflowNodeStep } from '../types/platform';
import { SAMPLE_PRESETS, renderPresetToPngFile, SamplePreset } from '../utils/sampleGenerator';

interface IntakeWorkspaceProps {
  onOpenDocument: (documentId: string) => void;
  onRefreshCounts: () => void;
}

const DEFAULT_STEPS: WorkflowNodeStep[] = [
  { node: 'intake_gate', label: 'Intake & Magic-Byte Gate', status: 'pending' },
  { node: 'preprocess_vision', label: 'Vision Quality & Deskew Gate', status: 'pending' },
  { node: 'classify_document', label: 'Document Classification', status: 'pending' },
  { node: 'extract_fields_vlm', label: 'Gemini VLM OCR & Table Extraction', status: 'pending' },
  { node: 'normalize_decimal', label: 'Decimal & Pattern Normalisation', status: 'pending' },
  { node: 'validate_rules', label: 'Rules Engine & Core Master Check', status: 'pending' },
  { node: 'route_decision', label: 'Policy & Confidence Router', status: 'pending' },
  { node: 'langgraph_ai_draft', label: 'LangGraph AI Correspondence Draft', status: 'pending' },
  { node: 'outbox_publish', label: 'Transactional Outbox → Core Banking', status: 'pending' },
];

export function IntakeWorkspace({ onOpenDocument, onRefreshCounts }: IntakeWorkspaceProps) {
  const { apiFetch } = useAuth();
  const [isDragging, setIsDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeFileName, setActiveFileName] = useState<string | null>(null);
  const [trace, setTrace] = useState<WorkflowNodeStep[]>(DEFAULT_STEPS);
  const [completedDoc, setCompletedDoc] = useState<{
    documentId: string;
    docType: string;
    status: string;
    decision: string;
    processingMs: number;
  } | null>(null);

  // Camera capture modal state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
    setCameraError(null);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const openCamera = async () => {
    setCameraError(null);
    setCameraOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err: any) {
      setCameraError(err?.message || 'Camera access unavailable. Check browser permissions or upload an image file.');
    }
  };

  const captureCameraFrame = async () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    stopCamera();
    if (blob) {
      const file = new File([blob], `mobile_capture_${Date.now()}.jpg`, { type: 'image/jpeg' });
      await processFiles([file]);
    }
  };

  const processFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    setCompletedDoc(null);
    setProcessing(true);
    setActiveFileName(files.length === 1 ? files[0].name : `${files.length} documents in batch`);
    setTrace(DEFAULT_STEPS.map((s) => ({ ...s, status: 'pending', summary: undefined, durationMs: undefined })));

    const correlationId = `corr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const sse = new EventSource(`/v1/workflow/stream/${correlationId}`);

    sse.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (Array.isArray(data.trace)) {
          setTrace(data.trace);
        }
      } catch {
        // ignore ping
      }
    };

    try {
      const formData = new FormData();
      formData.append('correlationId', correlationId);
      for (const f of files) {
        formData.append('files', f);
      }

      const res = await apiFetch('/v1/documents', {
        method: 'POST',
        body: formData,
      });

      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.error || 'Document ingestion failed');
      }

      const first = body.documents?.[0];
      if (first) {
        if (Array.isArray(first.workflowTrace)) {
          setTrace(first.workflowTrace);
        }
        setCompletedDoc({
          documentId: first.documentId,
          docType: first.docType,
          status: first.status,
          decision: first.decision,
          processingMs: first.processingMs,
        });
      }
      onRefreshCounts();
    } catch (err: any) {
      setError(err?.message || 'Pipeline execution failed');
    } finally {
      sse.close();
      setProcessing(false);
    }
  };

  const handleRunPreset = async (preset: SamplePreset) => {
    if (processing) return;
    try {
      const pngFile = await renderPresetToPngFile(preset);
      await processFiles([pngFile]);
    } catch (err: any) {
      setError(err?.message || 'Failed to render synthetic document');
    }
  };

  return (
    <div className="space-y-6">
      {/* Main 2-column split: Intake dropzone on left, Live LangGraph Pipeline on right */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Left: Upload & Mobile Capture */}
        <div className="xl:col-span-5 flex flex-col gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-6 flex-1 flex flex-col">
            <div className="mb-4">
              <h2 className="text-base font-semibold text-slate-900">Document Intake & Capture</h2>
              <p className="text-sm text-slate-500 mt-1">
                Upload cheques, bank statements (PDF or scanned), PAN cards, utility bills, or commercial invoices.
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = Array.from(e.dataTransfer.files || []);
                if (dropped.length) processFiles(dropped);
              }}
              onClick={() => !processing && fileInputRef.current?.click()}
              className={`flex-1 min-h-[220px] border-2 border-dashed rounded-lg p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-slate-900 bg-slate-50'
                  : 'border-slate-300 hover:border-slate-500 bg-slate-50/50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,.pdf,image/*,application/pdf"
                className="hidden"
                onChange={(e) => {
                  const selected = Array.from(e.target.files || []);
                  if (selected.length) processFiles(selected);
                  e.target.value = '';
                }}
              />
              <div className="w-11 h-11 rounded-lg bg-slate-900 text-white flex items-center justify-center mb-3">
                {processing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
              </div>
              <p className="text-sm font-semibold text-slate-900">
                {processing ? `Processing ${activeFileName}…` : 'Drop financial files here or click to browse'}
              </p>
              <p className="text-xs text-slate-500 mt-1.5">
                JPG, PNG, WebP, PDF · Max 20 MB · Magic-byte verified · SHA-256 deduplicated
              </p>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2"
              >
                <FileText className="w-3.5 h-3.5" />
                Select Files / PDF
              </button>
              <button
                type="button"
                disabled={processing}
                onClick={openCamera}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2"
              >
                <Camera className="w-3.5 h-3.5" />
                Mobile / Camera Capture
              </button>
            </div>

            {error && (
              <div className="mt-4 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {completedDoc && (
              <div className="mt-4 p-4 rounded-md bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-xs text-slate-500 flex items-center gap-2">
                    <span className="font-mono">{completedDoc.documentId}</span>
                    <span>·</span>
                    <span>{completedDoc.docType}</span>
                    <span>·</span>
                    <span className="font-mono tabular-nums">{(completedDoc.processingMs / 1000).toFixed(2)}s</span>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    Decision:{' '}
                    <span
                      className={
                        completedDoc.status === 'POSTED' || completedDoc.decision === 'AUTO_APPROVE'
                          ? 'text-emerald-700'
                          : completedDoc.decision === 'REJECT'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }
                    >
                      {completedDoc.status}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDocument(completedDoc.documentId)}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  Inspect Result
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: Real-Time LangGraph Stateful Workflow Visualizer */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">LangGraph Stateful Workflow Execution</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time Server-Sent Events trace across VLM extraction, Decimal rules, AI drafting & Core Banking outbox
              </p>
            </div>
            {activeFileName && (
              <span className="text-xs font-mono text-slate-600 truncate max-w-[220px]">{activeFileName}</span>
            )}
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {trace.map((step, idx) => (
              <div key={step.node} className="py-2.5 flex items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 shrink-0">
                    {step.status === 'completed' && <CheckCircle2 className="w-4 h-4 text-emerald-700" />}
                    {step.status === 'running' && <Loader2 className="w-4 h-4 text-blue-700 animate-spin" />}
                    {step.status === 'failed' && <XCircle className="w-4 h-4 text-red-700" />}
                    {step.status === 'skipped' && <AlertTriangle className="w-4 h-4 text-amber-600" />}
                    {step.status === 'pending' && (
                      <span className="w-4 h-4 rounded-full border border-slate-300 inline-flex items-center justify-center text-[10px] font-mono text-slate-400">
                        {idx + 1}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-medium text-slate-900">{step.label}</span>
                      <span className="text-slate-300">/</span>
                      <span className="text-xs font-mono text-slate-500">{step.node}</span>
                    </div>
                    {step.summary && (
                      <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{step.summary}</p>
                    )}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <span
                    className={`text-xs font-medium ${
                      step.status === 'completed'
                        ? 'text-emerald-700'
                        : step.status === 'running'
                          ? 'text-blue-700'
                          : step.status === 'failed'
                            ? 'text-red-700'
                            : step.status === 'skipped'
                              ? 'text-amber-700'
                              : 'text-slate-400'
                    }`}
                  >
                    {step.status === 'completed'
                      ? 'Completed'
                      : step.status === 'running'
                        ? 'Running'
                        : step.status === 'failed'
                          ? 'Failed'
                          : step.status === 'skipped'
                            ? 'Skipped'
                            : 'Queued'}
                  </span>
                  {step.durationMs !== undefined && step.durationMs > 0 && (
                    <div className="text-[11px] font-mono tabular-nums text-slate-400">{step.durationMs} ms</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Synthetic Test Instruments Strip (Case Study Scenarios) */}
      <div className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Live End-to-End Test Scenarios (Synthetic Meridian Bank Instruments)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Renders a high-resolution PNG instrument client-side and executes the full live Gemini VLM + LangGraph + PostgreSQL pipeline.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {SAMPLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={processing}
              onClick={() => handleRunPreset(preset)}
              className="text-left p-4 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50/70 disabled:opacity-50 transition-colors flex flex-col justify-between gap-3"
            >
              <div>
                <div className="text-sm font-semibold text-slate-900">{preset.title}</div>
                <div className="text-xs text-slate-600 mt-1">{preset.subtitle}</div>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                <span className="font-mono text-slate-500">{preset.expectedOutcome}</span>
                <span className="font-medium text-slate-900 inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                  <Play className="w-3 h-3" /> Run Live
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Camera Capture Modal */}
      {cameraOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Mobile / Camera Document Capture</h3>
              <button
                type="button"
                onClick={stopCamera}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded"
                aria-label="Close camera"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5">
              {cameraError ? (
                <div className="p-4 rounded-md bg-red-50 border border-red-200 text-sm text-red-700">
                  {cameraError}
                </div>
              ) : (
                <div className="relative bg-slate-900 rounded-lg overflow-hidden aspect-video">
                  <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                  <div className="absolute inset-6 border-2 border-dashed border-white/60 rounded pointer-events-none" />
                </div>
              )}
              <div className="mt-4 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                {!cameraError && (
                  <button
                    type="button"
                    onClick={captureCameraFrame}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 inline-flex items-center gap-2"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Capture & Extract Now
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
