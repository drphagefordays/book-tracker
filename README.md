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
