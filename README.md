# PERIHELION — Sci-Fi Book Release Radar

A dynamic, GitHub Pages-hosted upcoming sci-fi book radar with a weighted Taste Engine, static JSON API, subscribable iCal (`.ics`) & RSS feeds, direct browser-to-GitHub commits, and an automated weekly Antigravity scanner.

## Quick Local Preview

```powershell
cd C:\Users\dapark\Documents\book-tracker
python -m http.server 8765
# Open http://localhost:8765
```

## Deploy to GitHub Pages

1. Create an empty repository on GitHub (e.g. `perihelion`).
2. Push this folder:
   ```powershell
   git remote add origin https://github.com/<your-username>/<repo-name>.git
   git branch -M main
   git push -u origin main
   ```
3. In GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)` → Save**.
4. Your live dashboard, JSON API (`/api/upcoming.json`), Calendar feed (`/releases.ics`), and RSS feed (`/feed.xml`) will be live at `https://<your-username>.github.io/<repo-name>/`.

## Direct Edits from the Dashboard

Click **GitHub Sync & Feeds** in the top bar and paste a fine-grained GitHub Personal Access Token scoped **only** to `Contents: Read and write` on this repository. Your token stays strictly in your browser's `localStorage`.

## Gmail Reply Commands

Reply to any Tuesday digest email with one command per line:

```text
promote Martha Wells
watch Suzanne Palmer
add Ted Chiang
mute Some Author
```

The next Tuesday run parses your reply, updates `data/authors.json`, nudges `data/taste.json`, rebuilds all feeds, and pushes to GitHub.

## Award & Nomination Alerts

Books carry two kinds of award data:

- `awards`: **author pedigree** (the author has won these for earlier work). Shown as "Author pedigree".
- `honors`: **this book's own** wins and nominations, shown as distinct badges: a gold sun for **Won**, an indigo orbit for **Nominated** (finalist / shortlist / longlist).

```json
"honors": [
  {"award": "hugo", "category": "Best Novel", "year": 2028, "result": "nominated",
   "stage": "finalist", "announced": "2028-04-02", "source": "https://…", "detected": "2028-04-03"}
]
```

Award keys: `hugo`, `nebula`, `clarke`, `bsfa`, `locus`, `pkd`, `campbell`, `world-fantasy`, `british-fantasy`, `kitschies`, `le-guin`, `otherwise`, `booker`, `international-booker`, `womens-prize`, `national-book`, `pulitzer` (see `scripts/award_catalog.py` / `web/lib/honors.ts`).

Collecting honors:

```powershell
python scripts/fetch_awards.py          # Wikidata lookup (award received / nominated for) for every tracked book
python scripts/fetch_awards.py --add ann-leckie-by-a-whisker --award hugo --result nominated --stage finalist --year 2028 --category "Best Novel" --source <url>
python scripts/build_feeds.py           # raises alerts for anything new
```

Wikidata lags the award bodies, so the weekly scan should also check announcement pages (Hugo, Nebula, Clarke, BSFA, Locus, PKD, World Fantasy, Booker, Women's Prize) and record honors with `--add`.

How alerts reach you:

- **In the app**: the Awards bell in the header shows unread honors; Award Watch lists them and a toast announces new ones on your next visit.
- **Email**: `api/digest-latest.json` has `email_honor_alerts` and `honor_alerts` (honors raised in the last 7 days). The Tuesday digest should send whenever `email_honor_alerts` is true and lead with those alerts. Books with a fresh honor also get `triggers_email: true`.
- **RSS**: each alert is an item in `feed.xml` (category `award-alert`), so a feed reader can notify you between visits.
- `data/honor_alerts.json` is the ledger of alerts already raised (a nominee that later wins alerts again); `api/honor-alerts.json` publishes it.
