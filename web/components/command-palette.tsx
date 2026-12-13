"use client"

import * as React from "react"

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@ui-sdk/react/command"
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import {
  BookOpenIcon,
  CloudUploadIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UsersIcon,
} from "lucide-react"
import type { ScoredBook } from "@/lib/types"
import { formatPrediction } from "@/lib/scoring"
import { backlistLabel, isBacklist } from "@/lib/backlist"

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  books: ScoredBook[]
  onSelectBook: (bookId: string) => void
  onOpenAuthors: () => void
  onOpenTaste: () => void
  onOpenSync: () => void
  onToggleCalibration: () => void
  onCommitGitHub: () => void
  onOpenWelcomeWizard?: () => void
  onOpenAuthorOnboarding?: () => void
}

export function CommandPalette({
  open,
  onOpenChange,
  books,
  onSelectBook,
  onOpenAuthors,
  onOpenTaste,
  onOpenSync,
  onToggleCalibration,
  onCommitGitHub,
  onOpenWelcomeWizard,
  onOpenAuthorOnboarding,
}: CommandPaletteProps) {
  const handleAction = (value: string) => {
    onOpenChange(false)
    if (value.startsWith("book:")) {
      onSelectBook(value.slice(5))
    } else if (value === "action:authors") {
      onOpenAuthors()
    } else if (value === "action:taste") {
      onOpenTaste()
    } else if (value === "action:sync") {
      onOpenSync()
    } else if (value === "action:calibrate") {
      onToggleCalibration()
    } else if (value === "action:commit") {
      onCommitGitHub()
    } else if (value === "action:wizard") {
      onOpenWelcomeWizard?.()
    } else if (value === "action:onboarding") {
      onOpenAuthorOnboarding?.()
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="bg-black/40" />
      <DialogContent className="scanner w-full max-w-lg overflow-hidden rounded-xl border border-neutral-200 bg-white p-0 shadow-2xl dark:border-neutral-800 dark:bg-neutral-950">
        <DialogTitle className="sr-only">Command Palette</DialogTitle>
        <Command onAction={handleAction} className="w-full">
          <div className="flex items-center gap-2 border-b border-neutral-200 px-3.5 py-2.5 dark:border-neutral-800">
            <SearchIcon className="size-4 text-neutral-400" />
            <CommandInput
              aria-label="Search books and commands"
              placeholder="Jump to a book, author, or action…"
              className="w-full bg-transparent text-sm outline-none"
            />
          </div>
          <CommandEmpty className="p-6 text-center text-xs text-neutral-500">
            No matching books or commands.
          </CommandEmpty>
          <CommandList className="max-h-80 overflow-y-auto p-1.5">
            <CommandGroup>
              <CommandGroupLabel className="px-2 py-1 font-mono text-[10px] uppercase text-neutral-500">
                Actions
              </CommandGroupLabel>
              <CommandItem value="action:calibrate" className="gap-2">
                <SparklesIcon className="size-3.5 text-neutral-500" />
                <span>Toggle Taste Calibration Deck</span>
              </CommandItem>
              <CommandItem value="action:authors" className="gap-2">
                <UsersIcon className="size-3.5 text-neutral-500" />
                <span>Open Author Roster</span>
              </CommandItem>
              {onOpenAuthorOnboarding && (
                <CommandItem value="action:onboarding" className="gap-2">
                  <SparklesIcon className="size-3.5 text-neutral-500" />
                  <span>Author Onboarding (Pick Favorite Authors)</span>
                </CommandItem>
              )}
              {onOpenWelcomeWizard && (
                <CommandItem value="action:wizard" className="gap-2">
                  <SparklesIcon className="size-3.5 text-neutral-500" />
                  <span>Run Welcome Setup Wizard (Profile, Quiz &amp; Authors)</span>
                </CommandItem>
              )}
              <CommandItem value="action:taste" className="gap-2">
                <SlidersHorizontalIcon className="size-3.5 text-neutral-500" />
                <span>Open Taste Engine Sliders</span>
              </CommandItem>
              <CommandItem value="action:sync" className="gap-2">
                <CloudUploadIcon className="size-3.5 text-neutral-500" />
                <span>Open GitHub Sync &amp; Feeds</span>
              </CommandItem>
              <CommandItem value="action:commit" className="gap-2">
                <CloudUploadIcon className="size-3.5 text-neutral-500" />
                <span>Commit Calibration to GitHub</span>
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup>
              <CommandGroupLabel className="px-2 py-1 font-mono text-[10px] uppercase text-neutral-500">
                Upcoming Releases
              </CommandGroupLabel>
              {books.map((book, i) => (
                <CommandItem
                  key={book.id}
                  value={`book:${book.id}`}
                  className="justify-between gap-2"
                  style={{ "--i": Math.min(i + 5, 16) } as React.CSSProperties}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <BookOpenIcon className="size-3.5 shrink-0 text-neutral-400" />
                    <span className="truncate font-medium">{book.title}</span>
                    <span className="truncate text-xs text-neutral-500">
                      {book.author}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-neutral-500">
                    {isBacklist(book) ? `${backlistLabel(book)} · ` : ""}
                    {formatPrediction(book.prediction)}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
