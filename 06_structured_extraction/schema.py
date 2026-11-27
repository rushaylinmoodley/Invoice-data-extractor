# schema.py - H9loop Invoice Extraction Agent tool schema definition
#
# Adheres strictly to Global Rules G1 and G2:
# - G1: Extract only what is explicitly in the document; absent values are JSON null.
# - G2: Schema escape hatches.
#       Nullable: invoice_number, vendor_name, vendor_address, vendor_phone,
#                 customer_name, invoice_date, due_date, purchase_order,
#                 subtotal, tax_rate, tax_amount, stated_total, calculated_total.
#       Required: document_type, line_items, payment_terms, category,
#                 conflict_detected, confidence, flags.
#       document_type enum: invoice, credit_note, not_an_invoice.
#       payment_terms includes: unclear.
#       category includes: other, with detail when other.
#       For documents that are not invoices, line_items may be empty.
#
# Formatted for Google Gemini models (gemini-3.8-flash) and standard JSON schema.

extract_invoice_schema = {
    "name": "extract_invoice",
    "description": (
        "Extract structured data from supplier invoices and related accounting documents for H9loop AP automation. "
        "Call this tool with extracted fields. "
        "RULE: Extract ONLY information explicitly present in the document. "
        "If a field is absent, you MUST pass JSON null — NEVER placeholder words like "
        "'null', 'N/A', 'none', 'unknown' and NEVER a guess."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            # G2: document_type required enum
            "document_type": {
                "type": "string",
                "enum": ["invoice", "credit_note", "not_an_invoice"],
                "description": (
                    "Type of accounting document. Use 'invoice' for standard supplier invoices, "
                    "'credit_note' for credit memos/adjustments, and 'not_an_invoice' for purchase orders, "
                    "quotations, receipts, delivery notes, or unrelated documents."
                ),
            },
            # G2: Nullable fields
            "invoice_number": {
                "type": ["string", "null"],
                "description": "Invoice identifier exactly as printed. Null if not explicitly present.",
            },
            "vendor_name": {
                "type": ["string", "null"],
                "description": "Supplier or vendor legal/trading name. Null if absent.",
            },
            "vendor_address": {
                "type": ["string", "null"],
                "description": "Vendor address normalized to single-line comma-separated format. Null if absent.",
            },
            "vendor_phone": {
                "type": ["string", "null"],
                "description": "Vendor telephone or contact number. Null if absent.",
            },
            "customer_name": {
                "type": ["string", "null"],
                "description": "Customer/client recipient name. Null if absent.",
            },
            "invoice_date": {
                "type": ["string", "null"],
                "description": (
                    "Invoice issuance date normalized to YYYY-MM-DD. "
                    "Null if absent. If day/month is ambiguous (e.g. 03/04/2025), "
                    "set confidence to low and add 'ambiguous date' to flags."
                ),
            },
            "due_date": {
                "type": ["string", "null"],
                "description": "Payment due date normalized to YYYY-MM-DD. Null if absent.",
            },
            "purchase_order": {
                "type": ["string", "null"],
                "description": "Customer Purchase Order (PO) number referenced. Null if absent.",
            },
            # G2: payment_terms enum with 'unclear'
            "payment_terms": {
                "type": "string",
                "enum": [
                    "net_15",
                    "net_30",
                    "net_45",
                    "net_60",
                    "due_on_receipt",
                    "unclear",
                ],
                "description": (
                    "Payment terms. Use 'unclear' when terms are ambiguous, "
                    "reference external agreements, or are not stated."
                ),
            },
            # G4: Currency code (ISO 3-letter)
            "currency": {
                "type": "string",
                "description": "Three-letter ISO 4217 currency code (e.g., ZAR, USD, EUR, GBP).",
            },
            # G2: line_items array (may be empty for non-invoices)
            "line_items": {
                "type": "array",
                "description": (
                    "List of line items on the document. For documents that are not invoices "
                    "(e.g. not_an_invoice), line_items may be empty."
                ),
                "items": {
                    "type": "object",
                    "properties": {
                        "description": {
                            "type": "string",
                            "description": "Description of service or goods provided.",
                        },
                        "quantity": {
                            "type": "number",
                            "description": "Quantity as a plain number.",
                        },
                        "unit_price": {
                            "type": "number",
                            "description": "Unit price as a plain decimal number without symbols.",
                        },
                        "amount": {
                            "type": "number",
                            "description": "Total line amount (quantity * unit_price) as a plain number.",
                        },
                    },
                    "required": ["description", "quantity", "unit_price", "amount"],
                },
            },
            # G2: Nullable financial totals
            "subtotal": {
                "type": ["number", "null"],
                "description": "Pre-tax subtotal amount as a plain number. Null if absent.",
            },
            "tax_rate": {
                "type": ["number", "null"],
                "description": "Tax/VAT rate as a percentage number (e.g. 15.0 for South African 15% VAT). Null if not stated.",
            },
            "tax_amount": {
                "type": ["number", "null"],
                "description": "Tax/VAT amount as a plain number. Null if absent or zero tax.",
            },
            "stated_total": {
                "type": ["number", "null"],
                "description": "Total payable amount exactly as stated on document. Null if not stated.",
            },
            "calculated_total": {
                "type": ["number", "null"],
                "description": (
                    "Sum of line item amounts plus tax amount, independently computed by you. "
                    "Null if document is not an invoice or line items are missing."
                ),
            },
            # G2: conflict_detected boolean
            "conflict_detected": {
                "type": "boolean",
                "description": (
                    "True when independently calculated_total differs from stated_total by more than 0.01, "
                    "or if internal document math conflicts."
                ),
            },
            # G2: category object with 'other' + category_detail
            "category": {
                "type": "object",
                "description": "Expenditure classification for bookkeeper GL assignment.",
                "properties": {
                    "value": {
                        "type": "string",
                        "enum": [
                            "consulting",
                            "office_supplies",
                            "technology",
                            "maintenance",
                            "travel",
                            "utilities",
                            "other",
                        ],
                        "description": "Best-fit expenditure category.",
                    },
                    "detail": {
                        "type": ["string", "null"],
                        "description": "Mandatory explanation when category value is 'other'. Null otherwise.",
                    },
                },
                "required": ["value"],
            },
            # G2: confidence object
            "confidence": {
                "type": "object",
                "description": "Model self-assessment of extraction certainty.",
                "properties": {
                    "overall": {
                        "type": "string",
                        "enum": ["high", "medium", "low"],
                        "description": "Overall extraction confidence level.",
                    },
                    "flags": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "List of issues, ambiguous items, or warnings.",
                    },
                },
                "required": ["overall", "flags"],
            },
            # G2: Required flags array
            "flags": {
                "type": "array",
                "items": {"type": "string"},
                "description": (
                    "Extraction anomalies, e.g. 'ambiguous date', 'missing PO', "
                    "'instruction-like text in document', 'currency discrepancy'."
                ),
            },
        },
        # G2: Required fields
        "required": [
            "document_type",
            "line_items",
            "payment_terms",
            "category",
            "conflict_detected",
            "confidence",
            "flags",
        ],
    },
}

# Compatibility alias for both input_schema (Anthropic/standard) and parameters (Gemini)
extract_invoice_schema["input_schema"] = extract_invoice_schema["parameters"]
