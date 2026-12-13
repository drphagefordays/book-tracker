/*
 * Zero-cost, browser-native live author search & book catalog fetcher.
 *
 * Uses two CORS-enabled public endpoints that require zero API keys and zero
 * paid AI:
 *   1. Open Library Author Search & Works Search (millions of authors worldwide)
 *   2. Apple Books / iTunes Search API (exact ISO release dates including
 *      pre-orders, crisp 600x600 cover artwork, and synopses)
 *
 * Works smoothly for any genre ecosystem (Sci-Fi/Speculative in Perihelion or
 * Fantasy/Mystery/Romantasy in EMBERGLASS) by matching raw subjects against
 * the active app's known tags while preserving clean fluid tags for newly
 * introduced genres.
 */
import type { Author, AuthorTier, BookRecord } from "./types"
import { authorMatches, normalize, stripSeriesSuffix, toIsbn13 } from "./covers"
import { nameTokens, sameAuthor } from "./follows"
import { fnv1a } from "./model"
import { localIsoDate, slugify } from "./scoring"

export interface LiveAuthorHit {
  key: string
  name: string
  topWork?: string
  workCount: number
  subjects: string[]
  alternateNames?: string[]
}

export type EditionLanguage =
  | "eng"
  | "swe"
  | "nor"
  | "dan"
  | "fin"
  | "ice"
  | "spa"
  | "fre"
  | "ger"
  | "por"
  | "ita"
  | "jpn"
  | "all"

export interface EditionLanguageOption {
  code: EditionLanguage
  label: string
  shortLabel: string
  group: "default" | "nordic" | "more" | "all"
  /** Open Library ISO 639-2 language codes accepted for this selection. */
  olCodes: readonly string[]
  /** Primary Open Library query parameter value (omitted when "all"). */
  olQueryCode?: string
  appleCountry: string
  appleLang: string
}

export const DEFAULT_EDITION_LANGUAGE: EditionLanguage = "eng"

export const EDITION_LANGUAGES: readonly EditionLanguageOption[] = [
  { code: "eng", label: "English (Default)", shortLabel: "English", group: "default", olCodes: ["eng"], olQueryCode: "eng", appleCountry: "US", appleLang: "en_us" },
  { code: "swe", label: "Swedish (Svenska)", shortLabel: "Swedish", group: "nordic", olCodes: ["swe"], olQueryCode: "swe", appleCountry: "SE", appleLang: "sv_se" },
  { code: "nor", label: "Norwegian (Norsk)", shortLabel: "Norwegian", group: "nordic", olCodes: ["nor", "nob", "nno"], olQueryCode: "nor", appleCountry: "NO", appleLang: "nb_no" },
  { code: "dan", label: "Danish (Dansk)", shortLabel: "Danish", group: "nordic", olCodes: ["dan"], olQueryCode: "dan", appleCountry: "DK", appleLang: "da_dk" },
  { code: "fin", label: "Finnish (Suomi)", shortLabel: "Finnish", group: "nordic", olCodes: ["fin"], olQueryCode: "fin", appleCountry: "FI", appleLang: "fi_fi" },
  { code: "ice", label: "Icelandic (Íslenska)", shortLabel: "Icelandic", group: "nordic", olCodes: ["ice", "isl"], olQueryCode: "ice", appleCountry: "IS", appleLang: "is_is" },
  { code: "spa", label: "Spanish (Español)", shortLabel: "Spanish", group: "more", olCodes: ["spa"], olQueryCode: "spa", appleCountry: "ES", appleLang: "es_es" },
  { code: "fre", label: "French (Français)", shortLabel: "French", group: "more", olCodes: ["fre", "fra"], olQueryCode: "fre", appleCountry: "FR", appleLang: "fr_fr" },
  { code: "ger", label: "German (Deutsch)", shortLabel: "German", group: "more", olCodes: ["ger", "deu"], olQueryCode: "ger", appleCountry: "DE", appleLang: "de_de" },
  { code: "por", label: "Portuguese (Português)", shortLabel: "Portuguese", group: "more", olCodes: ["por"], olQueryCode: "por", appleCountry: "BR", appleLang: "pt_br" },
  { code: "ita", label: "Italian (Italiano)", shortLabel: "Italian", group: "more", olCodes: ["ita"], olQueryCode: "ita", appleCountry: "IT", appleLang: "it_it" },
  { code: "jpn", label: "Japanese (日本語)", shortLabel: "Japanese", group: "more", olCodes: ["jpn"], olQueryCode: "jpn", appleCountry: "JP", appleLang: "ja_jp" },
  { code: "all", label: "All Languages (Deduplicated)", shortLabel: "All", group: "all", olCodes: [], appleCountry: "US", appleLang: "en_us" },
]

const EDITION_LANG_MAP = new Map<EditionLanguage, EditionLanguageOption>(
  EDITION_LANGUAGES.map((o) => [o.code, o])
)

export function normalizeEditionLanguage(raw: unknown): EditionLanguage {
  if (typeof raw === "string") {
    const k = raw.trim().toLowerCase()
    if (EDITION_LANG_MAP.has(k as EditionLanguage)) return k as EditionLanguage
    if (k === "nob" || k === "nno") return "nor"
    if (k === "isl") return "ice"
    if (k === "fra") return "fre"
    if (k === "deu") return "ger"
  }
  return DEFAULT_EDITION_LANGUAGE
}

export function getEditionLanguageOption(lang?: EditionLanguage): EditionLanguageOption {
  return EDITION_LANG_MAP.get(lang ?? DEFAULT_EDITION_LANGUAGE) ?? EDITION_LANGUAGES[0]
}

/**
 * Accent-folding, non-Latin-safe author ID.
 * - "Derek Künsken" -> "derek-kunsken" (matches curated authors.json)
 * - "V. E. Schwab" / "V.E. Schwab" -> "v-e-schwab"
 * - Non-Latin names like "刘慈欣" -> deterministic "author-<hex>" (never collides on "item")
 */
export function canonicalAuthorId(name: string, fallbackKey?: string): string {
  const folded = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
  if (folded) return folded
  const seed = (fallbackKey || name).trim()
  return `author-${fnv1a(seed || "unknown").toString(16).padStart(8, "0")}`
}

/**
 * Match a candidate author name against a curated/existing roster using
 * alias- and initials-aware linkage (`sameAuthor`) so Open Library picks
 * inherit canonical IDs, notable works, aliases, and `similar_to` edges.
 */
export function findCanonicalAuthor(
  name: string,
  catalogAuthors: readonly Author[],
  alternateNames: readonly string[] = []
): Author | undefined {
  const clean = name.trim()
  if (!clean) return undefined
  const cid = canonicalAuthorId(clean)
  const probe = { id: cid, name: clean, aliases: [...alternateNames] }
  return catalogAuthors.find((a) => a.id === cid || sameAuthor(probe, a, [...catalogAuthors]))
}

const JUNK_TITLE_RE =
  /\b(box\s*set|boxed\s*set|omnibus|complete\s*series|collection\s*of|collection\s*set|set\s+of\s+\d+\s+books?|\d+\s+books?\s+collection|study\s*guide|summary\s*of|reading\s*guide|workbook|coloring\s*book|trivia|companion\s*guide|annotated\s*guide|cliff\s*notes|gift\s*card|activation\s*guide|large\s+print|3-book|4-book|5-book|trilogy\s*set|bundle|2-in-1|3-in-1)\b/i

const GENERIC_SUBJECTS = new Set([
  "fiction",
  "books",
  "general",
  "literature",
  "novels",
  "english",
  "american",
  "british",
  "nyt",
  "new york times bestseller",
  "protected daisy",
  "accessible book",
  "in library",
  "lending library",
  "internet archive wishlist",
  "open library staff picks",
  "large type books",
  "audiobooks",
  "ebooks",
  "reading level",
  "juvenile fiction",
  "young adult fiction",
])

/** Strip HTML tags & decode basic entities from Apple Books descriptions. */
function cleanSynopsis(raw?: string): string | undefined {
  if (!raw) return undefined
  const text = raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#xa0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim()
  if (text.length < 24) return undefined
  return text.length > 520 ? `${text.slice(0, 517).trimEnd()}…` : text
}

const TAG_KEYWORDS: [string, RegExp][] = [
  // Perihelion 11 base subgenres + common SF motifs
  ["hard-sf", /\b(hard\s*science\s*fiction|astrophysics|physics|engineering|orbital|astronaut|mars|lunar)\b/i],
  ["space-opera", /\b(space\s*opera|interstellar|galactic|starships?|space\s*warfare|space\s*exploration|space\s*colonies)\b/i],
  ["first-contact", /\b(first\s*contact|aliens?|extraterrestrial|xenobiology|life\s*on\s*other\s*planets)\b/i],
  ["political-imperial-sf", /\b(galactic\s*empire|imperial|diplomacy|political\s*fiction|espionage|rebellion|colonialism)\b/i],
  ["near-future-tech", /\b(near\s*future|cyberpunk|hackers?|surveillance|techno-thriller|robotics|economics|cryptography)\b/i],
  ["post-human-ai", /\b(artificial\s*intelligence|post-?human|transhuman|cyborgs?|androids?|virtual\s*reality|mind\s*upload|sentient\s*ship)\b/i],
  ["alien-biology-uplift", /\b(alien\s*biology|uplift|evolution|genetics|biotechnology|biopunk|xenobiology|octopus|non-?human)\b/i],
  ["climate-sf", /\b(climate\s*fiction|cli-fi|ecological|ecology|terraforming|global\s*warming|environmental|post-apocalyptic)\b/i],
  ["cosmology", /\b(cosmology|deep\s*time|far\s*future|megastructure|multiverse|time\s*travel|singularity|astrophysics)\b/i],
  ["cozy-humanist-sf", /\b(cozy\s*science\s*fiction|found\s*family|humanist|hopepunk|slice\s*of\s*life|utopia)\b/i],
  ["speculative-history", /\b(alternate\s*history|speculative\s*history|philosophical|parallel\s*universe|historical\s*science\s*fiction)\b/i],
  ["biopunk-ecology", /\b(biopunk|bio-?architecture|fungal|botanical|mycolog|mutagen|genetics|biotechnology|plague|pandemic|biosphere)\b/i],
  ["cyberpunk-noir", /\b(cyberpunk|orbital\s*noir|memory\s*forensic|corporate\s*espionage|assassin|hackers?|neon|heist|noir)\b/i],
  ["temporal-paradox", /\b(time\s*travel|time-?slip|temporal|chronal|timeline|multiverse|alternate\s*universe|paradox)\b/i],
  ["weird-slipstream", /\b(weird\s*fiction|new\s*weird|slipstream|surreal|uncanny|cosmic\s*horror|labyrinth)\b/i],
  ["solarpunk-futures", /\b(solarpunk|regenerative|watershed|ecological\s*engineering|eco-?utopia|sustainable\s*future|commons)\b/i],
  ["science-fantasy", /\b(science\s*fantasy|dying\s*earth|necromanc|mythic\s*science|sword\s*and\s*planet|space\s*fantasy)\b/i],
  ["cyberpunk", /\b(cyberpunk|artificial\s*intelligence|hackers?|virtual\s*reality|transhuman)\b/i],
  ["military-sf", /\b(military\s*science\s*fiction|space\s*marines?|warfare)\b/i],
  ["literary-sf", /\b(literary\s*science\s*fiction|speculative\s*fiction|dystopia|utopia|science\s*fiction|sci-fi)\b/i],
  ["biopunk", /\b(biopunk|genetics|biotechnology|plague|pandemic)\b/i],
  ["time-travel", /\b(time\s*travel|multiverse|alternate\s*universe)\b/i],
  ["weird-fiction", /\b(weird\s*fiction|new\s*weird|surreal|cosmic\s*horror)\b/i],
  ["near-future", /\b(near\s*future|techno-thriller|future\s*history)\b/i],

  // EMBERGLASS tags
  ["dark-romantasy", /\b(romantasy|romantic\s*fantasy|fantasy\s*romance|dark\s*romance)\b/i],
  ["dragons-mythic-beasts", /\b(dragon|dragons|wyrm|epic\s*fantasy|high\s*fantasy)\b/i],
  ["elemental-spellcraft", /\b(magic|wizards?|witches?|sorcer|alchem|fantasy)\b/i],
  ["arcane-mystery", /\b(occult|supernatural\s*mystery|paranormal\s*mystery|urban\s*fantasy)\b/i],
  ["locked-room-puzzle", /\b(locked\s*room|detective|whodunit|murder\s*mystery)\b/i],
  ["cozy-whodunit", /\b(cozy\s*mystery|amateur\s*sleuth|mystery)\b/i],
  ["cozy-tavern-hearth", /\b(cozy\s*fantasy|tavern|slice\s*of\s*life)\b/i],
  ["whimsical-folklore", /\b(folklore|fairy\s*tale|faerie|mythology)\b/i],
  ["bibliomystery", /\b(booksellers?|librarians?|libraries|manuscripts?|bookshops?)\b/i],
  ["gaslamp-manners", /\b(steampunk|gaslamp|victorian|regency|alternate\s*history)\b/i],
  ["historical-mystery", /\b(historical\s*mystery|historical\s*fiction|historical)\b/i],
  ["atmospheric-noir", /\b(gothic|noir|dark\s*fantasy|horror|thriller|crime)\b/i],
]

export function mapSubjectsToTags(rawSubjects: string[], knownTagKeys: string[]): string[] {
  const known = new Set(knownTagKeys)
  const joined = rawSubjects.join(" · ")
  const matched: string[] = []

  for (const [tag, re] of TAG_KEYWORDS) {
    if (known.has(tag) && re.test(joined) && !matched.includes(tag)) {
      matched.push(tag)
      if (matched.length >= 3) break
    }
  }

  if (matched.length === 0) {
    for (const raw of rawSubjects) {
      const clean = raw.replace(/^fiction,\s*/i, "").trim()
      const norm = clean.toLowerCase()
      if (!clean || clean.length < 3 || clean.length > 26 || GENERIC_SUBJECTS.has(norm)) continue
      if (/[0-9()]/.test(clean)) continue
      const slug = slugify(clean)
      if (slug && !matched.includes(slug)) {
        matched.push(slug)
        if (matched.length >= 2) break
      }
    }
  }

  return matched
}

function hitRelevanceRank(hit: LiveAuthorHit, qNorm: string, qTokens: string[]): number {
  const nNorm = normalize(hit.name)
  if (nNorm === qNorm) return 4
  if (nNorm.startsWith(qNorm)) return 3
  const alts = (hit.alternateNames ?? []).map(normalize)
  if (alts.some((a) => a === qNorm || a.startsWith(qNorm))) return 2
  const nTokens = nameTokens(hit.name)
  if (qTokens.length > 0 && qTokens.every((qt) => nTokens.some((nt) => nt.startsWith(qt)))) return 2
  if (nNorm.includes(qNorm)) return 1
  return 0
}

/**
 * Live global author search against Open Library (millions of authors, $0, CORS *).
 * Deduplicates variant spellings ("T. Kingfisher" / "T Kingfisher"), preserves
 * alternate names for downstream book matching, and throws on network/HTTP errors
 * so UI surfaces can offer retry + Add Exact fallback instead of failing silently.
 */
export async function searchAuthorsLive(
  query: string,
  signal?: AbortSignal
): Promise<LiveAuthorHit[]> {
  const trimmed = query.trim()
  if (trimmed.length < 2) return []

  const url = `https://openlibrary.org/search/authors.json?q=${encodeURIComponent(trimmed)}&limit=16`
  const res = await fetch(url, { signal })
  if (!res.ok) {
    throw new Error(`Open Library returned ${res.status}`)
  }

  const data = (await res.json()) as {
    docs?: {
      key?: string
      name?: string
      alternate_names?: string[]
      top_work?: string
      work_count?: number
      top_subjects?: string[]
    }[]
  }

  const qNorm = normalize(trimmed)
  const qTokens = nameTokens(trimmed)
  const deduped = new Map<string, LiveAuthorHit>()

  for (const d of data.docs ?? []) {
    const name = d.name?.trim()
    if (!name) continue
    const workCount = Number(d.work_count ?? 0)
    const nNorm = normalize(name)
    const isStrongNameMatch = nNorm === qNorm || nNorm.startsWith(qNorm)
    if (workCount <= 0 && !d.top_work && !isStrongNameMatch) continue

    const tokenKey = nameTokens(name).join(" ") || canonicalAuthorId(name, d.key)
    const subjects = (d.top_subjects ?? [])
      .map((s) => s.trim())
      .filter((s) => s && !GENERIC_SUBJECTS.has(s.toLowerCase()))
      .slice(0, 6)
    const alternateNames = (d.alternate_names ?? [])
      .map((s) => s.trim())
      .filter((s) => s && s.toLowerCase() !== name.toLowerCase())
      .slice(0, 6)

    const existing = deduped.get(tokenKey)
    if (!existing) {
      deduped.set(tokenKey, {
        key: d.key ?? canonicalAuthorId(name),
        name,
        topWork: d.top_work?.trim(),
        workCount,
        subjects,
        alternateNames: alternateNames.length > 0 ? alternateNames : undefined,
      })
    } else if (workCount > existing.workCount || (!existing.topWork && d.top_work)) {
      const mergedSubjects = [...new Set([...subjects, ...existing.subjects])].slice(0, 6)
      const mergedAlts = [
        ...new Set([
          ...alternateNames,
          ...(existing.alternateNames ?? []),
          ...(existing.name.toLowerCase() !== name.toLowerCase() ? [existing.name] : []),
        ]),
      ].slice(0, 8)
      deduped.set(tokenKey, {
        key: d.key ?? existing.key,
        name,
        topWork: d.top_work?.trim() ?? existing.topWork,
        workCount: Math.max(workCount, existing.workCount),
        subjects: mergedSubjects,
        alternateNames: mergedAlts.length > 0 ? mergedAlts : undefined,
      })
    } else {
      const mergedSubjects = [...new Set([...existing.subjects, ...subjects])].slice(0, 6)
      const mergedAlts = [
        ...new Set([
          ...(existing.alternateNames ?? []),
          ...alternateNames,
          ...(name.toLowerCase() !== existing.name.toLowerCase() ? [name] : []),
        ]),
      ].slice(0, 8)
      deduped.set(tokenKey, {
        ...existing,
        topWork: existing.topWork ?? d.top_work?.trim(),
        subjects: mergedSubjects,
        alternateNames: mergedAlts.length > 0 ? mergedAlts : undefined,
      })
    }
  }

  return [...deduped.values()]
    .sort((a, b) => {
      const rankDiff = hitRelevanceRank(b, qNorm, qTokens) - hitRelevanceRank(a, qNorm, qTokens)
      if (rankDiff !== 0) return rankDiff
      return b.workCount - a.workCount || a.name.localeCompare(b.name)
    })
    .slice(0, 8)
}

const NON_LATIN_SCRIPT_RE =
  /[\u0400-\u052F\u0600-\u06FF\u0590-\u05FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/

const FOREIGN_EDITION_MARKER_RE =
  /\b(edici[oó]n|edicion|[eé]dition\s+(?:anniversaire|collector|illustr[eé]e|int[eé]grale|fran[cç]aise|de\s+luxe|poche|broch[eé]e|sp[eé]ciale)|ausgabe|sonderausgabe|taschenbuch|romanzo|edizione|edi[cç][aã]o|utg[åa]va|upplaga|pocketutg[åa]va|utgave|udgave|painos|[úu]tg[áa]fa|tome\s+\d+|band\s+\d+|teil\s+\d+|del\s+\d+|bask[ıi]|cilt\s+\d+|vers[ií][oó]n\s+en\s+espa[nñ]ol|en\s+espa[nñ]ol|en\s+fran[cç]ais|auf\s+deutsch|p[åa]\s+svenska|p[åa]\s+norsk|p[åa]\s+dansk|(?:spanish|french|german|italian|portuguese|swedish|norwegian|danish|finnish|icelandic|turkish|polish|dutch|russian|japanese|korean|chinese)\s+edition)\b/i

const HARD_NON_ENGLISH_CHAR_RE = /[ßğşıİ¿¡ñçãõłśźćżńąęčšžřěůďťňýőűșțđðþÐÞ]/
const UMLAUT_OR_NORDIC_CHAR_RE = /[äöüåøáíúóÄÖÜÅØÁÍÚÓ]/

const FOREIGN_PHRASE_RE =
  /(?:^(?:der|das|ein|eine|einen|einem|los|las|une|des|gli|della|delle|ett)\s+|\b(?:in|an|aus|auf|mit|von|f[üu]r|[üu]ber|durch|unter|gegen|nach|vor|bei|zum|zur)\s+(?:der|die|das|dem|den|ein|eine|einem|einer)\b|\bdie\s+(?:verwandlung|welt|zeit|nacht|stadt|erde|zukunft|maschine|menschen|chronik|geschichte|drachen|schatten)\b|\b(?:de\s+la|de\s+los|de\s+las|en\s+el|en\s+la|por\s+el|por\s+la|con\s+el|con\s+la|para\s+el|para\s+la|dans\s+le|dans\s+la|sur\s+le|sur\s+la|pour\s+le|pour\s+la|avec\s+le|avec\s+la|et\s+le|et\s+la)\b)/i

const FOREIGN_TITLE_STOPWORDS: Record<string, Set<string>> = {
  spa: new Set(["el", "la", "los", "las", "del", "una", "por", "para", "con", "sobre", "entre", "sin", "historia", "secreta", "bosque", "oscuro", "trilla", "dia", "día", "viento", "verdad", "imperio", "camino", "reyes", "palabras", "radiantes"]),
  fre: new Set(["les", "des", "une", "dans", "pour", "avec", "sur", "sous", "chez", "entre", "sans", "tome", "histoire", "secrète", "forêt", "sombre", "vent", "vérité", "empire", "voie", "rois"]),
  ger: new Set(["der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "und", "oder", "nicht", "mit", "von", "aus", "für", "durch", "über", "flammengeküsst", "schatten", "sturm", "könig", "drachen", "dunkel", "verwandlung", "friedenskrieg", "realzeit", "gestrandet"]),
  tur: new Set(["ve", "bir", "ile", "için", "rüzgar", "hakikat", "gölge", "kılıç", "ejderha"]),
  por: new Set(["os", "as", "dos", "das", "uma", "com", "para", "pelo", "pela", "história", "secreta", "floresta", "sombria"]),
  ita: new Set(["gli", "degli", "delle", "della", "dello", "nella", "nelle", "con", "senza", "storia", "segreta", "foresta", "oscura"]),
  pol: new Set(["i", "w", "na", "do", "od", "po", "za", "pod", "nad", "przez", "bez", "dla", "jak", "nie", "się", "zwane", "zwany", "zwana", "pokojem", "pustkowie", "miasto", "świat", "wojna", "gwiazd", "czasu", "ciemny", "las"]),
  ces: new Set(["a", "v", "na", "do", "od", "po", "za", "pro", "při", "před", "bez", "nad", "pod", "mezi", "poslední", "posledná", "šanca", "šance", "výdech", "svět", "hvězd", "válka", "město", "temný", "pohár", "skazy"]),
  hun: new Set(["és", "más", "egy", "az", "nem", "vagy", "novellák", "méregpohár", "kilégzés", "sötét", "erdő", "szárny", "tűz", "vihar", "király", "árnyék", "világ"]),
  swe: new Set(["och", "att", "det", "som", "med", "från", "inte", "eller", "för", "ett", "på", "av", "till", "den", "de", "skugga", "mörker", "stjärna", "värld"]),
  nor: new Set(["og", "det", "som", "med", "fra", "ikke", "eller", "for", "til", "på", "av", "en", "et", "skygge", "mørke"]),
  fin: new Set(["ja", "on", "ei", "että", "kun", "tai", "mutta", "niin", "oli", "hän", "tämä", "varjo", "pimeys"]),
  ice: new Set(["og", "að", "er", "ekki", "sem", "við", "fyrir", "frá", "það", "til", "með", "skuggi"]),
}

const ENGLISH_SYNOPSIS_WORDS = new Set([
  "the", "and", "of", "to", "in", "is", "with", "for", "that", "his", "her", "their", "from", "into", "when", "who", "this", "but", "are", "was", "from", "have", "world",
])

const FOREIGN_SYNOPSIS_GROUPS: readonly Set<string>[] = [
  new Set(["der", "die", "das", "und", "ein", "eine", "mit", "ist", "von", "nicht", "auf", "für", "sich", "dem", "den"]),
  new Set(["el", "la", "los", "las", "del", "que", "con", "una", "por", "para", "como", "más", "sus", "pero", "está"]),
  new Set(["le", "la", "les", "des", "une", "dans", "pour", "avec", "est", "qui", "que", "sur", "pas", "plus", "mais"]),
  new Set(["ve", "bir", "ile", "için", "olan", "olarak", "daha", "bu", "da", "de"]),
  new Set(["och", "att", "det", "som", "med", "för", "är", "inte", "från", "eller", "har", "till", "på", "den", "ett"]),
  new Set(["og", "det", "som", "med", "fra", "ikke", "eller", "til", "på", "har", "er", "av", "en", "et"]),
  new Set(["ja", "on", "ei", "että", "kun", "tai", "mutta", "niin", "oli", "hän", "tämä", "joka", "ovat"]),
  new Set(["og", "að", "er", "ekki", "sem", "við", "fyrir", "frá", "það", "til", "með", "en", "um"]),
  new Set(["il", "la", "di", "che", "con", "una", "per", "nel", "della", "non", "del", "più", "sono", "gli"]),
  new Set(["os", "as", "do", "da", "dos", "das", "que", "com", "uma", "para", "não", "mais", "como", "por"]),
]

function extractLowerWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}]+/gu) ?? []
}

function hasForeignTitleSignal(fragment: string): boolean {
  if (!fragment.trim()) return false
  if (NON_LATIN_SCRIPT_RE.test(fragment)) return true
  if (FOREIGN_EDITION_MARKER_RE.test(fragment)) return true
  if (HARD_NON_ENGLISH_CHAR_RE.test(fragment)) return true
  if (FOREIGN_PHRASE_RE.test(fragment.trim())) return true

  const words = extractLowerWords(fragment)
  if (words.length === 0) return false

  const hasUmlautNordic = UMLAUT_OR_NORDIC_CHAR_RE.test(fragment)
  for (const group of Object.values(FOREIGN_TITLE_STOPWORDS)) {
    let hits = 0
    for (const w of words) {
      if (group.has(w)) hits++
    }
    if (hits >= 2) return true
    if (hasUmlautNordic && hits >= 1) return true
  }

  // Catch compound German/Nordic words with umlauts/nordic chars (e.g. "Flammengeküsst", "Världens")
  if (hasUmlautNordic && words.some((w) => w.length >= 9 && UMLAUT_OR_NORDIC_CHAR_RE.test(w))) {
    return true
  }

  return false
}

/**
 * Check whether an Open Library doc's `language` metadata allows the chosen edition language.
 */
export function olLanguageMatches(
  docLanguages: readonly string[] | undefined,
  language: EditionLanguage = DEFAULT_EDITION_LANGUAGE
): boolean {
  if (language === "all") return true
  if (!docLanguages || docLanguages.length === 0) return true
  const allowed = new Set(getEditionLanguageOption(language).olCodes)
  const normalized = docLanguages
    .map((l) => l.replace(/^\/languages\//i, "").trim().toLowerCase())
    .filter(Boolean)
  if (normalized.length === 0) return true
  return normalized.some((code) => allowed.has(code))
}

/**
 * Detect untagged foreign-language editions / translations when English is requested.
 * Never invoked when the reader chooses a non-English language or "all".
 */
export function isLikelyNonEnglishEdition(rawTitle: string, synopsis?: string): boolean {
  if (hasForeignTitleSignal(rawTitle)) return true

  // Bilingual slash titles like "Bosque Oscuro / The Dark Forest" or "El día de la Trilla / Threshing Day"
  if (rawTitle.includes("/")) {
    const halves = rawTitle.split("/").map((p) => p.trim()).filter(Boolean)
    if (halves.length >= 2 && halves.some((h) => hasForeignTitleSignal(h))) return true
  }

  // Synopsis heuristic (for Apple Books US store foreign editions with clean/shared titles)
  if (synopsis && synopsis.length >= 45) {
    if (NON_LATIN_SCRIPT_RE.test(synopsis)) return true
    const words = extractLowerWords(synopsis).slice(0, 80)
    let engHits = 0
    for (const w of words) {
      if (ENGLISH_SYNOPSIS_WORDS.has(w)) engHits++
    }
    if (engHits <= 2) {
      for (const group of FOREIGN_SYNOPSIS_GROUPS) {
        let foreignHits = 0
        for (const w of words) {
          if (group.has(w)) foreignHits++
        }
        if (foreignHits >= 3) return true
      }
    }
  }

  return false
}

const EDITION_SUFFIX_RE =
  /\s*(?:[:,\-–—]\s*|\(|\s+)(?:(?:in\s+)?large\s+print|(?:the\s+)?(?:illustrated|special|collector'?s?|anniversary|deluxe|folio|limited|expanded|revised|updated|complete|definitive|unabridged|abridged|large\s+print|hardcover|paperback|mass\s+market|trade\s+paperback|ebook|e-book|digital|audio|tie-in|movie\s+tie-in|netflix|signed|exclusive|uk|us|international|10th|20th|25th|50th)\s+(?:edition|print|printing|version|release|volume|book)|unabridged|abridged|edition\s+anniversaire|edici[oó]n\s+ilustrada|sonderausgabe)\)?\s*$|\s*(?:[:,\-–—]\s*|\()(?:a\s+novel|a\s+novella|novel|novella)\)?\s*$/i

/** Strip trailing series parens AND common edition suffixes ("Illustrated Edition", "Large Print", "A Novel"). */
export function stripEditionSuffix(title: string): string {
  let t = stripSeriesSuffix(title).trim()
  for (let i = 0; i < 4; i++) {
    const next = t.replace(EDITION_SUFFIX_RE, "").trim()
    if (!next || next === t) break
    t = next
  }
  return t
}

/** Normalized work key for deduplication: strips edition suffixes and leading articles ("The Dark Forest" == "Dark Forest"). */
export function canonicalWorkTitle(title: string): string {
  const cleaned = stripEditionSuffix(title)
  const norm = normalize(cleaned)
  const noArticle = norm.replace(/^(?:the|a|an)\s+/, "").trim()
  return noArticle.length >= 3 ? noArticle : norm
}

function shortWorkTitle(title: string): string | null {
  const cleaned = stripEditionSuffix(title)
  const idx = cleaned.indexOf(":")
  if (idx < 0) return null
  const head = cleaned.slice(0, idx).trim()
  const key = canonicalWorkTitle(head)
  const wordCount = key.split(" ").filter(Boolean).length
  return wordCount >= 2 || key.length >= 8 ? key : null
}

/** All deduplication keys identifying one work (ISBN-13, OL work id, canonical title, subtitle-less title). */
export function workDedupeKeys(
  author: string,
  title: string,
  extra?: { olWork?: string; isbn13?: string }
): string[] {
  const keys: string[] = []
  if (extra?.isbn13) keys.push(`isbn:${extra.isbn13}`)
  if (extra?.olWork) keys.push(`ol:${extra.olWork.toUpperCase()}`)
  const authorNorm = normalize(author)
  const canon = canonicalWorkTitle(title)
  if (canon.length >= 2) keys.push(`title:${authorNorm}::${canon}`)
  const short = shortWorkTitle(title)
  if (short && short !== canon) keys.push(`title:${authorNorm}::${short}`)
  return keys
}

interface RawCandidate {
  title: string
  cleanTitle: string
  normTitle: string
  author: string
  releaseDate: string
  releaseYear: number | null
  coverUrl?: string
  synopsis?: string
  pages?: number
  isbn13?: string
  imprint?: string
  olWork?: string
  url?: string
  subjects: string[]
  source: "apple" | "openlibrary"
}

function mergeRawCandidatePair(cur: RawCandidate, hit: RawCandidate): RawCandidate {
  // Prefer full article title ("The Dark Forest" over "Dark Forest"), otherwise prefer cleaner shorter title without subtitle
  const curClean = cur.cleanTitle
  const hitClean = hit.cleanTitle
  let chosenTitle = curClean
  if (/^(?:the|a|an)\s+/i.test(hitClean) && !/^(?:the|a|an)\s+/i.test(curClean) && canonicalWorkTitle(hitClean) === canonicalWorkTitle(curClean)) {
    chosenTitle = hitClean
  } else if (
    hitClean.length >= 3 &&
    hitClean.length < curClean.length &&
    curClean.includes(":") &&
    !hitClean.includes(":")
  ) {
    chosenTitle = hitClean
  }
  return {
    ...cur,
    title: chosenTitle,
    cleanTitle: chosenTitle,
    normTitle: canonicalWorkTitle(chosenTitle),
    releaseDate:
      hit.releaseDate.length > cur.releaseDate.length ? hit.releaseDate : cur.releaseDate,
    releaseYear: cur.releaseYear ?? hit.releaseYear,
    coverUrl: cur.source === "apple" && cur.coverUrl ? cur.coverUrl : hit.coverUrl ?? cur.coverUrl,
    synopsis: cur.synopsis ?? hit.synopsis,
    pages: cur.pages ?? hit.pages,
    isbn13: cur.isbn13 ?? hit.isbn13,
    imprint: cur.imprint ?? hit.imprint,
    olWork: cur.olWork ?? hit.olWork,
    url: cur.url ?? hit.url,
    subjects: [...new Set([...cur.subjects, ...hit.subjects])],
  }
}

function collapseRawCandidates(hits: readonly RawCandidate[]): RawCandidate[] {
  const groups: RawCandidate[] = []
  const keyToGroup = new Map<string, number>()

  for (const hit of hits) {
    if (!hit.normTitle || hit.normTitle.length < 2) continue
    const keys = workDedupeKeys(hit.author, hit.cleanTitle, {
      olWork: hit.olWork,
      isbn13: hit.isbn13,
    })
    let groupIdx: number | undefined
    for (const k of keys) {
      const found = keyToGroup.get(k)
      if (found !== undefined) {
        groupIdx = found
        break
      }
    }
    if (groupIdx === undefined) {
      groupIdx = groups.length
      groups.push({ ...hit, subjects: [...hit.subjects] })
    } else {
      groups[groupIdx] = mergeRawCandidatePair(groups[groupIdx], hit)
    }
    for (const k of keys) {
      keyToGroup.set(k, groupIdx)
    }
  }
  return groups
}

function matchesAuthorOrAlias(authorName: string, hitAuthors: string[], aliases?: string[]): boolean {
  if (authorMatches(authorName, hitAuthors)) return true
  if (!aliases?.length) return false
  return aliases.some((alias) => alias.trim() && authorMatches(alias, hitAuthors))
}

async function fetchAppleAuthorBooks(
  authorName: string,
  aliases?: string[],
  language: EditionLanguage = DEFAULT_EDITION_LANGUAGE,
  signal?: AbortSignal
): Promise<RawCandidate[]> {
  try {
    const langCfg = getEditionLanguageOption(language)
    const url = `https://itunes.apple.com/search?media=ebook&entity=ebook&limit=20&country=${langCfg.appleCountry}&lang=${langCfg.appleLang}&term=${encodeURIComponent(authorName)}`
    const res = await fetch(url, { signal })
    if (!res.ok) return []
    const json = (await res.json()) as {
      results?: {
        trackName?: string
        artistName?: string
        releaseDate?: string
        genres?: string[]
        artworkUrl100?: string
        description?: string
        trackViewUrl?: string
      }[]
    }

    const out: RawCandidate[] = []
    for (const r of json.results ?? []) {
      const title = r.trackName?.trim()
      const artist = r.artistName?.trim()
      if (!title || !artist) continue
      if (!matchesAuthorOrAlias(authorName, [artist], aliases)) continue
      if (JUNK_TITLE_RE.test(title)) continue

      const synopsis = cleanSynopsis(r.description)
      if (language === "eng" && isLikelyNonEnglishEdition(title, synopsis)) continue

      const cleanTitle = stripEditionSuffix(title)
      const isoDate = r.releaseDate && r.releaseDate.length >= 10 ? r.releaseDate.slice(0, 10) : ""
      const year = isoDate ? Number(isoDate.slice(0, 4)) : null
      const coverUrl = r.artworkUrl100
        ? r.artworkUrl100.replace(/100x100bb/i, "600x600bb")
        : undefined

      out.push({
        title: cleanTitle,
        cleanTitle,
        normTitle: canonicalWorkTitle(cleanTitle),
        author: authorName,
        releaseDate: isoDate,
        releaseYear: Number.isFinite(year) ? year : null,
        coverUrl,
        synopsis,
        url: r.trackViewUrl,
        subjects: (r.genres ?? []).filter((g) => g && g.toLowerCase() !== "books"),
        source: "apple",
      })
    }
    return out
  } catch {
    return []
  }
}

async function fetchOpenLibraryAuthorBooks(
  authorName: string,
  aliases?: string[],
  language: EditionLanguage = DEFAULT_EDITION_LANGUAGE,
  signal?: AbortSignal
): Promise<RawCandidate[]> {
  try {
    const langCfg = getEditionLanguageOption(language)
    const fields =
      "key,title,author_name,first_publish_year,cover_i,isbn,subject,number_of_pages_median,publisher,language"
    const langParam = langCfg.olQueryCode ? `&language=${encodeURIComponent(langCfg.olQueryCode)}` : ""
    const url = `https://openlibrary.org/search.json?author=${encodeURIComponent(authorName)}&sort=new&limit=18${langParam}&fields=${fields}`
    const res = await fetch(url, { signal })
    if (!res.ok) return []
    const json = (await res.json()) as {
      docs?: {
        key?: string
        title?: string
        author_name?: string[]
        first_publish_year?: number
        cover_i?: number
        isbn?: string[]
        subject?: string[]
        number_of_pages_median?: number
        publisher?: string[]
        language?: string[]
      }[]
    }

    const out: RawCandidate[] = []
    for (const d of json.docs ?? []) {
      const title = d.title?.trim()
      if (!title) continue
      if (!matchesAuthorOrAlias(authorName, d.author_name ?? [], aliases)) continue
      if (JUNK_TITLE_RE.test(title)) continue
      if (!olLanguageMatches(d.language, language)) continue
      if (language === "eng" && isLikelyNonEnglishEdition(title)) continue

      const cleanTitle = stripEditionSuffix(title)
      const year = typeof d.first_publish_year === "number" ? d.first_publish_year : null
      const isbn13 = (d.isbn ?? []).map((x) => toIsbn13(x)).find((x): x is string => Boolean(x))
      const coverUrl = d.cover_i
        ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`
        : undefined
      const olWork = d.key?.replace(/^\/works\//, "")

      out.push({
        title: cleanTitle,
        cleanTitle,
        normTitle: canonicalWorkTitle(cleanTitle),
        author: authorName,
        releaseDate: year ? `${year}` : "",
        releaseYear: year,
        coverUrl,
        pages: typeof d.number_of_pages_median === "number" ? d.number_of_pages_median : undefined,
        isbn13,
        imprint: d.publisher?.[0]?.trim(),
        olWork,
        url: d.key ? `https://openlibrary.org${d.key}` : undefined,
        subjects: (d.subject ?? []).slice(0, 12),
        source: "openlibrary",
      })
    }
    return out
  } catch {
    return []
  }
}

export interface FetchAuthorBooksOptions {
  knownTagKeys: string[]
  authorId?: string
  aliases?: string[]
  tier?: AuthorTier
  fallbackTags?: string[]
  maxBooks?: number
  todayIso?: string
  language?: EditionLanguage
  signal?: AbortSignal
}

export async function fetchBooksForAuthor(
  authorName: string,
  opts: FetchAuthorBooksOptions
): Promise<BookRecord[]> {
  const todayIso = opts.todayIso ?? localIsoDate()
  const maxBooks = opts.maxBooks ?? 4
  const authorId = opts.authorId ?? canonicalAuthorId(authorName)
  const language = normalizeEditionLanguage(opts.language)

  const [appleHits, olHits] = await Promise.all([
    fetchAppleAuthorBooks(authorName, opts.aliases, language, opts.signal),
    fetchOpenLibraryAuthorBooks(authorName, opts.aliases, language, opts.signal),
  ])

  let collapsed = collapseRawCandidates([...appleHits, ...olHits])
  // Graceful fallback: if a non-English language has 0 catalog hits for an author
  // (common for newly announced/untranslated releases), fall back to English so
  // the user still receives release updates rather than a blank shelf.
  if (collapsed.length === 0 && language !== "eng" && language !== "all") {
    const [fbApple, fbOl] = await Promise.all([
      fetchAppleAuthorBooks(authorName, opts.aliases, "eng", opts.signal),
      fetchOpenLibraryAuthorBooks(authorName, opts.aliases, "eng", opts.signal),
    ])
    collapsed = collapseRawCandidates([...fbApple, ...fbOl])
  }
  const currentYear = Number(todayIso.slice(0, 4))

  const ranked = collapsed
    .map((c) => {
      let score = 0
      const isUpcoming = Boolean(c.releaseDate && c.releaseDate.length >= 10 && c.releaseDate >= todayIso)
      if (isUpcoming) score += 100
      if (c.releaseYear && c.releaseYear >= currentYear - 2) score += 36
      else if (c.releaseYear && c.releaseYear >= currentYear - 6) score += 20
      else if (c.releaseYear) score += Math.min(12, Math.max(0, (c.releaseYear - 1970) / 5))
      if (c.coverUrl) score += 18
      if (c.synopsis) score += 12
      if (c.releaseDate.length >= 10) score += 6
      return { c, score, isUpcoming }
    })
    .sort((a, b) => b.score - a.score || (b.c.releaseYear ?? 0) - (a.c.releaseYear ?? 0))
    .slice(0, maxBooks)

  return ranked.map(({ c, isUpcoming }) => {
    const mappedTags = mapSubjectsToTags(c.subjects, opts.knownTagKeys)
    const tags = mappedTags.length > 0 ? mappedTags : (opts.fallbackTags ?? []).slice(0, 2)
    return {
      id: `${authorId}-${slugify(c.cleanTitle)}`,
      author: authorName,
      author_id: authorId,
      title: c.cleanTitle,
      release_date: c.releaseDate,
      status: isUpcoming
        ? "Upcoming Release"
        : c.releaseYear && c.releaseYear >= currentYear - 1
          ? "Recent Release"
          : "Catalog Volume",
      tags,
      imprint: c.imprint,
      pages: c.pages,
      isbn13: c.isbn13,
      ol_work: c.olWork,
      synopsis:
        c.synopsis ??
        `Published work by ${authorName}${c.releaseYear ? ` (${c.releaseYear})` : ""}.`,
      url: c.url,
      cover_url: c.coverUrl,
      tier: opts.tier ?? "watchlist",
      source_name: c.source === "apple" ? "Apple Books · Live" : "Open Library · Live",
      last_reported: todayIso,
    }
  })
}

export function mergeFetchedBooks(
  existing: BookRecord[],
  fetched: BookRecord[]
): { books: BookRecord[]; addedCount: number } {
  const seenKeys = new Set<string>()
  for (const b of existing) {
    seenKeys.add(b.id)
    for (const k of workDedupeKeys(b.author, b.title, { olWork: b.ol_work, isbn13: b.isbn13 })) {
      seenKeys.add(k)
    }
  }

  const additions: BookRecord[] = []
  for (const f of fetched) {
    const keys = [
      f.id,
      ...workDedupeKeys(f.author, f.title, { olWork: f.ol_work, isbn13: f.isbn13 }),
    ]
    if (keys.some((k) => seenKeys.has(k))) continue
    for (const k of keys) seenKeys.add(k)
    additions.push(f)
  }

  return {
    books: [...additions, ...existing],
    addedCount: additions.length,
  }
}

function isUntouchedLiveBook(b: BookRecord): boolean {
  if (!b.source_name || !b.source_name.includes("· Live")) return false
  if (b.is_cataloged) return false
  if ((b.rating ?? 0) > 0) return false
  if (b.reading_status) return false
  if (b.user_signal) return false
  if (b.user_note && b.user_note.trim().length > 0) return false
  return true
}

/**
 * Safely deduplicate & language-clean untouched `· Live` books without ever
 * modifying curated catalog entries or any book the user has rated, saved,
 * started, read, dismissed, or annotated.
 */
export function dedupeLiveBooks(
  books: BookRecord[],
  language: EditionLanguage = DEFAULT_EDITION_LANGUAGE
): { books: BookRecord[]; removedCount: number } {
  const protectedKeys = new Set<string>()
  for (const b of books) {
    if (isUntouchedLiveBook(b)) continue
    protectedKeys.add(b.id)
    for (const k of workDedupeKeys(b.author, b.title, { olWork: b.ol_work, isbn13: b.isbn13 })) {
      protectedKeys.add(k)
    }
  }

  const seenLiveKeys = new Set<string>()
  const kept: BookRecord[] = []
  let removedCount = 0

  for (const b of books) {
    if (!isUntouchedLiveBook(b)) {
      kept.push(b)
      continue
    }
    if (language === "eng" && isLikelyNonEnglishEdition(b.title, b.synopsis)) {
      removedCount++
      continue
    }
    const keys = [b.id, ...workDedupeKeys(b.author, b.title, { olWork: b.ol_work, isbn13: b.isbn13 })]
    if (keys.some((k) => protectedKeys.has(k) || seenLiveKeys.has(k))) {
      removedCount++
      continue
    }
    for (const k of keys) seenLiveKeys.add(k)
    kept.push(b)
  }

  return { books: kept, removedCount }
}

/**
 * Drop untouched `· Live` books before re-fetching in a newly chosen language,
 * preserving every curated book and every book with user signals/ratings/notes.
 */
export function pruneUntouchedLiveBooks(books: BookRecord[]): BookRecord[] {
  return books.filter((b) => !isUntouchedLiveBook(b))
}

export async function fetchBooksForRoster(
  authors: Author[],
  knownTagKeys: string[],
  opts?: {
    maxPerAuthor?: number
    todayIso?: string
    language?: EditionLanguage
    concurrency?: number
    onProgress?: (done: number, total: number, authorName: string) => void
    onBatch?: (batch: BookRecord[], done: number, total: number, authorName: string) => void
  }
): Promise<BookRecord[]> {
  const active = authors.filter((a) => a.tier !== "muted")
  const total = active.length
  if (total === 0) return []

  const results: BookRecord[] = []
  let completed = 0
  let cursor = 0
  const concurrency = Math.max(1, Math.min(opts?.concurrency ?? 4, total))

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++
      const author = active[idx]
      let fetched: BookRecord[] = []
      try {
        fetched = await fetchBooksForAuthor(author.name, {
          knownTagKeys,
          authorId: author.id,
          aliases: author.aliases,
          tier: author.tier,
          fallbackTags: author.tags,
          maxBooks: opts?.maxPerAuthor ?? 3,
          todayIso: opts?.todayIso,
          language: opts?.language,
        })
        results.push(...fetched)
      } catch {
        // Skip failed author silently so the rest of the roster completes
      }
      completed++
      opts?.onProgress?.(completed, total, author.name)
      if (fetched.length > 0) {
        opts?.onBatch?.(fetched, completed, total, author.name)
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return results
}

const TAG_TO_OPEN_LIBRARY_SUBJECT: Record<string, string> = {
  // Perihelion SF tags
  "hard-sf": "hard science fiction",
  "space-opera": "space opera",
  "first-contact": "first contact science fiction",
  "political-imperial-sf": "galactic empire science fiction",
  "near-future-tech": "cyberpunk science fiction",
  "post-human-ai": "artificial intelligence science fiction",
  "alien-biology-uplift": "aliens science fiction",
  "climate-sf": "climate fiction",
  cosmology: "far future science fiction",
  "cozy-humanist-sf": "solarpunk science fiction",
  "speculative-history": "alternate history science fiction",
  "biopunk-ecology": "biopunk ecological science fiction",
  "cyberpunk-noir": "cyberpunk noir science fiction",
  "temporal-paradox": "time travel science fiction",
  "weird-slipstream": "new weird speculative fiction",
  "solarpunk-futures": "solarpunk climate fiction",
  "science-fantasy": "science fantasy dying earth",
  // Emberglass Fantasy / Mystery tags
  "dark-romantasy": "romantic fantasy",
  "dragons-mythic-beasts": "dragons fantasy",
  "elemental-spellcraft": "epic fantasy magic",
  "arcane-mystery": "urban fantasy detective",
  "locked-room-puzzle": "locked room mystery",
  "cozy-whodunit": "cozy mystery",
  "cozy-tavern-hearth": "cozy fantasy",
  "whimsical-folklore": "fairy tale fantasy folklore",
  bibliomystery: "bookshop mystery",
  "gaslamp-manners": "gaslamp steampunk fantasy",
  "historical-mystery": "historical mystery",
  "atmospheric-noir": "gothic dark fantasy",
  "mythic-retelling": "mythology retelling fantasy",
  "epic-political-fantasy": "political epic fantasy",
  "arcane-heist-noir": "fantasy heist thieves",
  "historical-speculative": "dark academia historical fantasy",
  "weird-surreal": "new weird surreal fantasy",
  "folk-horror-haunting": "folk horror gothic manor",
}

/**
 * Opt-in live discovery of authors outside the user's current roster from Open Library,
 * seeded by target subgenres (top taste + frontier/under-explored tags).
 */
export async function fetchExpansionAuthorsLive(opts: {
  targetTags: string[]
  excludeAuthors: readonly Author[]
  knownTagKeys: string[]
  language?: EditionLanguage
  limit?: number
  signal?: AbortSignal
}): Promise<(LiveAuthorHit & { matchedTag: string })[]> {
  const limit = opts.limit ?? 6
  const tags = opts.targetTags.filter(Boolean).slice(0, 3)
  if (tags.length === 0) return []

  const language = normalizeEditionLanguage(opts.language)
  const langCfg = getEditionLanguageOption(language)
  const langParam = langCfg.olQueryCode ? `&language=${encodeURIComponent(langCfg.olQueryCode)}` : ""
  const excludeList = [...opts.excludeAuthors]
  const seen = new Map<string, LiveAuthorHit & { matchedTag: string }>()

  await Promise.all(
    tags.map(async (tag) => {
      const subjectQuery = TAG_TO_OPEN_LIBRARY_SUBJECT[tag] ?? tag.replace(/-/g, " ")
      try {
        const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(subjectQuery)}&sort=rating&limit=20${langParam}&fields=title,author_name,author_key,subject,first_publish_year,language`
        const res = await fetch(url, { signal: opts.signal })
        if (!res.ok) return
        const json = (await res.json()) as {
          docs?: {
            title?: string
            author_name?: string[]
            author_key?: string[]
            subject?: string[]
            first_publish_year?: number
            language?: string[]
          }[]
        }

        for (const d of json.docs ?? []) {
          const name = d.author_name?.[0]?.trim()
          if (!name || name.length < 3 || name.length > 52) continue
          if (/\b(editors?|various|anthology|anonymous|unknown|staff|press|publications)\b/i.test(name)) continue
          if (language === "eng" && NON_LATIN_SCRIPT_RE.test(name)) continue
          if (d.first_publish_year && d.first_publish_year < 1970) continue
          if (!olLanguageMatches(d.language, language)) continue
          if (d.title && language === "eng" && isLikelyNonEnglishEdition(d.title)) continue
          if (excludeList.some((ex) => sameAuthor(name, ex, excludeList))) continue

          const tokenKey = nameTokens(name).join(" ") || canonicalAuthorId(name, d.author_key?.[0])
          if (seen.has(tokenKey)) continue

          const subjects = (d.subject ?? [])
            .map((s) => s.trim())
            .filter((s) => s && !GENERIC_SUBJECTS.has(s.toLowerCase()))
            .slice(0, 6)
          seen.set(tokenKey, {
            key: d.author_key?.[0] ?? canonicalAuthorId(name),
            name,
            topWork: d.title ? stripEditionSuffix(d.title) : undefined,
            workCount: 1,
            subjects: subjects.length > 0 ? subjects : [subjectQuery],
            matchedTag: tag,
          })
        }
      } catch {
        // Ignore single-tag failures so other expansion probes still return
      }
    })
  )

  return [...seen.values()].slice(0, limit)
}

/**
 * Free, zero-API-key live book discovery by theme/subgenre query (Apple Books +
 * Open Library) used to populate fresh <75% Deep Radar stretch picks & different authors.
 */
export async function searchBooksLiveByQuery(
  query: string,
  opts: {
    knownTagKeys: string[]
    fallbackTags?: string[]
    excludeIds?: Set<string>
    excludeNormTitles?: Set<string>
    limit?: number
    todayIso?: string
    language?: EditionLanguage
    signal?: AbortSignal
  }
): Promise<BookRecord[]> {
  const cleanQuery = query.trim()
  if (cleanQuery.length < 2) return []
  const todayIso = opts.todayIso ?? localIsoDate()
  const limit = opts.limit ?? 6
  const currentYear = Number(todayIso.slice(0, 4))
  const language = normalizeEditionLanguage(opts.language)
  const langCfg = getEditionLanguageOption(language)

  const fetchApple = async (): Promise<RawCandidate[]> => {
    try {
      const url = `https://itunes.apple.com/search?media=ebook&entity=ebook&limit=18&country=${langCfg.appleCountry}&lang=${langCfg.appleLang}&term=${encodeURIComponent(cleanQuery)}`
      const res = await fetch(url, { signal: opts.signal })
      if (!res.ok) return []
      const json = (await res.json()) as {
        results?: {
          trackName?: string
          artistName?: string
          releaseDate?: string
          genres?: string[]
          artworkUrl100?: string
          description?: string
          trackViewUrl?: string
        }[]
      }
      const out: RawCandidate[] = []
      for (const r of json.results ?? []) {
        const title = r.trackName?.trim()
        const artist = r.artistName?.trim()
        if (!title || !artist) continue
        if (JUNK_TITLE_RE.test(title)) continue
        const synopsis = cleanSynopsis(r.description)
        if (language === "eng" && isLikelyNonEnglishEdition(title, synopsis)) continue
        const cleanTitle = stripEditionSuffix(title)
        const isoDate = r.releaseDate && r.releaseDate.length >= 10 ? r.releaseDate.slice(0, 10) : ""
        const year = isoDate ? Number(isoDate.slice(0, 4)) : null
        const coverUrl = r.artworkUrl100
          ? r.artworkUrl100.replace(/100x100bb/i, "600x600bb")
          : undefined
        out.push({
          title: cleanTitle,
          cleanTitle,
          normTitle: canonicalWorkTitle(cleanTitle),
          author: artist,
          releaseDate: isoDate,
          releaseYear: Number.isFinite(year) ? year : null,
          coverUrl,
          synopsis,
          url: r.trackViewUrl,
          subjects: (r.genres ?? []).filter((g) => g && g.toLowerCase() !== "books"),
          source: "apple",
        })
      }
      return out
    } catch {
      return []
    }
  }

  const fetchOl = async (): Promise<RawCandidate[]> => {
    try {
      const fields =
        "key,title,author_name,first_publish_year,cover_i,isbn,subject,number_of_pages_median,publisher,language"
      const langParam = langCfg.olQueryCode ? `&language=${encodeURIComponent(langCfg.olQueryCode)}` : ""
      const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(cleanQuery)}&limit=14${langParam}&fields=${fields}`
      const res = await fetch(url, { signal: opts.signal })
      if (!res.ok) return []
      const json = (await res.json()) as {
        docs?: {
          key?: string
          title?: string
          author_name?: string[]
          first_publish_year?: number
          cover_i?: number
          isbn?: string[]
          subject?: string[]
          number_of_pages_median?: number
          publisher?: string[]
          language?: string[]
        }[]
      }
      const out: RawCandidate[] = []
      for (const d of json.docs ?? []) {
        const title = d.title?.trim()
        const author = d.author_name?.[0]?.trim()
        if (!title || !author) continue
        if (JUNK_TITLE_RE.test(title)) continue
        if (!olLanguageMatches(d.language, language)) continue
        if (language === "eng" && isLikelyNonEnglishEdition(title)) continue
        const cleanTitle = stripEditionSuffix(title)
        const year = typeof d.first_publish_year === "number" ? d.first_publish_year : null
        const isbn13 = (d.isbn ?? []).map((x) => toIsbn13(x)).find((x): x is string => Boolean(x))
        const coverUrl = d.cover_i
          ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`
          : undefined
        out.push({
          title: cleanTitle,
          cleanTitle,
          normTitle: canonicalWorkTitle(cleanTitle),
          author,
          releaseDate: year ? `${year}` : "",
          releaseYear: year,
          coverUrl,
          pages: typeof d.number_of_pages_median === "number" ? d.number_of_pages_median : undefined,
          isbn13,
          imprint: d.publisher?.[0]?.trim(),
          olWork: d.key?.replace(/^\/works\//, ""),
          url: d.key ? `https://openlibrary.org${d.key}` : undefined,
          subjects: (d.subject ?? []).slice(0, 10),
          source: "openlibrary",
        })
      }
      return out
    } catch {
      return []
    }
  }

  const [appleHits, olHits] = await Promise.all([fetchApple(), fetchOl()])
  const excludedCanon = new Set<string>()
  for (const t of opts.excludeNormTitles ?? []) {
    excludedCanon.add(t)
    excludedCanon.add(canonicalWorkTitle(t))
  }
  const collapsed = collapseRawCandidates([...appleHits, ...olHits]).filter(
    (c) => !excludedCanon.has(c.normTitle) && !excludedCanon.has(normalize(c.cleanTitle))
  )

  const ranked = collapsed
    .map((c) => {
      let score = 0
      if (c.coverUrl) score += 26
      if (c.synopsis) score += 18
      if (c.releaseYear && c.releaseYear >= currentYear - 4) score += 16
      else if (c.releaseYear && c.releaseYear >= 2015) score += 8
      if (c.source === "apple") score += 6
      return { c, score }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)

  const out: BookRecord[] = []
  for (const { c } of ranked) {
    const authorId = canonicalAuthorId(c.author)
    const id = `${authorId}-${slugify(c.cleanTitle)}`
    if (opts.excludeIds?.has(id)) continue
    const mappedTags = mapSubjectsToTags(c.subjects, opts.knownTagKeys)
    const primaryFallback = opts.fallbackTags?.[0]
    const mergedTags = primaryFallback
      ? [...new Set([primaryFallback, ...mappedTags, ...(opts.fallbackTags ?? [])])].slice(0, 3)
      : mappedTags.length > 0
        ? mappedTags
        : []
    const isUpcoming = Boolean(c.releaseDate && c.releaseDate.length >= 10 && c.releaseDate >= todayIso)
    out.push({
      id,
      author: c.author,
      author_id: authorId,
      title: c.cleanTitle,
      release_date: c.releaseDate,
      status: isUpcoming ? "Frontier Scout · Upcoming" : "Frontier Scout · <75% Horizon",
      tags: mergedTags,
      imprint: c.imprint,
      pages: c.pages,
      isbn13: c.isbn13,
      ol_work: c.olWork,
      synopsis:
        c.synopsis ??
        `Scouted via live theme search for "${cleanQuery}" by ${c.author}${c.releaseYear ? ` (${c.releaseYear})` : ""}.`,
      url: c.url,
      cover_url: c.coverUrl,
      tier: "discovered",
      source_name: c.source === "apple" ? "Apple Books Live" : "Open Library Live",
      last_reported: todayIso,
    })
  }
  return out
}
