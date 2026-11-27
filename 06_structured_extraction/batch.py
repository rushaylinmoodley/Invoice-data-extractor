# batch.py - Bulk Invoice Extraction for H9loop with Google Gemini
#
# Adheres to:
# - G3: Forced tool_choice to extract_invoice, no extended thinking
# - G5: Validation in code
# - G7: Review routing
# - G9: Idempotency key tracking and Invoices/Review_Queue tab recording
from __future__ import annotations

import json
import os
import time
from typing import Any, Dict, List, Optional, Tuple

try:
    from google import genai
    from google.genai import types
except ImportError:
    genai = None
    types = None

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    def load_dotenv():
        pass

try:
    from rich.console import Console
    console = Console()
except ImportError:
    class DummyConsole:
        def status(self, *args, **kwargs):
            from contextlib import nullcontext
            return nullcontext()
        def print(self, *args, **kwargs):
            print(*args)
    console = DummyConsole()

from config import (
    BOLD,
    CYAN,
    DIM,
    GEMINI_API_KEY,
    GREEN,
    INVOICES_DIR,
    MODEL,
    PROMPTS_DIR,
    RED,
    RESET,
    YELLOW,
)
from data import FEW_SHOT_EXAMPLES
from main import (
    classify_review_need,
    detect_untrusted_instructions,
    extract_invoice,
    format_few_shot_examples,
    validate_extraction,
)
from schema import extract_invoice_schema
from sheets import (
    RunLock,
    compute_invoice_key,
    get_existing_invoice_keys,
    write_invoice_record,
)


def load_extraction_prompt() -> str:
    """Load and format the system prompt with few-shot examples."""
    prompt_path = os.path.join(PROMPTS_DIR, "extraction_prompt.txt")
    with open(prompt_path, "r", encoding="utf-8") as f:
        template = f.read()

    few_shot_text = format_few_shot_examples(FEW_SHOT_EXAMPLES)
    prompt = template.format(few_shot_examples=few_shot_text)
    return prompt


def preview_batch() -> List[str]:
    """Preview batch files without processing."""
    invoice_files = sorted(f for f in os.listdir(INVOICES_DIR) if f.endswith(".txt"))
    print(f"\n{CYAN}{BOLD}H9loop Gemini Batch Preview — {len(invoice_files)} document requests{RESET}\n")
    for filename in invoice_files:
        cid = filename.replace(".txt", "")
        print(f"  {DIM}Invoice ID: {cid:<22} | File: {filename}{RESET}")

    print(f"\n  {DIM}Target Model: {MODEL} (Google Gemini){RESET}")
    print(f"  {DIM}Tool Choice: extract_invoice (Forced - Rule G3){RESET}")
    print(f"  {DIM}Batching: Bulk ingestion with automatic rate pacing and retry{RESET}\n")
    return invoice_files


def run_gemini_bulk_batch() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Execute batch extraction across all invoices using Google Gemini with Rule G9 idempotency.
    """
    invoice_files = sorted(f for f in os.listdir(INVOICES_DIR) if f.endswith(".txt"))
    system_prompt = load_extraction_prompt()

    print(f"\n{CYAN}{BOLD}Starting Gemini Bulk Ingestion ({len(invoice_files)} invoices)...{RESET}\n")

    succeeded = []
    failed = []

    try:
        with RunLock():
            existing_keys = get_existing_invoice_keys()
            skipped_duplicates = 0

            client = genai.Client(api_key=GEMINI_API_KEY) if genai and GEMINI_API_KEY else None

            for filename in invoice_files:
                cid = filename.replace(".txt", "")
                invoice_path = os.path.join(INVOICES_DIR, filename)

                with open(invoice_path, "rb") as f:
                    raw_bytes = f.read()
                raw_text = raw_bytes.decode("utf-8", errors="replace")

                invoice_key = compute_invoice_key(raw_bytes)

                if invoice_key in existing_keys:
                    skipped_duplicates += 1
                    print(f"  {YELLOW}⊘ [Idempotent] {cid:<20} already in Invoices tab, skipped.{RESET}")
                    continue

                try:
                    extraction = extract_invoice(client, raw_text, system_prompt)
                    if extraction:
                        succeeded.append({"custom_id": cid, "extraction": extraction})

                        errors = validate_extraction(extraction, raw_invoice_text=raw_text)
                        review_route, status, override_reasons = classify_review_need(extraction, errors)

                        write_invoice_record(
                            invoice_key=invoice_key,
                            filename=filename,
                            extraction=extraction,
                            status=status,
                            review_route=review_route,
                            unresolved_errors=errors,
                            override_reasons=override_reasons,
                        )
                        existing_keys.add(invoice_key)

                        vendor = extraction.get("vendor_name") or "N/A"
                        stated = extraction.get("stated_total")
                        curr = extraction.get("currency") or ""
                        print(
                            f"  {GREEN}✓ {cid:<20} | {vendor:<30} | {curr} {stated} "
                            f"| Route: {review_route:<12} | Status: {status}{RESET}"
                        )
                    else:
                        failed.append({"custom_id": cid, "reason": "No structured extraction returned"})
                        print(f"  {RED}✗ {cid:<20} | Extraction failed{RESET}")
                except Exception as exc:
                    failed.append({"custom_id": cid, "reason": str(exc)})
                    print(f"  {RED}✗ {cid:<20} | Error: {exc}{RESET}")

                # Gentle pacing between Gemini calls
                time.sleep(0.5)

            print(f"\n{BOLD}Bulk Ingestion Summary (Gemini):{RESET}")
            print(f"  Committed Extractions: {len(succeeded)}")
            print(f"  Skipped Duplicates:    {skipped_duplicates}")
            print(f"  Failed Documents:      {len(failed)}\n")

    except RuntimeError as lock_err:
        print(f"\n{RED}{BOLD}LOCK ERROR during batch write: {lock_err}{RESET}\n")

    return succeeded, failed


def main() -> None:
    print(f"\n{BOLD}H9loop Gemini Bulk Ingestion Pipeline{RESET}\n")
    print(f"  {DIM}1. Preview batch invoices{RESET}")
    print(f"  {DIM}2. Run Gemini bulk ingestion (Invoices & Review_Queue tabs){RESET}")
    print(f"  {DIM}q. Quit{RESET}\n")

    while True:
        try:
            choice = input(f"{CYAN}Batch (Gemini) > {RESET}").strip()
        except (KeyboardInterrupt, EOFError):
            break

        if not choice or choice.lower() in ("q", "quit", "exit"):
            break
        if choice == "1":
            preview_batch()
        elif choice == "2":
            run_gemini_bulk_batch()


if __name__ == "__main__":
    main()
