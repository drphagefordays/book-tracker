"use client"

import * as React from "react"
import {
  CheckIcon,
  DownloadIcon,
  FolderOpenIcon,
  HardDriveIcon,
  Link2OffIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UploadIcon,
  UserIcon,
} from "lucide-react"

export interface SaveProfilePopoverProps {
  profileName: string
  onChangeProfileName: (name: string) => void
  linkedFileName: string | null
  linkedFileNeedsReconnect: boolean
  supportsDiskMemory: boolean
  onLinkNewMemoryFile: () => void
  onOpenMemoryFile: () => void
  onReconnectMemoryFile: () => void
  onUnlinkMemoryFile: () => void
  onExportArchive: () => void
  onImportArchive: (file: File) => void
  onOpenWelcomeWizard: () => void
  onOpenProfileDrawer: () => void
}

export function SaveProfilePopover({
  profileName,
  onChangeProfileName,
  linkedFileName,
  linkedFileNeedsReconnect,
  supportsDiskMemory,
  onLinkNewMemoryFile,
  onOpenMemoryFile,
  onReconnectMemoryFile,
  onUnlinkMemoryFile,
  onExportArchive,
  onImportArchive,
  onOpenWelcomeWizard,
  onOpenProfileDrawer,
}: SaveProfilePopoverProps) {
  const [open, setOpen] = React.useState(false)
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const importInputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  return (
    <div ref={wrapRef} className="relative">
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) {
            onImportArchive(file)
            setOpen(false)
          }
          e.target.value = ""
        }}
      />

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={
          linkedFileName && !linkedFileNeedsReconnect
            ? `Auto-saving to ${linkedFileName} — click to manage profile & backup`
            : linkedFileName && linkedFileNeedsReconnect
              ? `Click to reconnect auto-save file (${linkedFileName})`
              : "Save a local backup or link an auto-save profile file"
        }
        className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 font-mono text-[10.5px] transition-all ${
          linkedFileName && !linkedFileNeedsReconnect
            ? "border-emerald-500/55 bg-emerald-950/65 text-emerald-200 hover:border-emerald-400"
            : linkedFileName && linkedFileNeedsReconnect
              ? "border-amber-400/80 bg-amber-950/80 text-amber-100 hover:border-amber-300"
              : "border-amber-400/55 bg-amber-500/12 text-amber-200 hover:border-amber-300 hover:bg-amber-500/20"
        }`}
      >
        {linkedFileName && !linkedFileNeedsReconnect ? (
          <>
            <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
            <span>Saved</span>
          </>
        ) : linkedFileName && linkedFileNeedsReconnect ? (
          <>
            <span className="size-2 animate-pulse rounded-full bg-amber-400" />
            <span>Reconnect Save</span>
          </>
        ) : (
          <>
            <ShieldCheckIcon className="size-3.5 text-amber-300" />
            <span>Save Profile</span>
          </>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Profile and Local Backup"
          className="absolute top-full right-0 z-60 mt-2.5 w-[min(92vw,21rem)] rounded-xl border border-cyan-400/35 bg-[#080d1a]/98 p-4 text-slate-100 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-cyan-300 uppercase">
              <UserIcon className="size-3.5" />
              <span>Profile &amp; Local Backup</span>
            </div>
            <span className="font-mono text-[9px] text-slate-500">100% Private</span>
          </div>

          {/* Editable Reader Name */}
          <div className="mt-3 space-y-1">
            <label
              htmlFor="perihelion-topbar-profile-name"
              className="font-mono text-[9.5px] tracking-wider text-slate-400 uppercase"
            >
              Profile Name
            </label>
            <input
              id="perihelion-topbar-profile-name"
              type="text"
              value={profileName}
              onChange={(e) => onChangeProfileName(e.target.value)}
              placeholder="Add your callsign..."
              className="h-8 w-full rounded-md border border-slate-700/90 bg-[#04070f] px-2.5 text-xs text-white outline-none placeholder:text-slate-500 focus:border-cyan-400"
            />
          </div>

          {/* Live Save Status */}
          <div className="mt-3">
            {linkedFileName && !linkedFileNeedsReconnect ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/45 bg-emerald-950/45 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold text-emerald-200">
                    <CheckIcon className="size-3 shrink-0" />
                    <span className="truncate">Auto-Saving: {linkedFileName}</span>
                  </div>
                  <p className="mt-0.5 text-[10.5px] text-emerald-300/80">
                    Every rating, author &amp; note writes to disk automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onUnlinkMemoryFile}
                  title="Unlink local save file"
                  className="shrink-0 cursor-pointer rounded p-1 text-emerald-300/80 hover:bg-black/30 hover:text-white"
                >
                  <Link2OffIcon className="size-3.5" />
                </button>
              </div>
            ) : linkedFileName && linkedFileNeedsReconnect ? (
              <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-950/40 p-2.5">
                <p className="text-[11px] leading-snug text-amber-100">
                  Browser restarted—click once to resume auto-saving to{" "}
                  <span className="font-mono font-semibold">{linkedFileName}</span>.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onReconnectMemoryFile()
                    setOpen(false)
                  }}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-amber-400/70 bg-amber-600/35 px-3 py-1.5 font-mono text-[10px] font-semibold text-amber-50 uppercase hover:bg-amber-600/50"
                >
                  <RefreshCwIcon className="size-3" />
                  <span>Resume Auto-Save</span>
                </button>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-400/25 bg-amber-950/20 px-2.5 py-2 text-[11px] leading-snug text-slate-300">
                Currently saved in browser storage only. Link a file on your device or download a backup so your
                radar is never lost.
              </div>
            )}
          </div>

          {/* Clear One-Click Backup Actions */}
          <div className="mt-3 flex flex-col gap-1.5">
            {supportsDiskMemory && (
              <button
                type="button"
                onClick={() => {
                  onLinkNewMemoryFile()
                  setOpen(false)
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-amber-400/60 bg-gradient-to-b from-amber-500/20 to-orange-950/35 px-3 py-2 text-left font-mono text-[10px] font-semibold text-amber-100 uppercase transition-colors hover:border-amber-300"
              >
                <HardDriveIcon className="size-3.5 text-amber-300" />
                <span>{linkedFileName ? "Switch Auto-Save File" : "Link Auto-Save File (.json)"}</span>
              </button>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onExportArchive()
                  setOpen(false)
                }}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0d1424] px-2.5 py-1.5 font-mono text-[9.5px] text-slate-200 uppercase hover:border-cyan-400/70 hover:text-white"
              >
                <DownloadIcon className="size-3 text-cyan-300" />
                <span>Download</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (supportsDiskMemory) {
                    onOpenMemoryFile()
                    setOpen(false)
                  } else {
                    importInputRef.current?.click()
                  }
                }}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0d1424] px-2.5 py-1.5 font-mono text-[9.5px] text-slate-200 uppercase hover:border-cyan-400/70 hover:text-white"
              >
                {supportsDiskMemory ? (
                  <FolderOpenIcon className="size-3 text-cyan-300" />
                ) : (
                  <UploadIcon className="size-3 text-cyan-300" />
                )}
                <span>Load File</span>
              </button>
            </div>
          </div>

          {/* Footer Links to Setup Wizard & Full Profile Drawer */}
          <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onOpenWelcomeWizard()
              }}
              className="cursor-pointer font-mono text-[9.5px] text-amber-300 hover:underline"
            >
              Open Setup Wizard
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onOpenProfileDrawer()
              }}
              className="cursor-pointer font-mono text-[9.5px] text-slate-400 hover:text-cyan-200"
            >
              Profiles &amp; Patches →
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
