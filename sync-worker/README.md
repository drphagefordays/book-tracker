# Reading Sync Worker

Zero-knowledge, end-to-end encrypted Cloudflare Worker + D1 profile sync backend shared by **Perihelion** (`perihelion.davidparker.se`) and **Emberglass** (`emberglass.davidparker.se`).

## Live Deployment

- **Endpoint:** `https://reading-sync.davidparker.workers.dev`
- **D1 Database:** `reading-sync-db` (`41bfeea7-55bd-40b9-b9e4-db1616547ae7`, region `WEUR`)

## Security Architecture

- Each browser auto-generates a random high-entropy **Sync Key** (never sent to the Worker).
- The client derives three domain-separated SHA-256 values:
  1. `vaultId` (`SHA-256("reading-sync:v1:id:" + key)`) — lookup key
  2. `writeToken` (`SHA-256("reading-sync:v1:auth:" + key)`) — Bearer token (the Worker stores only `SHA-256(writeToken)` and checks with constant-time comparison)
  3. `encKey` (`SHA-256("reading-sync:v1:enc:" + key)`) — AES-256-GCM encryption key kept strictly in the browser
- Payloads are gzip-compressed and encrypted with a fresh random 96-bit IV per save.
- Updates enforce optimistic concurrency (`expected_version`) so multi-device edits trigger a decrypt → merge → retry flow instead of silently overwriting each other.

## Local Development & Commands

```bash
npm install
npm run types        # regenerate worker-configuration.d.ts from wrangler.jsonc
npm run typecheck    # TypeScript check
npm test             # run unit tests
npm run dev          # local Worker + local simulated D1
npm run deploy       # deploy to Cloudflare Workers
```

### Applying D1 Migrations

```bash
npx wrangler d1 migrations apply reading-sync-db --local
npx wrangler d1 migrations apply reading-sync-db --remote
```
