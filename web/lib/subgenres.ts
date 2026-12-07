import {
  BrainCircuitIcon,
  CompassIcon,
  CpuIcon,
  CrownIcon,
  DnaIcon,
  GlobeIcon,
  HourglassIcon,
  OrbitIcon,
  RadioIcon,
  RocketIcon,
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
