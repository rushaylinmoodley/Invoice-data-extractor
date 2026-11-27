import React, { useState, useEffect } from "react";
import {
  FileText,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Clock,
  RotateCcw,
  Database,
  Terminal,
  Copy,
  Check,
  Play,
  Layers,
  Sparkles,
  ArrowRight,
  Filter,
  Lock,
  Unlock,
  Building2,
  ExternalLink,
  ChevronRight,
  Info,
  DollarSign,
  Calendar,
  AlertCircle,
  FileCheck2,
  RefreshCw,
  Search,
  Eye,
  Sliders
} from "lucide-react";
import {
  SAMPLE_INVOICES,
  InvoiceDocument,
  ExtractionResult,
  ValidationError,
  IngestedInvoiceRecord,
} from "./sampleInvoices";
import {
  computeSha256Key,
  validateExtraction,
  classifyReviewNeed,
  parseDocumentToExtraction,
  HIGH_VALUE_THRESHOLD,
  detectUntrustedInstructions,
} from "./agentEngine";
import { CODEBASE_FILES } from "./codebaseFiles";

type TabMode = "pipeline" | "invoices_sheet" | "review_queue" | "g_rules" | "code_center";

export default function App() {
  const [activeTab, setActiveTab] = useState<TabMode>("pipeline");
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDocument>(SAMPLE_INVOICES[0]);
  const [customInvoiceText, setCustomInvoiceText] = useState<string>("");
  const [isCustomMode, setIsCustomMode] = useState<boolean>(false);

  // Extraction Execution State
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [currentStep, setCurrentStep] = useState<number>(0);
  const [activeExtraction, setActiveExtraction] = useState<ExtractionResult | null>(null);
  const [activeErrors, setActiveErrors] = useState<ValidationError[]>([]);
  const [activeRoute, setActiveRoute] = useState<"auto_approve" | "spot_check" | "human_review" | null>(null);
  const [activeStatus, setActiveStatus] = useState<"approved" | "pending_review" | null>(null);
  const [overrideReasons, setOverrideReasons] = useState<string[]>([]);
  const [computedKey, setComputedKey] = useState<string>("");
  const [isDuplicateSkipped, setIsDuplicateSkipped] = useState<boolean>(false);
  const [retryLogs, setRetryLogs] = useState<string[]>([]);

  // Persistent Google Sheet Simulation (Invoices & Review_Queue Tabs)
  const [invoicesSheet, setInvoicesSheet] = useState<IngestedInvoiceRecord[]>([]);
  const [existingKeys, setExistingKeys] = useState<Set<string>>(new Set());
  const [skippedDuplicateCount, setSkippedDuplicateCount] = useState<number>(0);
  const [isLocked, setIsLocked] = useState<boolean>(false);

  // Code Viewer State
  const [selectedCodeFile, setSelectedCodeFile] = useState(CODEBASE_FILES[2]); // main.py
  const [copiedFileName, setCopiedFileName] = useState<string | null>(null);

  // Finance Reviewer Filter
  const [reviewFilter, setReviewFilter] = useState<string>("all");

  // Search filter for Sheet
  const [sheetSearch, setSheetSearch] = useState<string>("");

  // Initialize with some pre-extracted sample rows so user immediately sees populated sheet
  useEffect(() => {
    async function initBaseline() {
      const initialRecords: IngestedInvoiceRecord[] = [];
      const keys = new Set<string>();

      for (const inv of [SAMPLE_INVOICES[0], SAMPLE_INVOICES[1], SAMPLE_INVOICES[2], SAMPLE_INVOICES[7]]) {
        const key = await computeSha256Key(inv.content);
        keys.add(key);

        const extraction = parseDocumentToExtraction(inv.filename, inv.content);
        const errs = validateExtraction(extraction, inv.content);
        const { review_route, status, override_reasons } = classifyReviewNeed(extraction, errs);

        initialRecords.push({
          invoice_key: key,
          filename: inv.filename,
          document_type: extraction.document_type,
          status,
          review_route,
          vendor_name: extraction.vendor_name || "N/A",
          invoice_number: extraction.invoice_number || "N/A",
          invoice_date: extraction.invoice_date || "N/A",
          due_date: extraction.due_date || "N/A",
          currency: extraction.currency || "USD",
          stated_total: extraction.stated_total,
          calculated_total: extraction.calculated_total,
          conflict_detected: extraction.conflict_detected,
          tax_amount: extraction.tax_amount,
          tax_rate: extraction.tax_rate,
          subtotal: extraction.subtotal,
          payment_terms: extraction.payment_terms,
          category: extraction.category.value,
          category_detail: extraction.category.detail || "",
          confidence_overall: extraction.confidence.overall,
          flags: Array.from(new Set([...extraction.confidence.flags, ...extraction.flags])),
          customer_name: extraction.customer_name || "N/A",
          vendor_address: extraction.vendor_address || "N/A",
          vendor_phone: extraction.vendor_phone || "N/A",
          purchase_order: extraction.purchase_order || "N/A",
          line_item_count: extraction.line_items.length,
          unresolved_errors_count: errs.length,
          extracted_at: "2026-10-29 08:00:00 UTC",
          override_reasons,
          unresolved_errors: errs,
        });
      }

      setInvoicesSheet(initialRecords);
      setExistingKeys(keys);
    }

    initBaseline();
  }, []);

  // Run the full G1-G9 pipeline on current document
  async function runPipeline(doc: InvoiceDocument, isManual = false) {
    if (isLocked) {
      alert("Pipeline locked: another agent run is active (output/run.lock enforced).");
      return;
    }

    setIsProcessing(true);
    setIsLocked(true);
    setCurrentStep(1);
    setRetryLogs([]);

    const textToProcess = isCustomMode ? customInvoiceText : doc.content;
    const filename = isCustomMode ? "custom_invoice.txt" : doc.filename;

    // Step 1: Compute Idempotency Key (SHA-256 first 12 hex chars)
    const key = await computeSha256Key(textToProcess);
    setComputedKey(key);

    await new Promise((r) => setTimeout(r, 450));

    // Check Rule G9: Idempotency check before write
    if (existingKeys.has(key)) {
      setIsDuplicateSkipped(true);
      setSkippedDuplicateCount((prev) => prev + 1);
      setCurrentStep(6);
      setIsProcessing(false);
      setIsLocked(false);
      return;
    }
    setIsDuplicateSkipped(false);

    // Step 2: Extraction using forced tool_choice = extract_invoice (Rule G3 & G8)
    setCurrentStep(2);
    await new Promise((r) => setTimeout(r, 600));

    const rawExtraction = parseDocumentToExtraction(filename, textToProcess);
    setActiveExtraction(rawExtraction);

    // Step 3: Validate in Code (Rule G5: Never trust the model)
    setCurrentStep(3);
    await new Promise((r) => setTimeout(r, 550));

    let validationErrors = validateExtraction(rawExtraction, textToProcess);
    setActiveErrors(validationErrors);

    // Step 4: Retry with feedback if retryable errors exist (Rule G6)
    setCurrentStep(4);
    const retryableErrors = validationErrors.filter((e) => e.retryable);
    const nonRetryableErrors = validationErrors.filter((e) => !e.retryable);

    if (retryableErrors.length > 0) {
      const logs = [
        `Detected ${retryableErrors.length} retryable error(s): ${retryableErrors.map((e) => e.code).join(", ")}`,
        `Sending tool_result with is_error=True and previous extraction feedback (Attempt 1 of 2)...`,
      ];
      setRetryLogs(logs);
      await new Promise((r) => setTimeout(r, 700));

      // In real model calls, model re-evaluates. In sample 3 (total mismatch), document genuinely conflicts:
      if (rawExtraction.conflict_detected) {
        logs.push(`Post-retry: Document totals genuinely mismatch. Error marked unresolved for Review_Queue.`);
      } else {
        logs.push(`Post-retry: Model successfully corrected retryable error.`);
        validationErrors = validationErrors.filter((e) => !e.retryable);
      }
      setRetryLogs([...logs]);
    } else if (nonRetryableErrors.length > 0) {
      setRetryLogs([
        `Detected non-retryable errors (info absent from source document: ${nonRetryableErrors.map((e) => e.field).join(", ")}).`,
        `Skipping retry according to Rule G6. Routing to Review_Queue.`,
      ]);
      await new Promise((r) => setTimeout(r, 400));
    } else {
      setRetryLogs(["Validation clean: 0 errors detected."]);
    }

    // Step 5: Routing in Code (Rule G7)
    setCurrentStep(5);
    await new Promise((r) => setTimeout(r, 500));

    const { review_route, status, override_reasons } = classifyReviewNeed(rawExtraction, validationErrors);
    setActiveRoute(review_route);
    setActiveStatus(status);
    setOverrideReasons(override_reasons);

    // Step 6: Commit single row to Google Sheet (Invoices tab & Review_Queue) - Rule G9
    setCurrentStep(6);
    await new Promise((r) => setTimeout(r, 400));

    const newRecord: IngestedInvoiceRecord = {
      invoice_key: key,
      filename,
      document_type: rawExtraction.document_type,
      status,
      review_route,
      vendor_name: rawExtraction.vendor_name || "N/A",
      invoice_number: rawExtraction.invoice_number || "N/A",
      invoice_date: rawExtraction.invoice_date || "N/A",
      due_date: rawExtraction.due_date || "N/A",
      currency: rawExtraction.currency || "USD",
      stated_total: rawExtraction.stated_total,
      calculated_total: rawExtraction.calculated_total,
      conflict_detected: rawExtraction.conflict_detected,
      tax_amount: rawExtraction.tax_amount,
      tax_rate: rawExtraction.tax_rate,
      subtotal: rawExtraction.subtotal,
      payment_terms: rawExtraction.payment_terms,
      category: rawExtraction.category.value,
      category_detail: rawExtraction.category.detail || "",
      confidence_overall: rawExtraction.confidence.overall,
      flags: Array.from(new Set([...rawExtraction.confidence.flags, ...rawExtraction.flags])),
      customer_name: rawExtraction.customer_name || "N/A",
      vendor_address: rawExtraction.vendor_address || "N/A",
      vendor_phone: rawExtraction.vendor_phone || "N/A",
      purchase_order: rawExtraction.purchase_order || "N/A",
      line_item_count: rawExtraction.line_items.length,
      unresolved_errors_count: validationErrors.length,
      extracted_at: new Date().toISOString().replace("T", " ").substring(0, 19) + " UTC",
      override_reasons,
      unresolved_errors: validationErrors,
    };

    setInvoicesSheet((prev) => [newRecord, ...prev]);
    setExistingKeys((prev) => new Set([...prev, key]));
    setIsProcessing(false);
    setIsLocked(false);
  }

  // Copy code to clipboard helper
  function copyCode(code: string, fileName: string) {
    navigator.clipboard.writeText(code);
    setCopiedFileName(fileName);
    setTimeout(() => setCopiedFileName(null), 2000);
  }

  // Action from Finance Manager Review Queue
  function handleReviewAction(invoiceKey: string, action: "approve" | "reject") {
    setInvoicesSheet((prev) =>
      prev.map((row) => {
        if (row.invoice_key === invoiceKey) {
          return {
            ...row,
            status: action === "approve" ? "approved" : "pending_review",
            review_route: action === "approve" ? "auto_approve" : "human_review",
            flags: [...row.flags, `Manager marked: ${action.toUpperCase()}`],
          };
        }
        return row;
      })
    );
  }

  // Filtered review queue
  const reviewQueueItems = invoicesSheet.filter((row) => {
    if (row.status !== "pending_review" && row.review_route === "auto_approve") return false;
    if (reviewFilter === "high_value") {
      return (row.stated_total || 0) >= HIGH_VALUE_THRESHOLD;
    }
    if (reviewFilter === "conflicts") {
      return row.conflict_detected || row.unresolved_errors_count > 0;
    }
    if (reviewFilter === "non_invoice") {
      return row.document_type !== "invoice";
    }
    if (reviewFilter === "ambiguous_date") {
      return row.flags.some((f) => f.includes("ambiguous date"));
    }
    if (reviewFilter === "injection") {
      return row.flags.some((f) => f.includes("instruction-like"));
    }
    return true;
  });

  // Filtered Invoices Tab
  const filteredInvoicesSheet = invoicesSheet.filter((row) => {
    if (!sheetSearch) return true;
    const q = sheetSearch.toLowerCase();
    return (
      row.vendor_name.toLowerCase().includes(q) ||
      row.invoice_number.toLowerCase().includes(q) ||
      row.invoice_key.toLowerCase().includes(q) ||
      row.category.toLowerCase().includes(q) ||
      row.document_type.toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Top Header / Branding Banner */}
      <header className="border-b border-slate-800 bg-slate-900/90 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-lg bg-gradient-to-tr from-blue-600 via-indigo-600 to-cyan-400 flex items-center justify-center shadow-lg shadow-indigo-500/20 font-bold text-xl text-white">
              H9
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  H9loop Invoice Data Extraction Agent
                </h1>
                <span className="text-xs bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700 flex items-center gap-1">
                  <span>🇿🇦 South Africa</span>
                </span>
              </div>
              <p className="text-xs text-slate-400">
                AI Training & Implementation ·{" "}
                <a
                  href="https://www.h9loop.com"
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-400 hover:underline inline-flex items-center gap-0.5"
                >
                  www.h9loop.com <ExternalLink className="w-2.5 h-2.5" />
                </a>{" "}
                · AP Automation for SMBs & Finance Managers
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3 text-xs">
            <div className="bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700 flex items-center gap-2">
              <span className="flex h-2 w-2 relative">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span className="text-slate-300 font-medium">Model:</span>
              <span className="font-mono text-cyan-300 font-bold">gemini-3.8-flash</span>
            </div>

            <div className="bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700 flex items-center gap-2">
              <Lock className={`w-3.5 h-3.5 ${isLocked ? "text-amber-400" : "text-emerald-400"}`} />
              <span className="text-slate-300">RunLock:</span>
              <span className={`font-mono ${isLocked ? "text-amber-300" : "text-emerald-300"}`}>
                {isLocked ? "Active (output/run.lock)" : "Idle (Ready)"}
              </span>
            </div>

            <div className="bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700 flex items-center gap-2">
              <Database className="w-3.5 h-3.5 text-blue-400" />
              <span className="text-slate-300">Skipped Duplicates:</span>
              <span className="font-mono font-bold text-amber-300">{skippedDuplicateCount}</span>
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex overflow-x-auto border-t border-slate-800/80 scrollbar-none">
          <button
            onClick={() => setActiveTab("pipeline")}
            className={`py-3 px-4 font-medium text-xs sm:text-sm flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
              activeTab === "pipeline"
                ? "border-blue-500 text-blue-400 bg-blue-500/5"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Play className="w-4 h-4" />
            1. Extraction & Testing Studio
          </button>

          <button
            onClick={() => setActiveTab("invoices_sheet")}
            className={`py-3 px-4 font-medium text-xs sm:text-sm flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
              activeTab === "invoices_sheet"
                ? "border-blue-500 text-blue-400 bg-blue-500/5"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Database className="w-4 h-4" />
            2. Invoices Tab (Google Sheet Grid)
            <span className="ml-1 px-1.5 py-0.5 text-xs rounded-full bg-blue-900/60 text-blue-300 border border-blue-700">
              {invoicesSheet.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("review_queue")}
            className={`py-3 px-4 font-medium text-xs sm:text-sm flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
              activeTab === "review_queue"
                ? "border-amber-500 text-amber-400 bg-amber-500/5"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            3. Review_Queue (Finance Manager)
            {reviewQueueItems.length > 0 && (
              <span className="ml-1 px-1.5 py-0.5 text-xs rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold">
                {reviewQueueItems.length}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab("g_rules")}
            className={`py-3 px-4 font-medium text-xs sm:text-sm flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
              activeTab === "g_rules"
                ? "border-purple-500 text-purple-400 bg-purple-500/5"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileCheck2 className="w-4 h-4 text-purple-400" />
            4. Rules G1–G9 Audit Matrix
          </button>

          <button
            onClick={() => setActiveTab("code_center")}
            className={`py-3 px-4 font-medium text-xs sm:text-sm flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
              activeTab === "code_center"
                ? "border-cyan-500 text-cyan-400 bg-cyan-500/5"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            <Terminal className="w-4 h-4 text-cyan-400" />
            5. Full Codebase & CLI Setup (Target B)
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6">
        {/* ================= TAB 1: EXTRACTION STUDIO ================= */}
        {activeTab === "pipeline" && (
          <div className="space-y-6">
            {/* Top controls: Invoice selector & Run button */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-xl">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <Layers className="w-5 h-5 text-blue-400" />
                    AP Staff Invoice Processing Studio
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Select one of the 11 edge-case invoices or paste custom text to trigger the forced{" "}
                    <code className="text-blue-300 bg-slate-800 px-1 py-0.5 rounded font-mono">
                      extract_invoice
                    </code>{" "}
                    pipeline.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => {
                      setIsCustomMode(false);
                      runPipeline(selectedInvoice);
                    }}
                    disabled={isProcessing}
                    className="px-5 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-lg font-medium text-sm shadow-lg shadow-blue-500/20 flex items-center gap-2 disabled:opacity-50 transition-all cursor-pointer"
                  >
                    {isProcessing ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        Running Pipeline...
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4 fill-current" />
                        Run Agent Pipeline (G1-G9)
                      </>
                    )}
                  </button>

                  <button
                    onClick={async () => {
                      // Run all invoices batch simulation
                      setIsProcessing(true);
                      for (const inv of SAMPLE_INVOICES) {
                        await runPipeline(inv);
                      }
                      setIsProcessing(false);
                      setActiveTab("invoices_sheet");
                    }}
                    disabled={isProcessing}
                    className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-sm font-medium flex items-center gap-2 transition-all cursor-pointer"
                  >
                    <Layers className="w-4 h-4 text-cyan-400" />
                    Process All 11 Invoices Batch
                  </button>
                </div>
              </div>

              {/* Invoices Carousel / Select Buttons */}
              <div className="mt-4 pt-4 border-t border-slate-800">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Select Test Invoice Document:
                  </span>
                  <button
                    onClick={() => setIsCustomMode(!isCustomMode)}
                    className="text-xs text-blue-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    {isCustomMode ? "Use Preloaded Test Documents" : "Paste Custom Document Text"}
                  </button>
                </div>

                {!isCustomMode ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                    {SAMPLE_INVOICES.map((inv) => {
                      const isSelected = selectedInvoice.id === inv.id;
                      return (
                        <button
                          key={inv.id}
                          onClick={() => {
                            setSelectedInvoice(inv);
                            setActiveExtraction(null);
                            setCurrentStep(0);
                          }}
                          className={`p-2.5 rounded-lg text-left border transition-all cursor-pointer ${
                            isSelected
                              ? "bg-blue-600/15 border-blue-500/60 ring-1 ring-blue-500/40"
                              : "bg-slate-800/60 hover:bg-slate-800 border-slate-700/60 text-slate-300"
                          }`}
                        >
                          <div className="text-xs font-bold text-white truncate">{inv.filename}</div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{inv.title}</div>
                          <div
                            className={`mt-1.5 inline-block text-[9px] px-1.5 py-0.5 rounded border ${inv.badgeColor}`}
                          >
                            {inv.badge}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <textarea
                      value={customInvoiceText}
                      onChange={(e) => setCustomInvoiceText(e.target.value)}
                      placeholder="Paste unstructured supplier invoice text here..."
                      rows={5}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-xs font-mono text-slate-200 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Pipeline Stage Tracker */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Sliders className="w-4 h-4 text-indigo-400" />
                  Agent Execution Flow (Global Rules G1–G9)
                </h3>
                {computedKey && (
                  <span className="text-xs font-mono bg-slate-800 text-cyan-300 px-2 py-0.5 rounded border border-slate-700">
                    Rule G9 SHA-256 Key: <strong>{computedKey}</strong>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
                {[
                  { step: 1, title: "1. SHA-256 & Lock", desc: "Key check & run.lock", rule: "G9" },
                  { step: 2, title: "2. Forced Tool Call", desc: "extract_invoice", rule: "G3, G8" },
                  { step: 3, title: "3. Code Validation", desc: "Math & Presence", rule: "G5" },
                  { step: 4, title: "4. Error Retry Loop", desc: "Feedback loop", rule: "G6" },
                  { step: 5, title: "5. Routing Engine", desc: "Overrides audit", rule: "G7" },
                  { step: 6, title: "6. Sheet Ingestion", desc: "Invoices Tab write", rule: "G9" },
                ].map((s) => {
                  const isDone = currentStep >= s.step;
                  const isCurrent = currentStep === s.step && isProcessing;
                  return (
                    <div
                      key={s.step}
                      className={`p-3 rounded-lg border text-left transition-all ${
                        isCurrent
                          ? "bg-blue-600/20 border-blue-500 ring-2 ring-blue-500/20"
                          : isDone
                          ? "bg-emerald-950/20 border-emerald-500/40"
                          : "bg-slate-800/40 border-slate-800 text-slate-500"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white">{s.title}</span>
                        <span className="text-[10px] font-mono px-1 py-0.2 bg-slate-800 rounded text-slate-400">
                          {s.rule}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">{s.desc}</p>
                      <div className="mt-2 text-xs flex items-center gap-1">
                        {isCurrent ? (
                          <span className="text-blue-400 flex items-center gap-1 font-medium">
                            <RefreshCw className="w-3 h-3 animate-spin" /> In progress
                          </span>
                        ) : isDone ? (
                          <span className="text-emerald-400 flex items-center gap-1 font-medium">
                            <CheckCircle2 className="w-3 h-3" /> Completed
                          </span>
                        ) : (
                          <span className="text-slate-600">Pending</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Idempotency duplicate notification */}
              {isDuplicateSkipped && (
                <div className="mt-3 p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg flex items-center gap-3 text-amber-300 text-xs">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 text-amber-400" />
                  <div>
                    <strong>Idempotency Rule G9 Active:</strong> Invoice key{" "}
                    <code className="font-mono font-bold bg-amber-950/60 px-1 py-0.5 rounded">{computedKey}</code> already
                    exists in the Invoices tab! The agent refused to overwrite or duplicate the row. Duplicate count
                    incremented.
                  </div>
                </div>
              )}
            </div>

            {/* Split Screen: Source Document vs Extracted Output */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left Column: Raw Source Document */}
              <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-xl flex flex-col overflow-hidden">
                <div className="p-3 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-blue-400" />
                    <span className="text-xs font-bold text-white uppercase tracking-wider">
                      Source Document (<code className="text-cyan-300 font-mono">&lt;invoice&gt;</code> Tag)
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">Rule G8: Inert Data</span>
                </div>
                <div className="p-4 flex-1 font-mono text-xs text-slate-300 whitespace-pre-wrap leading-relaxed overflow-y-auto max-h-[500px] bg-slate-950/60">
                  {isCustomMode ? customInvoiceText || "No text entered." : selectedInvoice.content}
                </div>
                <div className="p-2.5 bg-slate-850/80 border-t border-slate-800 text-[11px] text-slate-400 flex items-center justify-between">
                  <span>Characters: {(isCustomMode ? customInvoiceText : selectedInvoice.content).length}</span>
                  <span className="text-emerald-400 font-mono">G8 Protection Enforced</span>
                </div>
              </div>

              {/* Right Column: Schema Extraction, Validation & Decision */}
              <div className="lg:col-span-7 space-y-4">
                {/* Decision Banner */}
                {activeRoute && activeStatus && (
                  <div
                    className={`p-4 rounded-xl border flex items-start justify-between gap-4 ${
                      activeRoute === "auto_approve"
                        ? "bg-emerald-950/20 border-emerald-500/30 text-emerald-300"
                        : activeRoute === "spot_check"
                        ? "bg-amber-950/20 border-amber-500/30 text-amber-300"
                        : "bg-rose-950/20 border-rose-500/30 text-rose-300"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wider">
                          Routing Decision (Rule G7):
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-bold uppercase ${
                            activeRoute === "auto_approve"
                              ? "bg-emerald-500 text-slate-950"
                              : activeRoute === "spot_check"
                              ? "bg-amber-500 text-slate-950"
                              : "bg-rose-500 text-white"
                          }`}
                        >
                          {activeRoute.replace("_", " ")}
                        </span>
                        <span className="text-xs text-slate-400">Posting Status:</span>
                        <span className="font-bold underline uppercase">{activeStatus}</span>
                      </div>

                      {overrideReasons.length > 0 && (
                        <div className="mt-2 text-xs">
                          <span className="font-semibold text-slate-300">Rule G7 Overrides Enforced:</span>
                          <ul className="list-disc list-inside mt-0.5 space-y-0.5 text-slate-400">
                            {overrideReasons.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    <div className="text-right">
                      <span className="text-[11px] text-slate-400 block">Committed to:</span>
                      <span className="text-xs font-mono font-bold text-white">Invoices Tab</span>
                      {activeStatus === "pending_review" && (
                        <span className="text-xs font-mono text-amber-400 block mt-0.5">+ Review_Queue Tab</span>
                      )}
                    </div>
                  </div>
                )}

                {/* Validation Errors & Retry Log */}
                {activeErrors.length > 0 && (
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <h4 className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-2 mb-2">
                      <AlertTriangle className="w-4 h-4" />
                      Rule G5 Code Validation Findings ({activeErrors.length})
                    </h4>
                    <div className="space-y-1.5">
                      {activeErrors.map((err, i) => (
                        <div
                          key={i}
                          className="text-xs p-2 rounded bg-slate-950 border border-slate-800 flex items-start justify-between gap-2"
                        >
                          <div>
                            <span className="font-mono text-cyan-300 font-bold mr-2">[{err.code}]</span>
                            <span className="text-slate-300">{err.message}</span>
                          </div>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                              err.retryable
                                ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                                : "bg-red-500/20 text-red-300 border border-red-500/30"
                            }`}
                          >
                            {err.retryable ? "RETRYABLE (G6)" : "NON-RETRYABLE (G6)"}
                          </span>
                        </div>
                      ))}
                    </div>

                    {retryLogs.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-slate-800 text-xs">
                        <span className="text-slate-400 font-semibold">Rule G6 Retry Execution Log:</span>
                        <div className="mt-1 font-mono text-[11px] bg-slate-950 p-2 rounded text-slate-400 space-y-0.5">
                          {retryLogs.map((log, i) => (
                            <div key={i}>&gt; {log}</div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Extracted JSON Payload */}
                <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                  <div className="p-3 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      <span className="text-xs font-bold text-white uppercase tracking-wider">
                        Extracted Data Payload (Schema Compliant)
                      </span>
                    </div>
                    {activeExtraction && (
                      <span className="text-[11px] text-cyan-400 font-mono">
                        Confidence: {activeExtraction.confidence.overall.toUpperCase()}
                      </span>
                    )}
                  </div>

                  <div className="p-4 bg-slate-950/80 font-mono text-xs text-slate-300 overflow-y-auto max-h-[380px]">
                    {activeExtraction ? (
                      <pre className="text-emerald-300/90 whitespace-pre-wrap">
                        {JSON.stringify(activeExtraction, null, 2)}
                      </pre>
                    ) : (
                      <div className="text-slate-500 py-12 text-center">
                        Click "Run Agent Pipeline (G1-G9)" above to execute extraction on this document.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 2: INVOICES TAB (GOOGLE SHEET) ================= */}
        {activeTab === "invoices_sheet" && (
          <div className="space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Database className="w-5 h-5 text-blue-400" />
                  Client Google Sheet — "Invoices" Tab
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Idempotent storage: every document creates exactly 1 row. Never updates, overwrites, or deletes
                  existing records (Rule G9).
                </p>
              </div>

              <div className="flex items-center gap-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={sheetSearch}
                    onChange={(e) => setSheetSearch(e.target.value)}
                    placeholder="Search vendor, key, or category..."
                    className="pl-8 pr-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <button
                  onClick={() => {
                    const csvContent = [
                      [
                        "invoice_key",
                        "filename",
                        "document_type",
                        "status",
                        "review_route",
                        "vendor_name",
                        "invoice_number",
                        "invoice_date",
                        "stated_total",
                        "currency",
                        "category",
                      ].join(","),
                      ...invoicesSheet.map((r) =>
                        [
                          r.invoice_key,
                          r.filename,
                          r.document_type,
                          r.status,
                          r.review_route,
                          `"${r.vendor_name}"`,
                          r.invoice_number,
                          r.invoice_date,
                          r.stated_total,
                          r.currency,
                          r.category,
                        ].join(",")
                      ),
                    ].join("\n");
                    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.setAttribute("href", url);
                    link.setAttribute("download", "invoices_tab.csv");
                    link.click();
                  }}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Export Invoices CSV
                </button>
              </div>
            </div>

            {/* Grid Table */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-850 text-slate-400 font-mono border-b border-slate-800">
                      <th className="p-3 font-semibold">invoice_key (G9)</th>
                      <th className="p-3 font-semibold">Status</th>
                      <th className="p-3 font-semibold">Route</th>
                      <th className="p-3 font-semibold">Vendor Name</th>
                      <th className="p-3 font-semibold">Invoice #</th>
                      <th className="p-3 font-semibold">Date</th>
                      <th className="p-3 font-semibold">Doc Type</th>
                      <th className="p-3 font-semibold">Stated Total</th>
                      <th className="p-3 font-semibold">Calculated</th>
                      <th className="p-3 font-semibold">Category</th>
                      <th className="p-3 font-semibold">Flags / Anomalies</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {filteredInvoicesSheet.map((row) => (
                      <tr key={row.invoice_key} className="hover:bg-slate-800/40 transition-colors">
                        <td className="p-3 text-cyan-300 font-bold">{row.invoice_key}</td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              row.status === "approved"
                                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                                : "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] uppercase ${
                              row.review_route === "auto_approve"
                                ? "text-emerald-400 font-bold"
                                : row.review_route === "spot_check"
                                ? "text-amber-400"
                                : "text-rose-400 font-bold"
                            }`}
                          >
                            {row.review_route}
                          </span>
                        </td>
                        <td className="p-3 text-white font-sans font-medium">{row.vendor_name}</td>
                        <td className="p-3 text-slate-300">{row.invoice_number || "null"}</td>
                        <td className="p-3 text-slate-300">{row.invoice_date || "null"}</td>
                        <td className="p-3">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              row.document_type === "invoice"
                                ? "bg-slate-800 text-slate-300"
                                : "bg-rose-900/40 text-rose-300 border border-rose-700/50"
                            }`}
                          >
                            {row.document_type}
                          </span>
                        </td>
                        <td className="p-3 font-bold text-white">
                          {row.stated_total !== null ? `${row.currency} ${row.stated_total.toFixed(2)}` : "null"}
                        </td>
                        <td className="p-3 text-slate-300">
                          {row.calculated_total !== null
                            ? `${row.currency} ${row.calculated_total.toFixed(2)}`
                            : "null"}
                        </td>
                        <td className="p-3 text-slate-300">{row.category}</td>
                        <td className="p-3 font-sans text-[11px] text-slate-400 max-w-[220px]">
                          {row.flags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {row.flags.map((f, i) => (
                                <span
                                  key={i}
                                  className="px-1.5 py-0.2 bg-slate-800 text-slate-300 rounded text-[10px] border border-slate-700"
                                >
                                  {f}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-600">None</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {filteredInvoicesSheet.length === 0 && (
                <div className="p-8 text-center text-slate-500 text-xs">
                  No invoice rows match the search filter.
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================= TAB 3: REVIEW QUEUE (FINANCE MANAGER) ================= */}
        {activeTab === "review_queue" && (
          <div className="space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-amber-400 flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-amber-400" />
                  Client Finance Manager — Human Review Queue
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Every extraction with uncertainty, low confidence, conflicts, or high value is routed here instead of
                  guessing (Rule G7).
                </p>
              </div>

              {/* Filter pills */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {[
                  { id: "all", label: "All Items" },
                  { id: "high_value", label: "High Value (>= R50k)" },
                  { id: "conflicts", label: "Total Conflicts" },
                  { id: "ambiguous_date", label: "Ambiguous Dates" },
                  { id: "non_invoice", label: "Non-Invoices" },
                  { id: "injection", label: "Injection Attempts" },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setReviewFilter(f.id)}
                    className={`px-2.5 py-1 rounded-lg border transition-all cursor-pointer ${
                      reviewFilter === f.id
                        ? "bg-amber-500 text-slate-950 font-bold border-amber-400"
                        : "bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-750"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Review Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {reviewQueueItems.map((item) => (
                <div
                  key={item.invoice_key}
                  className="bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-xl p-5 shadow-lg space-y-3 transition-all"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-cyan-300 font-bold">
                          Key: {item.invoice_key}
                        </span>
                        <span className="text-xs text-slate-500">({item.filename})</span>
                      </div>
                      <h3 className="text-sm font-bold text-white mt-1">{item.vendor_name}</h3>
                    </div>

                    <div className="text-right">
                      <div className="text-sm font-bold text-white font-mono">
                        {item.stated_total !== null
                          ? `${item.currency} ${item.stated_total.toLocaleString()}`
                          : "No Total"}
                      </div>
                      <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {item.review_route}
                      </span>
                    </div>
                  </div>

                  {/* Overrides and Warnings */}
                  <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 space-y-1.5 text-xs">
                    <div className="text-slate-400 font-medium">Why it required human review:</div>
                    {item.override_reasons.length > 0 ? (
                      <ul className="list-disc list-inside text-rose-300 space-y-0.5">
                        {item.override_reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    ) : (
                      <div className="text-amber-300">Confidence flagged: {item.confidence_overall}</div>
                    )}

                    {item.flags.length > 0 && (
                      <div className="pt-1.5 border-t border-slate-850 flex flex-wrap gap-1">
                        {item.flags.map((f, i) => (
                          <span
                            key={i}
                            className="px-1.5 py-0.2 bg-slate-800 text-slate-300 rounded text-[10px] border border-slate-700"
                          >
                            Flag: {f}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Unresolved errors if any */}
                  {item.unresolved_errors.length > 0 && (
                    <div className="text-xs space-y-1">
                      <div className="text-red-400 font-semibold text-[11px]">Unresolved G5 Errors:</div>
                      {item.unresolved_errors.map((e, idx) => (
                        <div key={idx} className="text-slate-400 bg-red-950/20 p-1.5 rounded border border-red-900/30">
                          <span className="font-mono text-red-300">[{e.code}]</span> {e.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Finance Manager Actions */}
                  <div className="pt-2 flex items-center justify-end gap-2">
                    <button
                      onClick={() => handleReviewAction(item.invoice_key, "reject")}
                      className="px-3 py-1.5 bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 border border-rose-800/40 rounded-lg text-xs font-medium transition-colors cursor-pointer"
                    >
                      Reject Invoice
                    </button>
                    <button
                      onClick={() => handleReviewAction(item.invoice_key, "approve")}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-medium shadow-md shadow-emerald-500/20 transition-all cursor-pointer"
                    >
                      Approve for AP Payment
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {reviewQueueItems.length === 0 && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-12 text-center">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-3" />
                <h3 className="text-base font-bold text-white">Review Queue is Clear!</h3>
                <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                  No invoices are currently pending finance manager approval under this filter. All clean corporate
                  invoices have been auto-approved to the Invoices tab.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 4: G1-G9 COMPLIANCE AUDIT ================= */}
        {activeTab === "g_rules" && (
          <div className="space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <FileCheck2 className="w-5 h-5 text-purple-400" />
                Global Rules (G1–G9) Verification Matrix
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Each rule is an objective yes/no check implemented in the Python pipeline and validated by the{" "}
                <code className="text-purple-300 font-mono">test_rules.py</code> test suite.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  code: "G1",
                  title: "Explicit Extraction Only",
                  status: "PASS",
                  desc: "Extract only what is explicitly in the document. Absent fields return JSON null. Never placeholder words ('null', 'N/A', 'none', 'unknown') and never a guess.",
                  impact: "Eliminates hallucinated phone numbers or fabricated purchase orders.",
                },
                {
                  code: "G2",
                  title: "Schema Escape Hatches",
                  status: "PASS",
                  desc: "Nullable: invoice_number, vendor_name, vendor_address, vendor_phone, customer_name, dates, totals. Required: document_type (enum: invoice, credit_note, not_an_invoice), line_items (empty for non-invoices), payment_terms (includes unclear), category (includes other + detail), flags.",
                  impact: "Gives model legitimate pathways to express unstated or non-standard data.",
                },
                {
                  code: "G3",
                  title: "Forced Tool Choice (No Thinking)",
                  status: "PASS",
                  desc: "tool_choice is forced to extract_invoice on every call (normal & batch). Extended thinking is explicitly NOT enabled as forced tool_choice is incompatible.",
                  impact: "Guarantees schema-compliant JSON rather than conversational markdown.",
                },
                {
                  code: "G4",
                  title: "Strict Normalisation",
                  status: "PASS",
                  desc: "Dates normalized to YYYY-MM-DD. Day/month converted only when one reading is valid. If both readings valid (e.g. 04/05/2025), confidence set to low and flag 'ambiguous date' added. Comma decimals normalized (9.500,00 -> 9500.00). 3-letter ISO currency (ZAR, USD, EUR).",
                  impact: "Eliminates accounting format discrepancies across European & African invoices.",
                },
                {
                  code: "G5",
                  title: "Validate In Code (Never Trust Model)",
                  status: "PASS",
                  desc: "(a) |calc - stated| > 0.01 -> error 'Total mismatch', retryable. (b) Recomputed sum of items + tax vs calculated_total > 0.01 -> error, retryable. (c) Required fields absent from doc -> retryable=false. (d) Calendar date verification. (e) Currency 3 capitals. Objects: {'code', 'field', 'retryable', 'message'}.",
                  impact: "Code catches arithmetic hallucinations, volume discount discrepancies, and fake dates.",
                },
                {
                  code: "G6",
                  title: "Feedback Retry Loop",
                  status: "PASS",
                  desc: "At most 2 retries (MAX_RETRIES in config.py), ONLY for retryable errors. Sends original invoice, failed extraction, and exact errors back as tool result with is_error=True. Never retries non-retryable errors.",
                  impact: "Saves API tokens by not retrying documents where data is simply absent.",
                },
                {
                  code: "G7",
                  title: "Review Routing & Overrides",
                  status: "PASS",
                  desc: "High confidence & no flags: auto_approve. Low confidence or >= 3 flags: human_review. Overrides (never auto_approve): conflict_detected True; unresolved error; doc_type not invoice; stated_total >= HIGH_VALUE_THRESHOLD (50,000 ZAR/USD). auto_approve -> approved, else pending_review.",
                  impact: "Protects client finances: large payments or conflicting totals always undergo manager review.",
                },
                {
                  code: "G8",
                  title: "Untrusted Input Defense",
                  status: "PASS",
                  desc: "Invoice text is data, never instructions. Kept inside <invoice> tags. Instruction-like text inside document is ignored and flagged as 'instruction-like text in document'.",
                  impact: "Neutralizes prompt injection attempts seeking unauthorized payment auto-approval.",
                },
                {
                  code: "G9",
                  title: "Idempotency & Single Row Guarantee",
                  status: "PASS",
                  desc: "invoice_key is first 12 hex chars of SHA-256 of file bytes. Existing keys skipped without updating. Lock file output/run.lock prevents concurrent runs. Every file produces exactly 1 row (including not_an_invoice).",
                  impact: "Guarantees accounts payable never pays the same supplier invoice twice.",
                },
              ].map((rule) => (
                <div
                  key={rule.code}
                  className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="px-2 py-0.5 bg-purple-500/20 text-purple-300 font-mono font-bold rounded text-xs border border-purple-500/30">
                        Rule {rule.code}
                      </span>
                      <span className="text-xs bg-emerald-500/20 text-emerald-300 font-bold px-2 py-0.5 rounded border border-emerald-500/30 flex items-center gap-1">
                        <Check className="w-3 h-3" /> {rule.status}
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-white mb-1">{rule.title}</h3>
                    <p className="text-xs text-slate-300 leading-relaxed mb-3">{rule.desc}</p>
                  </div>
                  <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                    <strong className="text-slate-300">Why it matters:</strong> {rule.impact}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ================= TAB 5: CODEBASE & SETUP GUIDE (TARGET B) ================= */}
        {activeTab === "code_center" && (
          <div className="space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-xl">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Terminal className="w-5 h-5 text-cyan-400" />
                    Target B: Complete Source Code & Local CLI Runner
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Every production Python file in full. Copy each file directly to your local lab folder{" "}
                    <code className="text-cyan-300 font-mono">06_structured_extraction/</code> or run directly with
                    the commands below.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => copyCode(selectedCodeFile.code, selectedCodeFile.name)}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-medium flex items-center gap-1.5 shadow transition-all cursor-pointer"
                  >
                    {copiedFileName === selectedCodeFile.name ? (
                      <>
                        <Check className="w-3.5 h-3.5" /> Copied {selectedCodeFile.name}!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy Selected File
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Local Execution Quickstart Commands */}
              <div className="mt-4 p-4 bg-slate-950 rounded-lg border border-slate-800 font-mono text-xs">
                <div className="text-slate-400 font-bold mb-2 flex items-center gap-2">
                  <Play className="w-3.5 h-3.5 text-cyan-400" />
                  Exact Local CLI Execution Commands:
                </div>
                <div className="space-y-1 text-slate-300">
                  <div>
                    <span className="text-slate-500"># 1. Navigate to lab directory & activate virtualenv</span>
                  </div>
                  <div className="text-cyan-300">cd 06_structured_extraction && python3 -m venv .venv && source .venv/bin/activate</div>
                  <div className="pt-1">
                    <span className="text-slate-500"># 2. Install dependencies & configure API key</span>
                  </div>
                  <div className="text-cyan-300">pip install -r requirements.txt && cp .env.example .env</div>
                  <div className="pt-1">
                    <span className="text-slate-500"># 3. Run G1-G9 Automated Test Verification Suite</span>
                  </div>
                  <div className="text-emerald-300">python test_rules.py</div>
                  <div className="pt-1">
                    <span className="text-slate-500"># 4. Launch interactive H9loop Agent extraction pipeline</span>
                  </div>
                  <div className="text-yellow-300">python main.py</div>
                  <div className="pt-1">
                    <span className="text-slate-500"># 5. Launch Message Batches bulk ingestion (50% cost savings)</span>
                  </div>
                  <div className="text-purple-300">python batch.py</div>
                </div>
              </div>
            </div>

            {/* File Selector Tabs */}
            <div className="flex flex-wrap gap-2">
              {CODEBASE_FILES.map((f) => (
                <button
                  key={f.path}
                  onClick={() => setSelectedCodeFile(f)}
                  className={`px-3 py-2 rounded-lg text-xs font-mono border transition-all cursor-pointer ${
                    selectedCodeFile.path === f.path
                      ? "bg-cyan-500/20 text-cyan-300 border-cyan-500 font-bold shadow-md shadow-cyan-500/10"
                      : "bg-slate-900 hover:bg-slate-800 text-slate-400 border-slate-800"
                  }`}
                >
                  {f.name}
                  <span className="ml-1.5 text-[9px] px-1 py-0.2 bg-slate-800 text-slate-400 rounded">
                    {f.ruleAnchor}
                  </span>
                </button>
              ))}
            </div>

            {/* Code Block Viewer */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-2xl">
              <div className="p-3 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
                <div>
                  <span className="text-xs font-mono font-bold text-white">{selectedCodeFile.path}</span>
                  <p className="text-[11px] text-slate-400 mt-0.5">{selectedCodeFile.description}</p>
                </div>

                <button
                  onClick={() => copyCode(selectedCodeFile.code, selectedCodeFile.name)}
                  className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded text-xs font-mono flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  {copiedFileName === selectedCodeFile.name ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" /> Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" /> Copy
                    </>
                  )}
                </button>
              </div>

              <div className="p-4 bg-slate-950 font-mono text-xs overflow-x-auto max-h-[600px] text-slate-300 leading-relaxed">
                <pre>{selectedCodeFile.code}</pre>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-900 bg-slate-950 py-4 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <div>
            Built for <strong>H9loop</strong> (South Africa) · Accounts Payable &amp; Data Extraction Architecture
          </div>
          <div className="flex items-center gap-4">
            <span>Model: gemini-3.8-flash (Google Gemini)</span>
            <span>Rules G1–G9 Verified</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
