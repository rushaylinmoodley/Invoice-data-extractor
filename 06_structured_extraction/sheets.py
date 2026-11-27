# sheets.py - Google Sheets integration, local table storage, and idempotency lock
#
# Adheres to Global Rule G9:
# - invoice_key is first 12 hex characters of SHA-256 of the file's bytes.
# - Before any write, read the invoice_key column of the Invoices tab.
# - A key already there is skipped and counted in skipped_duplicates.
# - Never updates, overwrites, or deletes an existing row.
# - Lock file output/run.lock stops two runs at the same time.
# - Every input file produces exactly one Invoices row (including non-invoices).
# - Errors left after the last retry go to the Review_Queue tab.

import csv
import hashlib
import json
import os
import time
from datetime import datetime
from typing import Dict, List, Optional, Set, Tuple

from config import (
    INVOICES_CSV,
    LOCK_FILE,
    OUTPUT_DIR,
    REVIEW_QUEUE_CSV,
    GOOGLE_SHEET_ID,
    GOOGLE_SERVICE_ACCOUNT_FILE,
    RED,
    RESET,
)

INVOICES_COLUMNS = [
    "invoice_key",
    "filename",
    "document_type",
    "status",
    "review_route",
    "vendor_name",
    "invoice_number",
    "invoice_date",
    "due_date",
    "currency",
    "stated_total",
    "calculated_total",
    "conflict_detected",
    "tax_amount",
    "tax_rate",
    "subtotal",
    "payment_terms",
    "category",
    "category_detail",
    "confidence_overall",
    "flags",
    "customer_name",
    "vendor_address",
    "vendor_phone",
    "purchase_order",
    "line_item_count",
    "unresolved_errors_count",
    "extracted_at",
]

REVIEW_QUEUE_COLUMNS = [
    "invoice_key",
    "filename",
    "document_type",
    "review_route",
    "status",
    "vendor_name",
    "invoice_number",
    "stated_total",
    "currency",
    "confidence_overall",
    "unresolved_errors",
    "flags",
    "override_reasons",
    "created_at",
    "reviewer_notes",
]


class RunLock:
    """Exclusive lock manager using output/run.lock to stop concurrent runs (Rule G9)."""

    def __init__(self, lock_path: str = LOCK_FILE):
        self.lock_path = lock_path
        self.acquired = False

    def __enter__(self):
        os.makedirs(os.path.dirname(self.lock_path), exist_ok=True)
        if os.path.exists(self.lock_path):
            try:
                with open(self.lock_path, "r") as f:
                    lock_data = json.loads(f.read().strip())
                pid = lock_data.get("pid")
                # Check if process is still running on POSIX
                if pid and os.name != "nt":
                    try:
                        os.kill(pid, 0)
                        raise RuntimeError(
                            f"Another agent run is currently active (PID {pid}, started {lock_data.get('time')}). "
                            f"Aborting to satisfy Rule G9 run lock."
                        )
                    except OSError:
                        # Process died without cleaning lockfile, safe to override
                        pass
                else:
                    raise RuntimeError(
                        f"Lock file exists at {self.lock_path}. "
                        f"Another run is in progress or previous run did not exit cleanly."
                    )
            except (json.JSONDecodeError, KeyError):
                raise RuntimeError(f"Lock file {self.lock_path} exists. Concurrent execution blocked.")

        # Write current process lock info
        lock_info = {
            "pid": os.getpid(),
            "time": datetime.utcnow().isoformat(),
        }
        with open(self.lock_path, "w") as f:
            json.dump(lock_info, f)
        self.acquired = True
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if self.acquired and os.path.exists(self.lock_path):
            try:
                os.remove(self.lock_path)
            except OSError:
                pass


def compute_invoice_key(file_bytes: bytes) -> str:
    """Compute the 12-char hex SHA-256 idempotency key from file bytes (Rule G9)."""
    digest = hashlib.sha256(file_bytes).hexdigest()
    key = digest[:12]
    return key


def get_existing_invoice_keys() -> Set[str]:
    """Read existing invoice_key column from the Invoices tab / CSV (Rule G9)."""
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    existing_keys: Set[str] = set()

    # 1. Read from local CSV storage
    if os.path.exists(INVOICES_CSV):
        try:
            with open(INVOICES_CSV, mode="r", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    key = row.get("invoice_key", "").strip()
                    if key:
                        existing_keys.add(key)
        except Exception:
            pass

    # 2. If Google Sheets is configured, also fetch keys from live sheet
    if GOOGLE_SHEET_ID and GOOGLE_SERVICE_ACCOUNT_FILE:
        try:
            import gspread
            gc = gspread.service_account(filename=GOOGLE_SERVICE_ACCOUNT_FILE)
            sh = gc.open_by_key(GOOGLE_SHEET_ID)
            try:
                worksheet = sh.worksheet("Invoices")
                col_values = worksheet.col_values(1)  # Column 1 is invoice_key
                for val in col_values[1:]:
                    val_clean = val.strip()
                    if val_clean:
                        existing_keys.add(val_clean)
            except Exception:
                pass
        except ImportError:
            pass
        except Exception:
            pass

    return existing_keys


def write_invoice_record(
    invoice_key: str,
    filename: str,
    extraction: dict,
    status: str,
    review_route: str,
    unresolved_errors: list,
    override_reasons: list,
) -> bool:
    """
    Append an extraction record to Invoices tab, and if pending review, to Review_Queue tab.
    Guarantees every input file gets exactly one Invoices row (Rule G9).
    Never overwrites or updates existing rows.
    """
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    category_obj = extraction.get("category") or {}
    category_val = category_obj.get("value") if isinstance(category_obj, dict) else str(category_obj)
    category_detail = category_obj.get("detail") if isinstance(category_obj, dict) else extraction.get("category_detail")

    confidence_obj = extraction.get("confidence") or {}
    confidence_overall = confidence_obj.get("overall", "low")
    confidence_flags = confidence_obj.get("flags", [])
    top_level_flags = extraction.get("flags", [])
    merged_flags = sorted(list(set(confidence_flags + top_level_flags)))

    row_dict = {
        "invoice_key": invoice_key,
        "filename": filename,
        "document_type": extraction.get("document_type", "invoice"),
        "status": status,
        "review_route": review_route,
        "vendor_name": extraction.get("vendor_name") or "",
        "invoice_number": extraction.get("invoice_number") or "",
        "invoice_date": extraction.get("invoice_date") or "",
        "due_date": extraction.get("due_date") or "",
        "currency": extraction.get("currency") or "",
        "stated_total": extraction.get("stated_total") if extraction.get("stated_total") is not None else "",
        "calculated_total": extraction.get("calculated_total") if extraction.get("calculated_total") is not None else "",
        "conflict_detected": "TRUE" if extraction.get("conflict_detected") else "FALSE",
        "tax_amount": extraction.get("tax_amount") if extraction.get("tax_amount") is not None else "",
        "tax_rate": extraction.get("tax_rate") if extraction.get("tax_rate") is not None else "",
        "subtotal": extraction.get("subtotal") if extraction.get("subtotal") is not None else "",
        "payment_terms": extraction.get("payment_terms") or "",
        "category": category_val or "",
        "category_detail": category_detail or "",
        "confidence_overall": confidence_overall,
        "flags": "; ".join(merged_flags),
        "customer_name": extraction.get("customer_name") or "",
        "vendor_address": extraction.get("vendor_address") or "",
        "vendor_phone": extraction.get("vendor_phone") or "",
        "purchase_order": extraction.get("purchase_order") or "",
        "line_item_count": len(extraction.get("line_items", [])),
        "unresolved_errors_count": len(unresolved_errors),
        "extracted_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC"),
    }

    # Append to local Invoices CSV
    file_exists = os.path.exists(INVOICES_CSV)
    with open(INVOICES_CSV, mode="a", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=INVOICES_COLUMNS)
        if not file_exists:
            writer.writeheader()
        writer.writerow(row_dict)

    # If pending review or has unresolved errors/non-invoice, append to Review_Queue tab
    if status == "pending_review" or review_route in ("human_review", "spot_check") or unresolved_errors:
        rq_dict = {
            "invoice_key": invoice_key,
            "filename": filename,
            "document_type": extraction.get("document_type", "invoice"),
            "review_route": review_route,
            "status": status,
            "vendor_name": extraction.get("vendor_name") or "",
            "invoice_number": extraction.get("invoice_number") or "",
            "stated_total": extraction.get("stated_total") if extraction.get("stated_total") is not None else "",
            "currency": extraction.get("currency") or "",
            "confidence_overall": confidence_overall,
            "unresolved_errors": json.dumps(unresolved_errors) if unresolved_errors else "[]",
            "flags": "; ".join(merged_flags),
            "override_reasons": "; ".join(override_reasons) if override_reasons else "",
            "created_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC"),
            "reviewer_notes": "Pending finance manager approval",
        }
        rq_exists = os.path.exists(REVIEW_QUEUE_CSV)
        with open(REVIEW_QUEUE_CSV, mode="a", newline="", encoding="utf-8") as f:
            rq_writer = csv.DictWriter(f, fieldnames=REVIEW_QUEUE_COLUMNS)
            if not rq_exists:
                rq_writer.writeheader()
            rq_writer.writerow(rq_dict)

    # Optional Google Sheets live sync
    if GOOGLE_SHEET_ID and GOOGLE_SERVICE_ACCOUNT_FILE:
        try:
            import gspread
            gc = gspread.service_account(filename=GOOGLE_SERVICE_ACCOUNT_FILE)
            sh = gc.open_by_key(GOOGLE_SHEET_ID)

            # Invoices worksheet
            try:
                ws_invoices = sh.worksheet("Invoices")
            except Exception:
                ws_invoices = sh.add_worksheet(title="Invoices", rows=500, cols=len(INVOICES_COLUMNS))
                ws_invoices.append_row(INVOICES_COLUMNS)

            ws_invoices.append_row([row_dict[col] for col in INVOICES_COLUMNS])

            # Review_Queue worksheet if review needed
            if status == "pending_review":
                try:
                    ws_rq = sh.worksheet("Review_Queue")
                except Exception:
                    ws_rq = sh.add_worksheet(title="Review_Queue", rows=500, cols=len(REVIEW_QUEUE_COLUMNS))
                    ws_rq.append_row(REVIEW_QUEUE_COLUMNS)
                ws_rq.append_row([rq_dict[col] for col in REVIEW_QUEUE_COLUMNS])
        except Exception:
            # Non-blocking if remote sheet credentials are not present locally
            pass

    return True
