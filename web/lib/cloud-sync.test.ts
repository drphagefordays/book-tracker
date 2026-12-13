import { describe, it, expect } from "vitest"
import {
  buildMagicSyncLink,
  decryptEnvelope,
  deriveSyncCredentials,
  encryptEnvelope,
  extractSyncKeyFromHash,
  generateSyncKey,
  normalizeSyncKey,
  pullCloudProfile,
  pushCloudProfile,
} from "./cloud-sync"
import type { MemoryFileEnvelope } from "./local-memory"

function makeEnvelope(overrides: Partial<MemoryFileEnvelope> = {}): MemoryFileEnvelope {
  return {
    app: "perihelion",
    schema_version: 1,
    saved_at: "2026-12-13T15:00:00.000Z",
    profile_name: "David",
    preferred_language: "eng",
    state: {
      authorsData: {
        schema_version: 1,
        updated_at: "2026-12-13T15:00:00.000Z",
        authors: [
          {
            id: "adrian-tchaikovsky",
            name: "Adrian Tchaikovsky",
            tier: "core",
            affinity: 1,
            tags: ["space-opera"],
          },
        ],
      },
      tasteData: {
        schema_version: 1,
        updated_at: "2026-12-13T15:00:00.000Z",
        email_threshold: 75,
        tier_base_scores: { core: 70, watchlist: 55, discovery: 40, muted: 0 },
        tag_weights: { "space-opera": { label: "Space Opera", weight: 1.4 } },
        award_boosts: {},
        imprint_boosts: {},
        launch_week_boost: 5,
        feedback_history: [{ date: "2026-12-13", action: "like", target: "book-1" }],
      },
      booksData: {
        schema_version: 1,
        updated_at: "2026-12-13T15:00:00.000Z",
        books: [
          {
            id: "book-1",
            title: "Children of Time",
            author: "Adrian Tchaikovsky",
            author_id: "adrian-tchaikovsky",
            release_date: "2015-06-04",
            tags: ["space-opera"],
            rating: 5,
            reading_status: "read",
            embedding: [0.1, 0.2, 0.3],
          },
        ],
      },
    },
    follows: {
      authors: { "adrian-tchaikovsky": "2026-12-13" },
      series: {},
      known: ["book-1"],
      dates: {},
      seen: [],
    },
    seen_honors: ["book-1:hugo:2016:winner"],
    progression: {
      scale_version: 2,
      points: 420,
      rank_index: 2,
      rank_id: "signal-scout",
      rank_title: "Signal Scout",
      highest_rank_celebrated: 2,
      highest_points_celebrated: 400,
      celebrated_milestones: ["comm-first-signal"],
      updated_at: "2026-12-13T15:00:00.000Z",
    },
    ...overrides,
  }
}

describe("cloud-sync E2E encryption & conflict resolution", () => {
  it("generates, normalizes, and extracts Sync Keys from magic links", () => {
    const key = generateSyncKey()
    expect(key).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){5}$/)
    expect(normalizeSyncKey(key.toLowerCase().replace(/-/g, " "))).toBe(key)

    const link = buildMagicSyncLink(key, "https://perihelion.davidparker.se/")
    expect(link).toContain(`#sync=${key}`)
    expect(extractSyncKeyFromHash(`#sync=${key}`)).toBe(key)
    expect(normalizeSyncKey(link)).toBe(key)
  })

  it("encrypts and decrypts profiles with AES-256-GCM and rejects wrong keys", async () => {
    const key = generateSyncKey()
    const otherKey = generateSyncKey()
    const env = makeEnvelope()

    const creds = await deriveSyncCredentials(key)
    expect(creds.vaultId).toMatch(/^[0-9a-f]{64}$/)
    expect(creds.writeToken).toMatch(/^[0-9a-f]{64}$/)
    expect(creds.vaultId).not.toBe(creds.writeToken)

    const encrypted = await encryptEnvelope(key, env)
    expect(encrypted.ciphertext).not.toContain("Children of Time")
    expect(encrypted.iv.length).toBeGreaterThanOrEqual(16)

    const decrypted = await decryptEnvelope(key, encrypted, "perihelion")
    expect(decrypted.profile_name).toBe("David")
    expect(decrypted.state.booksData.books[0].rating).toBe(5)
    expect(decrypted.progression?.points).toBe(420)
    expect(decrypted.progression?.rank_id).toBe("signal-scout")
    expect(decrypted.progression?.celebrated_milestones).toContain("comm-first-signal")
    // Dense embeddings are stripped before cloud upload to keep vaults compact
    expect(decrypted.state.booksData.books[0].embedding).toBeUndefined()

    await expect(decryptEnvelope(otherKey, encrypted, "perihelion")).rejects.toThrow(/decrypt/i)
  })

  it("resolves 409 version conflicts by decrypting, merging both devices, and retrying", async () => {
    const key = generateSyncKey()
    const remoteEnv = makeEnvelope({
      seen_honors: ["book-remote:nebula:2025:finalist"],
      progression: {
        scale_version: 2,
        points: 810,
        rank_index: 3,
        rank_id: "trajectory-plotter",
        rank_title: "Trajectory Plotter",
        highest_rank_celebrated: 3,
        highest_points_celebrated: 800,
        celebrated_milestones: ["comm-first-signal", "comm-fleet-20"],
        updated_at: "2026-12-13T15:05:00.000Z",
      },
      state: {
        ...makeEnvelope().state,
        authorsData: {
          schema_version: 1,
          updated_at: "2026-12-13T15:05:00.000Z",
          authors: [
            { id: "adrian-tchaikovsky", name: "Adrian Tchaikovsky", tier: "core", affinity: 1, tags: ["space-opera"] },
            { id: "becky-chambers", name: "Becky Chambers", tier: "watchlist", affinity: 0.7, tags: ["cozy-humanist-sf"] },
          ],
        },
      },
    })
    const localEnv = makeEnvelope({
      seen_honors: ["book-local:hugo:2025:winner"],
      progression: {
        scale_version: 2,
        points: 520,
        rank_index: 2,
        rank_id: "signal-scout",
        rank_title: "Signal Scout",
        highest_rank_celebrated: 2,
        highest_points_celebrated: 500,
        celebrated_milestones: ["comm-first-signal", "comm-first-log"],
        updated_at: "2026-12-13T15:06:00.000Z",
      },
    })

    const remoteEncrypted = await encryptEnvelope(key, remoteEnv)
    let remoteVersion = 2
    let latestStored = remoteEncrypted

    const fakeFetch: typeof fetch = async (_input, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET") {
        return new Response(
          JSON.stringify({
            ok: true,
            app: "perihelion",
            version: remoteVersion,
            ...latestStored,
            updated_at: "2026-12-13T15:06:00.000Z",
          }),
          { status: 200 }
        )
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        expected_version: number
        ciphertext: string
        iv: string
        encoding: "aes-gcm-v1" | "aes-gcm-gzip-v1"
      }
      if (body.expected_version !== remoteVersion) {
        return new Response(
          JSON.stringify({
            error: "version_conflict",
            current_version: remoteVersion,
            vault: {
              app: "perihelion",
              version: remoteVersion,
              ...latestStored,
              updated_at: "2026-12-13T15:05:00.000Z",
            },
          }),
          { status: 409 }
        )
      }
      remoteVersion += 1
      latestStored = { ciphertext: body.ciphertext, iv: body.iv, encoding: body.encoding }
      return new Response(
        JSON.stringify({
          ok: true,
          app: "perihelion",
          version: remoteVersion,
          byte_length: body.ciphertext.length,
          updated_at: "2026-12-13T15:06:00.000Z",
        }),
        { status: 200 }
      )
    }

    const pushRes = await pushCloudProfile({
      app: "perihelion",
      syncKey: key,
      envelope: localEnv,
      expectedVersion: 1, // stale compared to remoteVersion=2
      fetchImpl: fakeFetch,
    })

    expect(pushRes.status).toBe("ok")
    if (pushRes.status === "ok") {
      expect(pushRes.version).toBe(3)
      expect(pushRes.mergedEnvelope).toBeDefined()
      const authorIds = pushRes.mergedEnvelope!.state.authorsData.authors.map((a) => a.id)
      expect(authorIds).toContain("adrian-tchaikovsky")
      expect(authorIds).toContain("becky-chambers")
      expect(pushRes.mergedEnvelope!.seen_honors).toEqual(
        expect.arrayContaining(["book-local:hugo:2025:winner", "book-remote:nebula:2025:finalist"])
      )
      expect(pushRes.mergedEnvelope!.progression?.points).toBe(810)
      expect(pushRes.mergedEnvelope!.progression?.rank_index).toBe(3)
      expect(pushRes.mergedEnvelope!.progression?.highest_rank_celebrated).toBe(3)
      expect(pushRes.mergedEnvelope!.progression?.celebrated_milestones).toEqual(
        expect.arrayContaining(["comm-first-signal", "comm-first-log", "comm-fleet-20"])
      )
    }

    const pullRes = await pullCloudProfile({
      app: "perihelion",
      syncKey: key,
      fetchImpl: fakeFetch,
    })
    expect(pullRes.status).toBe("ok")
    if (pullRes.status === "ok") {
      expect(pullRes.version).toBe(3)
      expect(pullRes.envelope.state.authorsData.authors.map((a) => a.id)).toContain("becky-chambers")
    }
  })
})
