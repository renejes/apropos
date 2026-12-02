import { useCallback, useEffect, useState } from 'react'
import type { ProjectSummary } from '../../shared/types'
import { APP_NAME } from '../../shared/brand'
import { Button, Icon } from './components/ui'
import ProjectView from './views/ProjectView'
import SettingsView from './views/SettingsView'
import NewProjectDialog from './views/NewProjectDialog'
import ManualDialog from './views/ManualDialog'

type PaneKey = 'sidebar' | 'chat' | 'desk'

type Panes = Record<PaneKey, boolean>

const PANE_STORAGE = 'apropos.panes'

function loadPanes(): Panes {
  try {
    const raw = localStorage.getItem(PANE_STORAGE)
    if (!raw) return { sidebar: true, chat: true, desk: true }
    const parsed = JSON.parse(raw) as Partial<Panes>
    return {
      sidebar: parsed.sidebar !== false,
      chat: parsed.chat !== false,
      desk: parsed.desk !== false,
    }
  } catch {
    return { sidebar: true, chat: true, desk: true }
  }
}

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [view, setView] = useState<'project' | 'settings'>('project')
  const [showNew, setShowNew] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [mcpRunning, setMcpRunning] = useState<boolean | null>(null)
  const [showManual, setShowManual] = useState(false)
  const [panes, setPanes] = useState<Panes>(loadPanes)

  const togglePane = useCallback((pane: PaneKey) => {
    setPanes((current) => {
      const next = { ...current, [pane]: !current[pane] }
      localStorage.setItem(PANE_STORAGE, JSON.stringify(next))
      return next
    })
  }, [])

  const revealDesk = useCallback(() => {
    setPanes((current) => {
      if (current.desk) return current
      const next = { ...current, desk: true }
      localStorage.setItem(PANE_STORAGE, JSON.stringify(next))
      return next
    })
  }, [])

  const refresh = useCallback(async () => {
    const list = await window.api.listProjects()
    setProjects(list)
    setSelectedId((cur) => cur ?? list[0]?.id ?? null)
  }, [])

  useEffect(() => {
    void refresh()
    const t = setInterval(() => void refresh(), 5000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    const load = () => window.api.serverInfo().then((i) => setMcpRunning(i.running))
    void load()
    const t = setInterval(() => void load(), 5000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => window.api.onOpenManual(() => setShowManual(true)), [])

  useEffect(() => window.api.onTogglePane((pane) => togglePane(pane)), [togglePane])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const mod = event.metaKey || event.ctrlKey
      if (!mod) return
      if (event.altKey && (event.key === 'b' || event.key === 'B')) {
        event.preventDefault()
        togglePane('sidebar')
        return
      }
      if (!event.shiftKey && !event.altKey && (event.key === 'j' || event.key === 'J')) {
        event.preventDefault()
        togglePane('chat')
        return
      }
      if (event.altKey && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault()
        togglePane('desk')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePane])

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleteBusy(true)
    setDeleteError(null)
    const id = deleteTarget.id
    const fallbackId = projects.find((p) => p.id !== id)?.id ?? null
    setSelectedId((cur) => (cur === id ? fallbackId : cur))
    try {
      const { deleted } = await window.api.deleteProject(id)
      setDeleteTarget(null)
      const list = await window.api.listProjects()
      setProjects(list)
      setSelectedId((cur) => {
        if (cur && list.some((p) => p.id === cur)) return cur
        return list[0]?.id ?? null
      })
      if (!deleted) setSelectedId(id)
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Löschen fehlgeschlagen.')
      await refresh()
      setSelectedId(id)
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <div className="flex h-full bg-desk text-fg">
      {panes.sidebar && (
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sidebar">
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-accent text-white shadow-[0_2px_6px_rgba(2,132,199,0.28)]">
            <Icon name="book_check" className="!text-[17px]" />
          </div>
          <div className="min-w-0">
            <div className="text-[14.5px] font-bold tracking-[-0.01em] text-fg leading-tight">{APP_NAME}</div>
            <div className="text-[11.5px] text-muted leading-tight">Transparente KI-Research</div>
          </div>
        </div>

        <div className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">Projekte</span>
          <button
            type="button"
            onClick={() => setShowNew(true)}
            title="Neues Projekt"
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line bg-bg px-2.5 py-1 text-[11px] font-semibold text-fg transition-colors hover:border-accent hover:text-accent"
          >
            <Icon name="add" className="!text-[12px]" />
            Neu
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
          {projects.length === 0 && (
            <div className="rounded-[10px] border border-dashed border-line bg-bg/60 px-3 py-5 text-center text-xs text-muted">
              Noch keine Projekte.
              <br />
              Lege eines an — oder lass deine KI per MCP eines anlegen.
            </div>
          )}
          {projects.map((p) => {
            const active = selectedId === p.id && view === 'project'
            return (
              <div
                key={p.id}
                className={`group flex items-stretch rounded-[10px] border transition-colors ${
                  active
                    ? 'border-accent-border bg-accent-soft text-accent shadow-[0_1px_3px_rgba(2,132,199,0.08)]'
                    : 'border-transparent text-fg hover:border-line hover:bg-bg'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(p.id)
                    setView('project')
                  }}
                  className="min-w-0 flex-1 cursor-pointer px-3 py-2 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`truncate text-[13px] ${active ? 'font-semibold text-accent' : 'font-medium text-fg'}`}>
                      {p.title}
                    </span>
                    {p.pending_count > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-px font-mono text-[10.5px] font-semibold ${
                          active ? 'bg-accent text-white' : 'bg-warn-bg text-warn'
                        }`}
                      >
                        {p.pending_count}
                      </span>
                    )}
                  </div>
                  <div className={`mt-0.5 text-[11px] ${active ? 'text-accent/80' : 'text-muted'}`}>
                    {p.kind === 'notebook'
                      ? `Notebook · ${p.note_count} Notizen · ${p.source_count} Belege`
                      : `${p.source_count} Quellen · ${p.signed_count} frei · ${p.mode === 'academic' ? 'akademisch' : 'business'}`}
                  </div>
                </button>
                <button
                  type="button"
                  title="Projekt löschen"
                  onClick={() => setDeleteTarget(p)}
                  className={`shrink-0 cursor-pointer rounded-r-[9px] px-2 transition-opacity ${
                    active
                      ? 'text-accent/60 hover:text-bad'
                      : 'text-muted opacity-0 group-hover:opacity-100 hover:text-bad'
                  }`}
                >
                  <Icon name="delete" className="icon-sm" />
                </button>
              </div>
            )
          })}
        </nav>

        <div className="border-t border-line p-2.5">
          <button
            type="button"
            onClick={() => setView('settings')}
            className={`flex w-full cursor-pointer items-center gap-2 rounded-[9px] border px-3 py-2 text-[13px] font-medium transition-colors ${
              view === 'settings'
                ? 'border-accent-border bg-accent-soft font-semibold text-accent'
                : 'border-transparent text-secondary hover:border-line hover:bg-bg hover:text-fg'
            }`}
          >
            <Icon name="settings" className="icon-sm" />
            Einstellungen
            {mcpRunning != null && (
              <span
                className={`ml-auto h-2 w-2 rounded-full ${mcpRunning ? 'bg-ok' : 'bg-bad'}`}
                title={mcpRunning ? 'MCP läuft' : 'MCP gestoppt — App muss gestartet sein; Agent-Modus, nicht Chat'}
              />
            )}
          </button>
        </div>
      </aside>
      )}

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
        <div className="flex shrink-0 items-center gap-1 border-b border-line bg-sidebar px-2 py-1">
          <PaneToggle label="Seitenleiste" icon="panel_left" pressed={panes.sidebar} shortcut="⌘⌥B" onClick={() => togglePane('sidebar')} />
          <PaneToggle label="Chat" icon="forum" pressed={panes.chat} shortcut="⌘J" onClick={() => togglePane('chat')} />
          <PaneToggle label="Desk" icon="panel_right" pressed={panes.desk} shortcut="⌘⌥D" onClick={() => togglePane('desk')} />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {view === 'settings' ? (
            <SettingsView onSeeded={refresh} />
          ) : selectedId ? (
            <ProjectView
              key={selectedId}
              projectId={selectedId}
              onChanged={refresh}
              showChat={panes.chat}
              showDesk={panes.desk}
              onRevealDesk={revealDesk}
              onOpenProject={(id) => setSelectedId(id)}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-desk text-muted">
              <p className="max-w-md text-center text-sm text-secondary">
                Wähle links ein Projekt. Research läuft im Agent-Chat — Notebook über Quellen und Notizen.
              </p>
            </div>
          )}
        </div>
      </main>

      {showManual && <ManualDialog onClose={() => setShowManual(false)} />}

      {showNew && (
        <NewProjectDialog
          onClose={() => setShowNew(false)}
          onCreated={async (id) => {
            setShowNew(false)
            await refresh()
            setSelectedId(id)
            setView('project')
          }}
        />
      )}

      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!deleteBusy) {
              setDeleteTarget(null)
              setDeleteError(null)
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-project-title"
            className="w-full max-w-md rounded-[16px] border border-hairline bg-bg p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !deleteBusy) setDeleteTarget(null)
            }}
          >
            <h2 id="delete-project-title" className="text-base font-bold text-fg">
              Projekt löschen
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-secondary">
              „{deleteTarget.title}“ wird unwiderruflich entfernt — Quellen, Korpus, Chats und der Agent-Workspace. Ein
              Easy-Writing-Ordner auf der Platte bleibt.
            </p>
            {deleteError && <p className="mt-3 text-sm text-bad">{deleteError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <Button disabled={deleteBusy} onClick={() => { setDeleteTarget(null); setDeleteError(null) }}>
                Abbrechen
              </Button>
              <Button variant="danger" disabled={deleteBusy} onClick={() => void confirmDelete()}>
                Löschen
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function PaneToggle({
  label,
  icon,
  pressed,
  shortcut,
  onClick,
}: {
  label: string
  icon: string
  pressed: boolean
  shortcut: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={pressed ? `${label} ausblenden (${shortcut})` : `${label} einblenden (${shortcut})`}
      onClick={onClick}
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
        pressed ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-bg hover:text-fg'
      }`}
    >
      <Icon name={icon} className="!text-[14px]" />
      {label}
    </button>
  )
}
