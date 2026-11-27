# config.py - Constants and configuration for H9loop Invoice Extraction Agent
import os

# AI Model: Google Gemini
MODEL = "gemini-3.8-flash"

# Gemini API Key
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")

# Global Rule G6: Maximum retries for retryable errors
MAX_RETRIES = 2

# Global Rule G7: High value threshold (in invoice currency, e.g., 50,000 ZAR / USD)
HIGH_VALUE_THRESHOLD = 50000.0

# Paths
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INVOICES_DIR = os.path.join(BASE_DIR, "invoices")
PROMPTS_DIR = os.path.join(BASE_DIR, "prompts")
OUTPUT_DIR = os.path.join(BASE_DIR, "output")
LOCK_FILE = os.path.join(OUTPUT_DIR, "run.lock")

# Tabs / Storage
INVOICES_CSV = os.path.join(OUTPUT_DIR, "invoices_tab.csv")
REVIEW_QUEUE_CSV = os.path.join(OUTPUT_DIR, "review_queue_tab.csv")

# Google Sheets Configuration (Optional for cloud sync)
GOOGLE_SHEET_ID = os.getenv("GOOGLE_SHEET_ID", "")
GOOGLE_SERVICE_ACCOUNT_FILE = os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE", "")

# ANSI console colors
CYAN = "\033[96m"
GREEN = "\033[92m"
YELLOW = "\033[93m"
RED = "\033[91m"
DIM = "\033[2m"
BOLD = "\033[1m"
MAGENTA = "\033[95m"
RESET = "\033[0m"
