const BASE_PATH = process.env.NODE_ENV === "production" ? "/book-tracker" : ""
const SPRITE_VERSION = "v3"

export function spritePath(rel: string): string {
  return `${BASE_PATH}/sprites/${rel}?v=${SPRITE_VERSION}`
}

const SUBGENRE_SPRITE_SET = new Set([
  "hard-sf",
  "space-opera",
  "first-contact",
  "political-imperial-sf",
  "post-human-ai",
  "alien-biology-uplift",
  "climate-sf",
  "near-future-tech",
])

export function subgenreEmblemPath(tag?: string): string | null {
  if (!tag || !SUBGENRE_SPRITE_SET.has(tag)) return null
  return spritePath(`subgenres/${tag}.webp`)
}

export function firstSubgenreEmblem(tags?: string[]): string | null {
  if (!tags?.length) return null
  for (const t of tags) {
    if (SUBGENRE_SPRITE_SET.has(t)) return spritePath(`subgenres/${t}.webp`)
  }
  return null
}

export const REBEL_PATCHES = [
  { id: "patch-1", label: "Orbital Vanguard", src: spritePath("patches/patch-1.webp") },
  { id: "patch-2", label: "Pirate Signal", src: spritePath("patches/patch-2.webp") },
  { id: "patch-3", label: "Shattered Empire", src: spritePath("patches/patch-3.webp") },
  { id: "patch-4", label: "Uplift Syndicate", src: spritePath("patches/patch-4.webp") },
  { id: "patch-5", label: "Zero-G Ring", src: spritePath("patches/patch-5.webp") },
  { id: "patch-6", label: "Perihelion Comet", src: spritePath("patches/patch-6.webp") },
] as const

export function patchSrcById(patchId?: string): string {
  const found = REBEL_PATCHES.find((p) => p.id === patchId)
  return found ? found.src : REBEL_PATCHES[0].src
}
