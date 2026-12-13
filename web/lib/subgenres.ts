import {
  BrainCircuitIcon,
  ClockIcon,
  CompassIcon,
  CpuIcon,
  CrownIcon,
  DnaIcon,
  EyeIcon,
  GlobeIcon,
  HourglassIcon,
  LeafIcon,
  OrbitIcon,
  RadioIcon,
  RocketIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SproutIcon,
  TelescopeIcon,
  type LucideIcon,
} from "lucide-react"

export interface SubgenreStyle {
  hex: string
  dotClass: string
  softBg: string
  border: string
  icon: LucideIcon
}

export const SUBGENRE_STYLES: Record<string, SubgenreStyle> = {
  "hard-sf": {
    hex: "#6366f1",
    dotClass: "bg-indigo-500",
    softBg: "rgba(99, 102, 241, 0.13)",
    border: "rgba(99, 102, 241, 0.3)",
    icon: OrbitIcon,
  },
  "space-opera": {
    hex: "#f59e0b",
    dotClass: "bg-amber-500",
    softBg: "rgba(245, 158, 11, 0.13)",
    border: "rgba(245, 158, 11, 0.3)",
    icon: RocketIcon,
  },
  "first-contact": {
    hex: "#06b6d4",
    dotClass: "bg-cyan-500",
    softBg: "rgba(6, 182, 212, 0.13)",
    border: "rgba(6, 182, 212, 0.3)",
    icon: RadioIcon,
  },
  "political-imperial-sf": {
    hex: "#f43f5e",
    dotClass: "bg-rose-500",
    softBg: "rgba(244, 63, 94, 0.13)",
    border: "rgba(244, 63, 94, 0.3)",
    icon: CrownIcon,
  },
  "near-future-tech": {
    hex: "#0ea5e9",
    dotClass: "bg-sky-500",
    softBg: "rgba(14, 165, 233, 0.13)",
    border: "rgba(14, 165, 233, 0.3)",
    icon: CpuIcon,
  },
  "post-human-ai": {
    hex: "#8b5cf6",
    dotClass: "bg-violet-500",
    softBg: "rgba(139, 92, 246, 0.13)",
    border: "rgba(139, 92, 246, 0.3)",
    icon: BrainCircuitIcon,
  },
  "alien-biology-uplift": {
    hex: "#14b8a6",
    dotClass: "bg-teal-500",
    softBg: "rgba(20, 184, 166, 0.13)",
    border: "rgba(20, 184, 166, 0.3)",
    icon: DnaIcon,
  },
  "climate-sf": {
    hex: "#10b981",
    dotClass: "bg-emerald-500",
    softBg: "rgba(16, 185, 129, 0.13)",
    border: "rgba(16, 185, 129, 0.3)",
    icon: GlobeIcon,
  },
  cosmology: {
    hex: "#d946ef",
    dotClass: "bg-fuchsia-500",
    softBg: "rgba(217, 70, 239, 0.13)",
    border: "rgba(217, 70, 239, 0.3)",
    icon: TelescopeIcon,
  },
  "cozy-humanist-sf": {
    hex: "#f97316",
    dotClass: "bg-orange-500",
    softBg: "rgba(249, 115, 22, 0.13)",
    border: "rgba(249, 115, 22, 0.3)",
    icon: CompassIcon,
  },
  "speculative-history": {
    hex: "#64748b",
    dotClass: "bg-slate-500",
    softBg: "rgba(100, 116, 139, 0.13)",
    border: "rgba(100, 116, 139, 0.3)",
    icon: HourglassIcon,
  },
  // Frontier & adjacent speculative genres (<75% horizon nudges)
  "biopunk-ecology": {
    hex: "#84cc16",
    dotClass: "bg-lime-500",
    softBg: "rgba(132, 204, 22, 0.14)",
    border: "rgba(132, 204, 22, 0.34)",
    icon: SproutIcon,
  },
  "cyberpunk-noir": {
    hex: "#ec4899",
    dotClass: "bg-pink-500",
    softBg: "rgba(236, 72, 153, 0.14)",
    border: "rgba(236, 72, 153, 0.34)",
    icon: ShieldAlertIcon,
  },
  "temporal-paradox": {
    hex: "#38bdf8",
    dotClass: "bg-sky-400",
    softBg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.34)",
    icon: ClockIcon,
  },
  "weird-slipstream": {
    hex: "#c084fc",
    dotClass: "bg-purple-400",
    softBg: "rgba(192, 132, 252, 0.15)",
    border: "rgba(192, 132, 252, 0.36)",
    icon: EyeIcon,
  },
  "solarpunk-futures": {
    hex: "#34d399",
    dotClass: "bg-emerald-400",
    softBg: "rgba(52, 211, 153, 0.14)",
    border: "rgba(52, 211, 153, 0.34)",
    icon: LeafIcon,
  },
  "science-fantasy": {
    hex: "#fb7185",
    dotClass: "bg-rose-400",
    softBg: "rgba(251, 113, 133, 0.14)",
    border: "rgba(251, 113, 133, 0.34)",
    icon: SparklesIcon,
  },
}

const DEFAULT_STYLE: SubgenreStyle = {
  hex: "#737373",
  dotClass: "bg-neutral-500",
  softBg: "rgba(115, 115, 115, 0.1)",
  border: "rgba(115, 115, 115, 0.24)",
  icon: OrbitIcon,
}

export function getSubgenreStyle(tag?: string): SubgenreStyle {
  if (!tag) return DEFAULT_STYLE
  return SUBGENRE_STYLES[tag] ?? DEFAULT_STYLE
}

export function getPrimarySubgenre(tags?: string[]): {
  tag: string
  style: SubgenreStyle
} {
  const primary = tags?.[0] ?? "hard-sf"
  return { tag: primary, style: getSubgenreStyle(primary) }
}
