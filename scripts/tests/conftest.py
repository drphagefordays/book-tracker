import sys
from pathlib import Path

# scripts/ holds flat modules (award_catalog, fetch_awards, build_feeds, ...).
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
