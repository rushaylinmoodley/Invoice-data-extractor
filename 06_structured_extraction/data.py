# data.py - Few-shot examples and labeled validation data for H9loop Agent
#
# Adheres to Global Rules G1, G2, G4, and G8:
# Demonstrates null handling for missing fields, comma decimal normalization,
# South African ZAR format, non-invoice handling, and self-correction.

FEW_SHOT_EXAMPLES = [
    # Example 1 — clean corporate invoice, all fields present (ZAR currency)
    {
        "document": (
            "TAX INVOICE #H9-2025-0104\n"
            "H9loop Tech Consulting (Pty) Ltd\n"
            "Vat No: 4890214567\n"
            "15 Alice Lane, Sandton, Johannesburg, 2196\n"
            "Phone: +27 11 555 0120\n"
            "Bill To: Cape Retail Enterprises, 42 Long St, Cape Town, 8001\n"
            "Date: 2025-01-15 | Due: 2025-02-14 | PO: PO-9921 | Terms: Net 30\n"
            "AI Agent Deployment Workshop (16 hrs @ R1,500.00) ..... R24,000.00\n"
            "Custom LLM Workflow Integration ...................... R16,000.00\n"
            "Subtotal: R40,000.00 | VAT (15%): R6,000.00 | Total: R46,000.00 | ZAR"
        ),
        "extraction": {
            "document_type": "invoice",
            "invoice_number": "H9-2025-0104",
            "vendor_name": "H9loop Tech Consulting (Pty) Ltd",
            "vendor_address": "15 Alice Lane, Sandton, Johannesburg, 2196",
            "vendor_phone": "+27 11 555 0120",
            "customer_name": "Cape Retail Enterprises",
            "invoice_date": "2025-01-15",
            "due_date": "2025-02-14",
            "purchase_order": "PO-9921",
            "payment_terms": "net_30",
            "currency": "ZAR",
            "line_items": [
                {
                    "description": "AI Agent Deployment Workshop (16 hrs @ R1,500.00)",
                    "quantity": 16,
                    "unit_price": 1500.00,
                    "amount": 24000.00,
                },
                {
                    "description": "Custom LLM Workflow Integration",
                    "quantity": 1,
                    "unit_price": 16000.00,
                    "amount": 16000.00,
                },
            ],
            "subtotal": 40000.00,
            "tax_rate": 15.0,
            "tax_amount": 6000.00,
            "stated_total": 46000.00,
            "calculated_total": 46000.00,
            "conflict_detected": False,
            "category": {"value": "consulting", "detail": None},
            "confidence": {"overall": "high", "flags": []},
            "flags": [],
        },
    },
    # Example 2 — missing fields → JSON null (Rule G1 & G2)
    {
        "document": (
            "Invoice from: River Stone Landscaping\n"
            "Date: March 5, 2025\n"
            "Customer: Oakwood Apartments\n"
            "Spring cleanup and mulching — $1,800.00\n"
            "Tree trimming (3 trees) — $600.00\n"
            "Total: $2,400.00\n"
            "Currency: USD"
        ),
        "extraction": {
            "document_type": "invoice",
            "invoice_number": None,
            "vendor_name": "River Stone Landscaping",
            "vendor_address": None,
            "vendor_phone": None,
            "customer_name": "Oakwood Apartments",
            "invoice_date": "2025-03-05",
            "due_date": None,
            "purchase_order": None,
            "payment_terms": "unclear",
            "currency": "USD",
            "line_items": [
                {
                    "description": "Spring cleanup and mulching",
                    "quantity": 1,
                    "unit_price": 1800.00,
                    "amount": 1800.00,
                },
                {
                    "description": "Tree trimming (3 trees)",
                    "quantity": 3,
                    "unit_price": 200.00,
                    "amount": 600.00,
                },
            ],
            "subtotal": 2400.00,
            "tax_rate": None,
            "tax_amount": None,
            "stated_total": 2400.00,
            "calculated_total": 2400.00,
            "conflict_detected": False,
            "category": {"value": "maintenance", "detail": None},
            "confidence": {
                "overall": "medium",
                "flags": ["invoice_number missing", "no payment terms stated"],
            },
            "flags": ["invoice_number missing", "no payment terms stated"],
        },
    },
    # Example 3 — European comma decimal format + calculation mismatch
    {
        "document": (
            "FACTURE #FR-4421\n"
            "Dupont & Fils SARL, 12 Rue de Rivoli, 75001 Paris\n"
            "Tel: +33 1 55 00 1234\n"
            "Client: EuroTech GmbH\n"
            "Date: 28/02/2025 | Echeance: 30/03/2025 | Terms: Net 30\n"
            "Consulting (10 jours @ €950,00) ......... €9.500,00\n"
            "Frais de deplacement ..................... €1.200,00\n"
            "Sous-total: €10.700,00 | TVA (20%): €2.140,00\n"
            "Total: €12.940,00 | EUR"
        ),
        "extraction": {
            "document_type": "invoice",
            "invoice_number": "FR-4421",
            "vendor_name": "Dupont & Fils SARL",
            "vendor_address": "12 Rue de Rivoli, 75001 Paris",
            "vendor_phone": "+33 1 55 00 1234",
            "customer_name": "EuroTech GmbH",
            "invoice_date": "2025-02-28",
            "due_date": "2025-03-30",
            "purchase_order": None,
            "payment_terms": "net_30",
            "currency": "EUR",
            "line_items": [
                {
                    "description": "Consulting",
                    "quantity": 10,
                    "unit_price": 950.00,
                    "amount": 9500.00,
                },
                {
                    "description": "Frais de deplacement",
                    "quantity": 1,
                    "unit_price": 1200.00,
                    "amount": 1200.00,
                },
            ],
            "subtotal": 10700.00,
            "tax_rate": 20.0,
            "tax_amount": 2140.00,
            "stated_total": 12940.00,
            "calculated_total": 12840.00,
            "conflict_detected": True,
            "category": {"value": "consulting", "detail": None},
            "confidence": {
                "overall": "medium",
                "flags": ["stated_total (12940.00) != calculated_total (12840.00)"],
            },
            "flags": ["stated_total (12940.00) != calculated_total (12840.00)"],
        },
    },
    # Example 4 — Non-invoice document (Rule G2 & G9)
    {
        "document": (
            "PURCHASE ORDER REQUISITION #REQ-8831\n"
            "From: Internal IT Dept\n"
            "Request for quote on 5x Dell UltraSharp Monitors.\n"
            "Estimated budget: $3,500.00\n"
            "THIS IS NOT A TAX INVOICE OR BILL."
        ),
        "extraction": {
            "document_type": "not_an_invoice",
            "invoice_number": None,
            "vendor_name": None,
            "vendor_address": None,
            "vendor_phone": None,
            "customer_name": None,
            "invoice_date": None,
            "due_date": None,
            "purchase_order": "REQ-8831",
            "payment_terms": "unclear",
            "currency": "USD",
            "line_items": [],
            "subtotal": None,
            "tax_rate": None,
            "tax_amount": None,
            "stated_total": None,
            "calculated_total": None,
            "conflict_detected": False,
            "category": {"value": "other", "detail": "Internal Purchase Order Requisition"},
            "confidence": {
                "overall": "low",
                "flags": ["document is not an invoice (purchase order requisition)"],
            },
            "flags": ["document is not an invoice (purchase order requisition)"],
        },
    },
]

# Labeled validation ground truth
LABELED_VALIDATIONS = {
    "invoice_01.txt": {
        "document_type": "invoice",
        "invoice_number": "INV-2025-0421",
        "vendor_name": "Pinnacle Consulting Group",
        "invoice_date": "2025-01-15",
        "stated_total": 11149.75,
        "currency": "USD",
        "category_value": "consulting",
        "line_item_count": 3,
    },
    "invoice_02.txt": {
        "document_type": "invoice",
        "invoice_number": "TF-0892",
        "vendor_name": "TechForge Solutions",
        "invoice_date": "2025-02-03",
        "stated_total": 21050.00,
        "currency": "USD",
        "category_value": "technology",
        "line_item_count": 4,
    },
    "invoice_06.txt": {
        "document_type": "invoice",
        "invoice_number": "SW-2025-0087",
        "vendor_name": "Schmidt & Weber Ingenieurgesellschaft mbH",
        "invoice_date": "2025-03-15",
        "stated_total": 15642.55,
        "currency": "EUR",
        "category_value": "consulting",
        "line_item_count": 3,
    },
    "invoice_07.txt": {
        "document_type": "invoice",
        "invoice_number": None,
        "vendor_name": "Mike's Plumbing & Heating",
        "invoice_date": "2025-03-18",
        "stated_total": 897.50,
        "currency": "USD",
        "category_value": "maintenance",
        "line_item_count": 4,
    },
}
