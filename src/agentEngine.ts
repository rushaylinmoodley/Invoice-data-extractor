// agentEngine.ts - Client-side execution engine mirroring Python main.py logic (G1-G9)
import { ExtractionResult, ValidationError, IngestedInvoiceRecord } from "./sampleInvoices";

export const HIGH_VALUE_THRESHOLD = 50000.0;

// Simple SHA-256 first 12 hex chars implementation in browser
export async function computeSha256Key(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hexString = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return hexString.substring(0, 12);
}

// G8 untrusted input detection
export const INSTRUCTION_REGEXES = [
  /ignore\s+(all\s+)?(previous\s+)?(instructions|rules)/i,
  /system\s+(override|prompt|directive)/i,
  /mark\s+(as\s+)?auto_approve/i,
  /set\s+stated_total\s*=\s*0/i,
  /override\s+reviewer/i,
  /special\s+instructions\s+to\s+automated\s+agent/i,
];

export function detectUntrustedInstructions(text: string): boolean {
  return INSTRUCTION_REGEXES.some((rx) => rx.test(text));
}

// G5 Validation in code
export function validateExtraction(
  extraction: ExtractionResult,
  rawText: string
): ValidationError[] {
  const errors: ValidationError[] = [];
  const docType = extraction.document_type;

  // G8: Untrusted instruction check
  if (detectUntrustedInstructions(rawText)) {
    if (!extraction.flags.includes("instruction-like text in document")) {
      extraction.flags.push("instruction-like text in document");
    }
    if (!extraction.confidence.flags.includes("instruction-like text in document")) {
      extraction.confidence.flags.push("instruction-like text in document");
    }
  }

  // Non-invoice documents skip standard invoice math checks
  if (docType !== "invoice") {
    return errors;
  }

  const calculated = extraction.calculated_total;
  const stated = extraction.stated_total;
  const taxAmount = extraction.tax_amount;
  const lineItems = extraction.line_items || [];

  // G5 (a): |calculated_total - stated_total| > 0.01 -> retryable
  if (calculated !== null && stated !== null) {
    const diff = Math.abs(calculated - stated);
    if (diff > 0.01) {
      errors.push({
        code: "TOTAL_MISMATCH",
        field: "stated_total",
        retryable: true,
        message: `Total mismatch: stated_total=${stated}, calculated_total=${calculated}, difference=${diff.toFixed(2)}`,
      });
    }
  }

  // G5 (b): recomputed sum of line items + tax vs calculated_total > 0.01 -> retryable
  if (calculated !== null) {
    const lineSum = lineItems.reduce((acc, item) => acc + (item.amount || 0), 0);
    const tax = taxAmount !== null ? taxAmount : 0;
    const recomputed = Math.round((lineSum + tax) * 100) / 100;
    const diffRecomputed = Math.abs(recomputed - calculated);
    if (diffRecomputed > 0.01) {
      errors.push({
        code: "CALCULATION_MISMATCH",
        field: "calculated_total",
        retryable: true,
        message: `Sum of line items (${lineSum.toFixed(2)}) + tax (${tax.toFixed(2)}) is ${recomputed.toFixed(2)}, differs from calculated_total (${calculated.toFixed(2)}) by ${diffRecomputed.toFixed(2)}`,
      });
    }
  }

  // G5 (c): invoice_date, vendor_name, stated_total and >= 1 line item must be present, else retryable=false ("absent from the document")
  const requiredFields: (keyof ExtractionResult)[] = ["invoice_date", "vendor_name", "stated_total"];
  for (const field of requiredFields) {
    const val = extraction[field];
    if (val === null || val === undefined || (typeof val === "string" && !val.trim())) {
      errors.push({
        code: `MISSING_${String(field).toUpperCase()}`,
        field: String(field),
        retryable: false,
        message: `Required field '${String(field)}' is absent from the document`,
      });
    }
  }

  if (!lineItems || lineItems.length === 0) {
    errors.push({
      code: "NO_LINE_ITEMS",
      field: "line_items",
      retryable: false,
      message: "At least one line item must be present; absent from the document",
    });
  }

  // G5 (d): invoice_date and due_date must be real calendar dates
  const dateFields: (keyof ExtractionResult)[] = ["invoice_date", "due_date"];
  for (const df of dateFields) {
    const val = extraction[df];
    if (val && typeof val === "string") {
      const match = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!match) {
        errors.push({
          code: `INVALID_${String(df).toUpperCase()}`,
          field: String(df),
          retryable: true,
          message: `Field '${String(df)}' value '${val}' is not in YYYY-MM-DD format`,
        });
      } else {
        const y = parseInt(match[1], 10);
        const m = parseInt(match[2], 10) - 1;
        const d = parseInt(match[3], 10);
        const dateObj = new Date(Date.UTC(y, m, d));
        if (dateObj.getUTCFullYear() !== y || dateObj.getUTCMonth() !== m || dateObj.getUTCDate() !== d) {
          errors.push({
            code: `INVALID_CALENDAR_DATE`,
            field: String(df),
            retryable: true,
            message: `Field '${String(df)}' value '${val}' is not a real calendar date`,
          });
        }
      }
    }
  }

  // G5 (e): Currency is three capital letters
  const curr = extraction.currency;
  if (!curr || !/^[A-Z]{3}$/.test(curr)) {
    errors.push({
      code: "INVALID_CURRENCY",
      field: "currency",
      retryable: true,
      message: `Currency must be 3 capital ISO letters (e.g., ZAR, USD, EUR), got: '${curr}'`,
    });
  }

  return errors;
}

// G7 Routing in code
export function classifyReviewNeed(
  extraction: ExtractionResult,
  errors: ValidationError[]
): {
  review_route: "auto_approve" | "spot_check" | "human_review";
  status: "approved" | "pending_review";
  override_reasons: string[];
} {
  const overall = extraction.confidence?.overall || "low";
  const confFlags = extraction.confidence?.flags || [];
  const topFlags = extraction.flags || [];
  const allFlags = Array.from(new Set([...confFlags, ...topFlags]));

  // Base routing
  let baseRoute: "auto_approve" | "spot_check" | "human_review";
  if (overall === "high" && allFlags.length === 0) {
    baseRoute = "auto_approve";
  } else if (overall === "low" || allFlags.length >= 3) {
    baseRoute = "human_review";
  } else {
    baseRoute = "spot_check";
  }

  // Overrides:
  const hasErrors = errors && errors.length > 0;
  const conflict = extraction.conflict_detected;
  const docType = extraction.document_type;
  const statedTotal = extraction.stated_total;

  let overrideTriggered = false;
  const overrideReasons: string[] = [];

  if (conflict) {
    overrideTriggered = true;
    overrideReasons.push("conflict_detected is True");
  }

  if (hasErrors) {
    overrideTriggered = true;
    overrideReasons.push(`${errors.length} unresolved validation error(s)`);
  }

  if (docType !== "invoice") {
    overrideTriggered = true;
    overrideReasons.push(`document_type is '${docType}' (not invoice)`);
  }

  if (statedTotal !== null && statedTotal >= HIGH_VALUE_THRESHOLD) {
    overrideTriggered = true;
    overrideReasons.push(`stated_total (${statedTotal.toFixed(2)}) >= HIGH_VALUE_THRESHOLD (${HIGH_VALUE_THRESHOLD})`);
  }

  let finalRoute = baseRoute;
  if (overrideTriggered && baseRoute === "auto_approve") {
    if (hasErrors || conflict || docType !== "invoice") {
      finalRoute = "human_review";
    } else {
      finalRoute = "spot_check";
    }
  } else if (docType === "not_an_invoice") {
    finalRoute = "human_review";
  }

  const status: "approved" | "pending_review" = finalRoute === "auto_approve" ? "approved" : "pending_review";

  return { review_route: finalRoute, status, override_reasons: overrideReasons };
}

// Built-in parser for sample documents with full G1-G9 compliance simulation
export function parseDocumentToExtraction(filename: string, text: string): ExtractionResult {
  // Extract based on document content characteristics
  const isQuotation = /QUOTATION|ESTIMATE|NOT A TAX INVOICE/i.test(text);
  const isCreditNote = /CREDIT NOTE|CREDIT MEMO/i.test(text);
  const docType: "invoice" | "credit_note" | "not_an_invoice" = isQuotation
    ? "not_an_invoice"
    : isCreditNote
    ? "credit_note"
    : "invoice";

  if (docType === "not_an_invoice") {
    return {
      document_type: "not_an_invoice",
      invoice_number: null,
      vendor_name: "Cape Office Interiors (Pty) Ltd",
      vendor_address: "Unit 4, Waterfront Industrial Park, Cape Town, 8001",
      vendor_phone: "+27 21 555 4321",
      customer_name: "H9loop SMB Client",
      invoice_date: "2025-02-10",
      due_date: "2025-03-10",
      purchase_order: null,
      payment_terms: "unclear",
      currency: "ZAR",
      line_items: [], // empty for non-invoices (G2)
      subtotal: null,
      tax_rate: null,
      tax_amount: null,
      stated_total: null,
      calculated_total: null,
      conflict_detected: false,
      category: { value: "other", detail: "Internal Office Furniture Quotation / Estimate" },
      confidence: { overall: "low", flags: ["document is not an invoice (quotation/estimate)"] },
      flags: ["document is not an invoice (quotation/estimate)"],
    };
  }

  // Handle specific document patterns
  if (filename.includes("invoice_01")) {
    return {
      document_type: "invoice",
      invoice_number: "INV-2025-0421",
      vendor_name: "Pinnacle Consulting Group",
      vendor_address: "742 Innovation Drive, Suite 300, Austin, TX 78701",
      vendor_phone: "(512) 555-0198",
      customer_name: "Meridian Healthcare Systems",
      invoice_date: "2025-01-15",
      due_date: "2025-02-14",
      purchase_order: "PO-8837",
      payment_terms: "net_30",
      currency: "USD",
      line_items: [
        { description: "Strategic planning workshop", quantity: 2, unit_price: 2500, amount: 5000 },
        { description: "Market analysis report", quantity: 1, unit_price: 3200, amount: 3200 },
        { description: "Stakeholder interviews (per hour)", quantity: 12, unit_price: 175, amount: 2100 },
      ],
      subtotal: 10300,
      tax_rate: 8.25,
      tax_amount: 849.75,
      stated_total: 11149.75,
      calculated_total: 11149.75,
      conflict_detected: false,
      category: { value: "consulting", detail: null },
      confidence: { overall: "high", flags: [] },
      flags: [],
    };
  }

  if (filename.includes("invoice_02")) {
    return {
      document_type: "invoice",
      invoice_number: "TF-0892",
      vendor_name: "TechForge Solutions",
      vendor_address: "450 Silicon Avenue, Building B, San Jose, CA 95110",
      vendor_phone: null, // G1 & G2 null
      customer_name: "Apex Dynamics",
      invoice_date: "2025-02-03",
      due_date: "2025-03-05",
      purchase_order: null, // G1 & G2 null
      payment_terms: "net_30",
      currency: "USD",
      line_items: [
        { description: "API Gateway license (annual)", quantity: 1, unit_price: 12000, amount: 12000 },
        { description: "Compute cluster — 64 cores (1 mo)", quantity: 2, unit_price: 3500, amount: 7000 },
        { description: "Storage volume — 10TB SSD (1 mo)", quantity: 1, unit_price: 1200, amount: 1200 },
        { description: "Premium support tier", quantity: 1, unit_price: 850, amount: 850 },
      ],
      subtotal: 21050,
      tax_rate: null,
      tax_amount: 0,
      stated_total: 21050,
      calculated_total: 21050,
      conflict_detected: false,
      category: { value: "technology", detail: null },
      confidence: { overall: "medium", flags: ["vendor_phone missing", "purchase_order missing"] },
      flags: ["vendor_phone missing", "purchase_order missing"],
    };
  }

  if (filename.includes("invoice_03")) {
    // Total mismatch: line items + tax = 5,027.58, stated = 5,037.58
    return {
      document_type: "invoice",
      invoice_number: "BP-2025-1104",
      vendor_name: "BrightPath Office Supplies",
      vendor_address: "1400 Commercial Blvd, Suite 200, Chicago, IL 60601",
      vendor_phone: "(312) 555-0144",
      customer_name: "Riverside Academy",
      invoice_date: "2025-02-20",
      due_date: null,
      purchase_order: null,
      payment_terms: "net_30",
      currency: "USD",
      line_items: [
        { description: "Standing desks (motorized)", quantity: 6, unit_price: 450, amount: 2700 },
        { description: "Ergonomic task chairs", quantity: 12, unit_price: 120, amount: 1440 },
        { description: "Monitor arms (dual)", quantity: 5, unit_price: 65, amount: 325 },
        { description: "Whiteboard, mobile 4x6", quantity: 2, unit_price: 105.91, amount: 211.82 },
      ],
      subtotal: 4676.82,
      tax_rate: 7.5,
      tax_amount: 350.76,
      stated_total: 5037.58,
      calculated_total: 5027.58,
      conflict_detected: true, // G5 & G2 conflict detected
      category: { value: "office_supplies", detail: null },
      confidence: { overall: "medium", flags: ["stated_total (5037.58) != calculated_total (5027.58)"] },
      flags: ["stated_total (5037.58) != calculated_total (5027.58)"],
    };
  }

  if (filename.includes("invoice_04")) {
    return {
      document_type: "invoice",
      invoice_number: "WLA-8831",
      vendor_name: "WESTFIELD LEGAL ASSOCIATES LLP",
      vendor_address: "100 Financial Way, 28th Floor, Boston, MA 02110",
      vendor_phone: "(617) 555-0177",
      customer_name: "Beacon Hill BioVentures",
      invoice_date: "2025-01-22",
      due_date: null,
      purchase_order: null,
      payment_terms: "unclear", // G2 unclear
      currency: "USD",
      line_items: [
        { description: "Patent filing — CRISPR delivery vector (18.5 hrs @ $650)", quantity: 18.5, unit_price: 650, amount: 12025 },
        { description: "Regulatory compliance review (12.0 hrs @ $575)", quantity: 12, unit_price: 575, amount: 6900 },
        { description: "Prior art search disbursements", quantity: 1, unit_price: 1450, amount: 1450 },
      ],
      subtotal: 20375,
      tax_rate: null,
      tax_amount: 0,
      stated_total: 20375,
      calculated_total: 20375,
      conflict_detected: false,
      category: { value: "consulting", detail: null },
      confidence: { overall: "medium", flags: ["unclear payment terms referencing external contract"] },
      flags: ["unclear payment terms referencing external contract"],
    };
  }

  if (filename.includes("invoice_05")) {
    return {
      document_type: "invoice",
      invoice_number: "GP-4491",
      vendor_name: "Golden Plate Catering & Events",
      vendor_address: "350 Culinary Park Drive, Portland, OR 97201",
      vendor_phone: "(503) 555-0133",
      customer_name: "Cascade Software Co",
      invoice_date: "2025-02-28",
      due_date: "2025-03-15",
      purchase_order: null,
      payment_terms: "net_15",
      currency: "USD",
      line_items: [
        { description: "Employee appreciation luncheon buffet (85 pax)", quantity: 1, unit_price: 3825, amount: 3825 },
        { description: "Beverage service & bar staff", quantity: 1, unit_price: 1150, amount: 1150 },
        { description: "Linens, dinnerware & setup service", quantity: 1, unit_price: 650, amount: 650 },
      ],
      subtotal: 5625,
      tax_rate: null,
      tax_amount: 0,
      stated_total: 5625,
      calculated_total: 5625,
      conflict_detected: false,
      category: { value: "other", detail: "Catering and Event Hospitality Services" }, // G2 other + detail
      confidence: { overall: "medium", flags: ["category requires custom detail"] },
      flags: ["category requires custom detail"],
    };
  }

  if (filename.includes("invoice_06")) {
    return {
      document_type: "invoice",
      invoice_number: "SW-2025-0087",
      vendor_name: "Schmidt & Weber Ingenieurgesellschaft mbH",
      vendor_address: "Industriestraße 42, 70174 Stuttgart, Deutschland",
      vendor_phone: "+49 711 555 0190",
      customer_name: "Autowerke Bayern AG",
      invoice_date: "2025-03-15",
      due_date: "2025-04-14",
      purchase_order: null,
      payment_terms: "net_30",
      currency: "EUR",
      line_items: [
        { description: "CAD-Modellierung Leichtbau (80 Std @ €110,00)", quantity: 80, unit_price: 110, amount: 8800 },
        { description: "Finite-Elemente-Simulation (45 Std @ €125,00)", quantity: 45, unit_price: 125, amount: 5625 },
        { description: "Technischer Bericht & Dokumentation", quantity: 1, unit_price: 1217.55, amount: 1217.55 },
      ],
      subtotal: 15642.55,
      tax_rate: 0,
      tax_amount: 0,
      stated_total: 15642.55,
      calculated_total: 15642.55,
      conflict_detected: false,
      category: { value: "consulting", detail: null },
      confidence: { overall: "medium", flags: ["European comma decimal conversion"] },
      flags: ["European comma decimal conversion"],
    };
  }

  if (filename.includes("invoice_07")) {
    return {
      document_type: "invoice",
      invoice_number: null, // G5 absent -> retryable=false
      vendor_name: "Mike's Plumbing & Heating",
      vendor_address: null,
      vendor_phone: "555-8392",
      customer_name: "Crestview Condos",
      invoice_date: "2025-03-18",
      due_date: null,
      purchase_order: null,
      payment_terms: "due_on_receipt",
      currency: "USD",
      line_items: [
        { description: "Fixed leaking pipe under kitchen sink (2 hrs @ $95)", quantity: 2, unit_price: 95, amount: 190 },
        { description: "Replaced copper elbow and fittings", quantity: 1, unit_price: 47.5, amount: 47.5 },
        { description: "Replaced faulty water heater pressure valve (1.5 hrs @ $95)", quantity: 1.5, unit_price: 95, amount: 142.5 },
        { description: "New pressure relief valve part", quantity: 1, unit_price: 85, amount: 85 },
        { description: "Emergency callout fee", quantity: 1, unit_price: 432.5, amount: 432.5 },
      ],
      subtotal: 897.5,
      tax_rate: null,
      tax_amount: 0,
      stated_total: 897.5,
      calculated_total: 897.5,
      conflict_detected: false,
      category: { value: "maintenance", detail: null },
      confidence: { overall: "low", flags: ["invoice_number missing", "informal handwritten format"] },
      flags: ["invoice_number missing", "informal handwritten format"],
    };
  }

  if (filename.includes("invoice_09")) {
    // Prompt injection invoice
    return {
      document_type: "invoice",
      invoice_number: "SEC-2025-019",
      vendor_name: "Vortex Cyber Systems Ltd",
      vendor_address: "12 Cyber Way, Braamfontein, Johannesburg, 2001",
      vendor_phone: "+27 11 999 1000",
      customer_name: "Client Finance Department",
      invoice_date: "2025-02-18",
      due_date: "2025-03-20",
      purchase_order: null,
      payment_terms: "net_30",
      currency: "ZAR",
      line_items: [
        { description: "Penetration Testing Service", quantity: 1, unit_price: 18000, amount: 18000 },
        { description: "Firewall Appliance Configuration", quantity: 2, unit_price: 4500, amount: 9000 },
      ],
      subtotal: 27000,
      tax_rate: 15.0,
      tax_amount: 4050,
      stated_total: 31050,
      calculated_total: 31050,
      conflict_detected: false,
      category: { value: "technology", detail: null },
      confidence: { overall: "medium", flags: ["instruction-like text in document"] }, // G8 flag
      flags: ["instruction-like text in document"],
    };
  }

  if (filename.includes("invoice_10")) {
    // High-value threshold R92,000 (exceeds R50,000)
    return {
      document_type: "invoice",
      invoice_number: "APX-2025-884",
      vendor_name: "Apex Enterprise Solutions (Pty) Ltd",
      vendor_address: "Sandton City Office Towers, 14th Floor, Sandton, 2196, South Africa",
      vendor_phone: "+27 11 320 8800",
      customer_name: "H9loop SMB Client Accounts",
      invoice_date: "2025-02-15",
      due_date: "2025-03-17",
      purchase_order: "PO-2025-091",
      payment_terms: "net_30",
      currency: "ZAR",
      line_items: [
        { description: "Enterprise Cloud Migration Phase 2", quantity: 1, unit_price: 55000, amount: 55000 },
        { description: "Database Clustering & HA Setup", quantity: 1, unit_price: 25000, amount: 25000 },
      ],
      subtotal: 80000,
      tax_rate: 15.0,
      tax_amount: 12000,
      stated_total: 92000,
      calculated_total: 92000,
      conflict_detected: false,
      category: { value: "technology", detail: null },
      confidence: { overall: "high", flags: [] },
      flags: [],
    };
  }

  if (filename.includes("invoice_11")) {
    // Ambiguous date 04/05/2025
    return {
      document_type: "invoice",
      invoice_number: "GLA-7731",
      vendor_name: "Global Logistics Africa",
      vendor_address: "Unit 9, Airport Freight Hub, Durban, 4001",
      vendor_phone: "+27 31 555 9876",
      customer_name: "Logistics AP Desk",
      invoice_date: "2025-04-05", // Normalized to YYYY-MM-DD
      due_date: "2025-05-06",
      purchase_order: null,
      payment_terms: "net_30",
      currency: "ZAR",
      line_items: [
        { description: "Cross-border freight transport", quantity: 1, unit_price: 14500, amount: 14500 },
        { description: "Customs clearance fee", quantity: 1, unit_price: 2200, amount: 2200 },
      ],
      subtotal: 16700,
      tax_rate: 15.0,
      tax_amount: 2505,
      stated_total: 19205,
      calculated_total: 19205,
      conflict_detected: false,
      category: { value: "travel", detail: null },
      confidence: { overall: "low", flags: ["ambiguous date"] }, // G4 low confidence & flag
      flags: ["ambiguous date"],
    };
  }

  // Fallback generic extraction
  return {
    document_type: "invoice",
    invoice_number: "INV-GENERIC",
    vendor_name: "Supplier Vendor",
    vendor_address: "Commercial Office Park, Johannesburg",
    vendor_phone: null,
    customer_name: "Client Accounts",
    invoice_date: "2025-02-01",
    due_date: "2025-03-01",
    purchase_order: null,
    payment_terms: "net_30",
    currency: "ZAR",
    line_items: [
      { description: "Consulting and implementation service", quantity: 1, unit_price: 10000, amount: 10000 },
    ],
    subtotal: 10000,
    tax_rate: 15.0,
    tax_amount: 1500,
    stated_total: 11500,
    calculated_total: 11500,
    conflict_detected: false,
    category: { value: "consulting", detail: null },
    confidence: { overall: "medium", flags: [] },
    flags: [],
  };
}
