"use client"

import * as React from "react"
import { Button } from "@ui-sdk/react/button"
import { CheckIcon, GitMergeIcon, PencilIcon, XIcon } from "lucide-react"
import type { ResolvedTheme, ThemeDecisionArgs } from "@/lib/model"
import { resolveThemeStyle } from "@/lib/themes"

export interface ThemeOption {
  key: string
  label: string
}

interface ThemeCandidatesProps {
  /** Candidate themes proposed by the weekly enrichment (model.themes, status "candidate"). */
  candidates: ResolvedTheme[]
  /** Label for a parent key (a subgenre). */
  labelOf: (key: string) => string
  /** Where a candidate can be merged: active themes and subgenres. */
  mergeTargets: ThemeOption[]
  /** Records the decision (recordThemeDecision via the workspace, with Undo). */
  onDecide: (args: ThemeDecisionArgs) => void
}

/**
 * Themes the weekly scan noticed in your books (plan F3) that wait for your
 * call (F4): accept makes one a child feature under its parent, reject hides
 * it, rename changes the label, merge folds it into another theme or a
 * subgenre. Nothing activates without you.
 */
export function ThemeCandidates({ candidates, labelOf, mergeTargets, onDecide }: ThemeCandidatesProps) {
  if (candidates.length === 0) return null
  return (
    <section
      aria-labelledby="theme-candidates-heading"
      className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-neutral-900/40"
    >
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h3 id="theme-candidates-heading" className="text-xs font-medium">
          New themes spotted
        </h3>
        <span className="font-mono text-[10px] text-neutral-500 uppercase">
          {candidates.length} candidate{candidates.length === 1 ? "" : "s"}
        </span>
      </div>
      <p className="mb-3 text-[11px] leading-snug text-neutral-500">
        Accepted themes become finer axes under their subgenre. Nothing moves until you rate books that carry them.
      </p>
      <ul className="space-y-2">
        {candidates.map((t) => (
          <CandidateRow
            key={t.key}
            theme={t}
            parentLabel={t.parent ? labelOf(t.parent) : null}
            mergeTargets={mergeTargets.filter((o) => o.key !== t.key)}
            onDecide={onDecide}
          />
        ))}
      </ul>
    </section>
  )
}

function CandidateRow({
  theme,
  parentLabel,
  mergeTargets,
  onDecide,
}: {
  theme: ResolvedTheme
  parentLabel: string | null
  mergeTargets: ThemeOption[]
  onDecide: (args: ThemeDecisionArgs) => void
}) {
  const [mode, setMode] = React.useState<"idle" | "rename" | "merge">("idle")
  const [label, setLabel] = React.useState(theme.label)
  const [into, setInto] = React.useState(mergeTargets.find((o) => o.key === theme.parent)?.key ?? mergeTargets[0]?.key ?? "")
  const style = resolveThemeStyle(theme.key)
  const inputId = `theme-rename-${theme.key}`
  const selectId = `theme-merge-${theme.key}`

  return (
    <li
      className="space-y-2 rounded-md border border-neutral-200 bg-white/60 p-2.5 dark:border-neutral-800 dark:bg-neutral-950/50"
      style={{ borderLeftColor: style.hex, borderLeftWidth: 2 }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{theme.label}</div>
          <div className="font-mono text-[10.5px] text-neutral-500">
            {parentLabel ? `under ${parentLabel}` : "no parent"}
            {typeof theme.support === "number" ? ` · ${theme.support} book${theme.support === 1 ? "" : "s"}` : ""}
          </div>
        </div>
      </div>
      {theme.description && (
        <p className="line-clamp-2 text-[11px] leading-snug text-neutral-600 dark:text-neutral-400">{theme.description}</p>
      )}

      {mode === "idle" && (
        <div className="flex flex-wrap gap-1.5">
          <Button
            data-variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => onDecide({ decision: "accept", theme: theme.key })}
          >
            <CheckIcon className="size-3.5" />
            <span>Accept</span>
          </Button>
          <Button
            data-variant="ghost"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => onDecide({ decision: "reject", theme: theme.key })}
          >
            <XIcon className="size-3.5" />
            <span>Reject</span>
          </Button>
          <Button data-variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => setMode("rename")}>
            <PencilIcon className="size-3.5" />
            <span>Rename</span>
          </Button>
          {mergeTargets.length > 0 && (
            <Button data-variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => setMode("merge")}>
              <GitMergeIcon className="size-3.5" />
              <span>Merge</span>
            </Button>
          )}
        </div>
      )}

      {mode === "rename" && (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            const next = label.trim()
            if (next && next !== theme.label) onDecide({ decision: "rename", theme: theme.key, label: next })
            setMode("idle")
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            New name for {theme.label}
          </label>
          <input
            id={inputId}
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation()
                setLabel(theme.label)
                setMode("idle")
              }
            }}
            className="h-7 min-w-0 flex-1 rounded-md border border-neutral-200 bg-transparent px-2 text-xs outline-none focus:border-neutral-500 dark:border-neutral-800"
          />
          <Button type="submit" data-variant="solid" className="h-7 px-2 text-xs">
            <span>Save</span>
          </Button>
          <Button type="button" data-variant="ghost" className="h-7 px-2 text-xs" onClick={() => setMode("idle")}>
            <span>Cancel</span>
          </Button>
        </form>
      )}

      {mode === "merge" && (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (into) onDecide({ decision: "merge", theme: theme.key, into })
            setMode("idle")
          }}
        >
          <label htmlFor={selectId} className="sr-only">
            Merge {theme.label} into
          </label>
          <select
            id={selectId}
            value={into}
            onChange={(e) => setInto(e.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-neutral-200 bg-transparent px-1.5 text-xs dark:border-neutral-800"
          >
            {mergeTargets.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
          <Button type="submit" data-variant="solid" className="h-7 px-2 text-xs">
            <span>Merge</span>
          </Button>
          <Button type="button" data-variant="ghost" className="h-7 px-2 text-xs" onClick={() => setMode("idle")}>
            <span>Cancel</span>
          </Button>
        </form>
      )}
    </li>
  )
}
