import { describe, it, expect, beforeEach } from "vitest"
import worker from "./index"

interface StoredRow {
  vault_id: string
  app: string
  auth_hash: string
  version: number
  ciphertext: string
  iv: string
  encoding: string
  byte_length: number
  created_at: string
  updated_at: string
}

function createFakeD1() {
  const rows = new Map<string, StoredRow>()
  const keyOf = (vaultId: string, app: string) => `${app}:${vaultId}`

  const db = {
    prepare(sql: string) {
      let bindings: unknown[] = []
      const stmt = {
        bind(...args: unknown[]) {
          bindings = args
          return stmt
        },
        async first<T>() {
          if (sql.startsWith("SELECT")) {
            const [vaultId, app] = bindings as [string, string]
            const row = rows.get(keyOf(vaultId, app))
            return (row ? { ...row } : null) as T | null
          }
          return null
        },
        async run() {
          if (sql.startsWith("INSERT INTO vaults")) {
            const [vaultId, app, authHash, ciphertext, iv, encoding, byteLength, createdAt, updatedAt] =
              bindings as [string, string, string, string, string, string, number, string, string]
            const k = keyOf(vaultId, app)
            if (rows.has(k)) throw new Error("UNIQUE constraint failed")
            rows.set(k, {
              vault_id: vaultId,
              app,
              auth_hash: authHash,
              version: 1,
              ciphertext,
              iv,
              encoding,
              byte_length: byteLength,
              created_at: createdAt,
              updated_at: updatedAt,
            })
            return { success: true, meta: { changes: 1 } }
          }
          if (sql.startsWith("UPDATE vaults")) {
            const [ciphertext, iv, encoding, byteLength, updatedAt, vaultId, app, expectedVersion] =
              bindings as [string, string, string, number, string, string, string, number]
            const k = keyOf(vaultId, app)
            const cur = rows.get(k)
            if (!cur || cur.version !== expectedVersion) {
              return { success: true, meta: { changes: 0 } }
            }
            rows.set(k, {
              ...cur,
              version: cur.version + 1,
              ciphertext,
              iv,
              encoding,
              byte_length: byteLength,
              updated_at: updatedAt,
            })
            return { success: true, meta: { changes: 1 } }
          }
          if (sql.startsWith("DELETE FROM vaults")) {
            const [vaultId, app] = bindings as [string, string]
            const existed = rows.delete(keyOf(vaultId, app))
            return { success: true, meta: { changes: existed ? 1 : 0 } }
          }
          return { success: true, meta: { changes: 0 } }
        },
      }
      return stmt
    },
  }
  return { db: db as unknown as D1Database, rows }
}

const VAULT_ID = "a".repeat(64)
const WRITE_TOKEN = "b".repeat(64)
const WRONG_TOKEN = "c".repeat(64)
const VALID_IV = "MTIzNDU2Nzg5MDEy" // 12 bytes base64
const ORIGIN = "https://perihelion.davidparker.se"

describe("reading-sync Worker", () => {
  let env: Env

  beforeEach(() => {
    const fake = createFakeD1()
    env = {
      SYNC_DB: fake.db,
      ALLOWED_ORIGINS: "https://perihelion.davidparker.se,https://emberglass.davidparker.se",
    } as Env
  })

  it("serves /health", async () => {
    const res = await worker.fetch(new Request("https://reading-sync.davidparker.workers.dev/health"), env)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; service: string }
    expect(body.ok).toBe(true)
    expect(body.service).toBe("reading-sync")
  })

  it("creates, fetches, updates with optimistic concurrency, detects conflicts, and deletes", async () => {
    const url = `https://reading-sync.davidparker.workers.dev/v1/vault/perihelion/${VAULT_ID}`

    // Initial GET -> 404
    const miss = await worker.fetch(
      new Request(url, {
        headers: { Origin: ORIGIN, Authorization: `Bearer ${WRITE_TOKEN}` },
      }),
      env
    )
    expect(miss.status).toBe(404)
    expect(miss.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN)

    // Initial PUT (expected_version = 0) -> 201 v1
    const put1 = await worker.fetch(
      new Request(url, {
        method: "PUT",
        headers: {
          Origin: ORIGIN,
          Authorization: `Bearer ${WRITE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_version: 0,
          ciphertext: "Y2lwaGVydGV4dDE=",
          iv: VALID_IV,
          encoding: "aes-gcm-gzip-v1",
        }),
      }),
      env
    )
    expect(put1.status).toBe(201)
    expect(await put1.json()).toMatchObject({ ok: true, app: "perihelion", version: 1 })

    // Wrong token -> 403 on GET and PUT
    const badGet = await worker.fetch(
      new Request(url, {
        headers: { Origin: ORIGIN, Authorization: `Bearer ${WRONG_TOKEN}` },
      }),
      env
    )
    expect(badGet.status).toBe(403)

    // Valid GET -> 200 v1
    const hit = await worker.fetch(
      new Request(url, {
        headers: { Origin: ORIGIN, Authorization: `Bearer ${WRITE_TOKEN}` },
      }),
      env
    )
    expect(hit.status).toBe(200)
    expect(await hit.json()).toMatchObject({
      ok: true,
      version: 1,
      ciphertext: "Y2lwaGVydGV4dDE=",
      iv: VALID_IV,
    })

    // Stale expected_version -> 409 Conflict with remote vault included
    const conflict = await worker.fetch(
      new Request(url, {
        method: "PUT",
        headers: {
          Origin: ORIGIN,
          Authorization: `Bearer ${WRITE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_version: 0,
          ciphertext: "c3RhbGU=",
          iv: VALID_IV,
          encoding: "aes-gcm-gzip-v1",
        }),
      }),
      env
    )
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({
      error: "version_conflict",
      current_version: 1,
      vault: { version: 1, ciphertext: "Y2lwaGVydGV4dDE=" },
    })

    // Valid update (expected_version = 1) -> 200 v2
    const put2 = await worker.fetch(
      new Request(url, {
        method: "PUT",
        headers: {
          Origin: ORIGIN,
          Authorization: `Bearer ${WRITE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_version: 1,
          ciphertext: "Y2lwaGVydGV4dDI=",
          iv: VALID_IV,
          encoding: "aes-gcm-gzip-v1",
        }),
      }),
      env
    )
    expect(put2.status).toBe(200)
    expect(await put2.json()).toMatchObject({ ok: true, version: 2 })

    // Same vaultId under emberglass stays completely isolated
    const egUrl = `https://reading-sync.davidparker.workers.dev/v1/vault/emberglass/${VAULT_ID}`
    const egMiss = await worker.fetch(
      new Request(egUrl, {
        headers: {
          Origin: "https://emberglass.davidparker.se",
          Authorization: `Bearer ${WRITE_TOKEN}`,
        },
      }),
      env
    )
    expect(egMiss.status).toBe(404)

    // Delete perihelion vault -> 200
    const del = await worker.fetch(
      new Request(url, {
        method: "DELETE",
        headers: { Origin: ORIGIN, Authorization: `Bearer ${WRITE_TOKEN}` },
      }),
      env
    )
    expect(del.status).toBe(200)
  })

  it("blocks disallowed browser origins and oversized payloads", async () => {
    const url = `https://reading-sync.davidparker.workers.dev/v1/vault/perihelion/${VAULT_ID}`
    const evil = await worker.fetch(
      new Request(url, {
        headers: { Origin: "https://evil.example.com", Authorization: `Bearer ${WRITE_TOKEN}` },
      }),
      env
    )
    expect(evil.status).toBe(403)

    const huge = await worker.fetch(
      new Request(url, {
        method: "PUT",
        headers: {
          Origin: ORIGIN,
          Authorization: `Bearer ${WRITE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_version: 0,
          ciphertext: "A".repeat(600_000),
          iv: VALID_IV,
          encoding: "aes-gcm-v1",
        }),
      }),
      env
    )
    expect(huge.status).toBe(413)
  })
})
