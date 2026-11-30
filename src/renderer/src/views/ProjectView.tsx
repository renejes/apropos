import { useCallback, useEffect, useMemo, useState } from 'react'
import { type ProjectState } from '../../../shared/types'
import { buildAgentDeskFolders, buildHumanDeskFolders, deskSurfaceForFocus } from '../../../shared/desk'
import { Badge, Button } from '../components/ui'
import AgentChat from './AgentChat'
import NotebookView from './NotebookView'
import DeskTab, { type DeskFocus } from './tabs/DeskTab'
import PlanTab from './tabs/PlanTab'
import ClaimsTab from './tabs/ClaimsTab'
import MapTab from './tabs/MapTab'
import CarriersTab from './tabs/CarriersTab'
import ReportsTab from './tabs/ReportsTab'
import ExportDialog from './ExportDialog'

type PaneId = 'plan' | 'agent' | 'desk' | 'claims' | 'map' | 'carriers' | 'report'

export default function ProjectView({
  projectId,
  onChanged,
  onOpenProject,
}: {
  projectId: string
  onChanged: () => void
  onOpenProject?: (id: string) => void
}) {
  const [state, setState] = useState<ProjectState | null>(null)
  const [pane, setPane] = useState<PaneId>('plan')
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [deskFocus, setDeskFocus] = useState<DeskFocus | null>(null)

  const openDocument = (documentId: string, start?: number, end?: number, snapshot: ProjectState | null = state) => {
    setDeskFocus({ documentId, start, end })
    setPane(snapshot && deskSurfaceForFocus(snapshot, { documentId }) === 'human' ? 'desk' : 'agent')
  }

  const reload = useCallback(async () => {
    const next = await window.api.getProjectState(projectId)
    setState(next)
    onChanged()
    return next
  }, [projectId, onChanged])

  useEffect(() => {
    void reload()
    const t = setInterval(() => void reload(), 5000)
    return () => clearInterval(t)
  }, [reload])

  const deskCounts = useMemo(() => {
    if (!state) return { agentOpen: 0, humanOpen: 0, carriersOpen: 0 }
    const profileByCarrier = new Map(state.carrierProfiles.map((p) => [p.carrier_id, p]))
    const carriersOpen = state.carriers.filter((c) => {
      const p = profileByCarrier.get(c.id)
      return !p || p.review_status === 'pending'
    }).length
    return {
      agentOpen: buildAgentDeskFolders(state).filter((f) => f.pile === 'open').length,
      humanOpen: buildHumanDeskFolders(state).filter((f) => f.section !== 'likely' && f.pile === 'open').length,
      carriersOpen,
    }
  }, [state])

  if (!state) {
    return <div className="flex h-full items-center justify-center font-mono text-xs text-muted">lädt …</div>
  }

  if (state.project.kind === 'notebook') {
    return <NotebookView projectId={projectId} state={state} onReload={reload} onOpenProject={onOpenProject} />
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <header className="shrink-0 border-b border-line bg-sidebar/90 px-6 pt-4 pb-3 backdrop-blur-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[17px] font-bold tracking-[-0.015em] text-fg">{state.project.title}</h1>
              <Badge tone="slate">{state.project.mode === 'academic' ? 'akademisch' : 'business'}</Badge>
              {state.project.policy_preset && <Badge tone="slate">{state.project.policy_preset}</Badge>}
            </div>
            {state.project.research_question && <p className="mt-0.5 truncate text-[13px] text-secondary">{state.project.research_question}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              icon="upload_file"
              onClick={async () => {
                try {
                  const res = await window.api.uploadCorpus(projectId)
                  if (res.errors.length) {
                    setExportMsg(res.errors.map((e) => `${e.filename}: ${e.message}`).join(' · '))
                  } else if (res.filenames.length) {
                    setExportMsg(`${res.filenames.length} Datei(en) im Korpus`)
                    void reload()
                  }
                  setTimeout(() => setExportMsg(null), 4000)
                } catch (err) {
                  setExportMsg(err instanceof Error ? err.message : String(err))
                  setTimeout(() => setExportMsg(null), 5000)
                }
              }}
              title="PDF oder Text als mögliche Quelle ablegen"
            >
              PDFs reinlegen
            </Button>
            <Button
              onClick={async () => {
                try {
                  const nb = await window.api.createNotebookFromResearch(projectId)
                  onChanged()
                  onOpenProject?.(nb.id)
                } catch (err) {
                  setExportMsg(err instanceof Error ? err.message : String(err))
                  setTimeout(() => setExportMsg(null), 5000)
                }
              }}
              title="Notebook, das diesen Korpus liest"
            >
              Notebook aus diesem Projekt
            </Button>
            <Button
              icon="content_copy"
              onClick={async () => {
                await window.api.copyMarkdown(projectId, null)
                setExportMsg('Export in Zwischenablage kopiert')
                setTimeout(() => setExportMsg(null), 2500)
              }}
              title="Provenienz-Export in die Zwischenablage"
            >
              Kopieren
            </Button>
            <Button variant="primary" icon="download" onClick={() => setExportOpen(true)} title="Provenienz, Penwright oder BibTeX">
              Export
            </Button>
          </div>
        </div>
        {exportMsg && (
          <div className="mt-2 inline-flex items-center rounded-[8px] border border-ok-border bg-ok-bg px-2.5 py-1 text-xs font-medium text-ok">
            {exportMsg}
          </div>
        )}
        {(deskCounts.humanOpen > 0 || deskCounts.agentOpen > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
            {deskCounts.humanOpen > 0 && (
              <button
                type="button"
                onClick={() => setPane('desk')}
                className="cursor-pointer rounded-full border border-accent-border bg-accent-soft px-2.5 py-0.5 font-medium text-accent transition-colors hover:bg-accent hover:text-white"
              >
                Human Desk · {deskCounts.humanOpen} offen
              </button>
            )}
            {deskCounts.agentOpen > 0 && (
              <button
                type="button"
                onClick={() => setPane('agent')}
                className="cursor-pointer rounded-full border border-line bg-bg px-2.5 py-0.5 font-medium text-secondary transition-colors hover:border-accent-border hover:text-accent"
              >
                Agent-Desk · {deskCounts.agentOpen} in Arbeit
              </button>
            )}
          </div>
        )}
      </header>

      {exportOpen && (
        <ExportDialog
          state={state}
          onClose={() => setExportOpen(false)}
          onDone={(msg) => {
            setExportMsg(msg)
            setTimeout(() => setExportMsg(null), 4000)
            void reload()
          }}
        />
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[42%] min-w-[300px] max-w-[560px] shrink-0 flex-col border-r border-line bg-bg">
          <AgentChat
            projectId={projectId}
            onRunEnd={() => void reload()}
            onCorpusChange={() => void reload()}
            onFollowDoc={(follow) => {
              void reload().then((next) => {
                openDocument(
                  follow.documentId,
                  follow.start !== follow.end ? follow.start : undefined,
                  follow.start !== follow.end ? follow.end : undefined,
                  next
                )
              })
            }}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-col bg-desk">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-bg px-4">
            <button
              type="button"
              onClick={() => setPane('plan')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'plan' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Plan
              {(state.researchBrief?.status === 'draft' || state.pendingBriefDraft) && <Badge tone="amber">Entwurf</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('agent')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'agent' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Agent-Desk
              {deskCounts.agentOpen > 0 && <Badge tone="slate">{deskCounts.agentOpen}</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('desk')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'desk' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Human Desk
              {deskCounts.humanOpen > 0 && <Badge tone="amber">{deskCounts.humanOpen}</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('claims')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'claims' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Synthese
              {state.claims.length > 0 && <Badge tone="slate">{state.claims.length}</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('map')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'map' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Karte
              {state.marks.length > 0 && <Badge tone="amber">{state.marks.length}</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('carriers')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'carriers' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Träger
              {deskCounts.carriersOpen > 0 && <Badge tone="amber">{deskCounts.carriersOpen}</Badge>}
            </button>
            <button
              type="button"
              onClick={() => setPane('report')}
              className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
                pane === 'report' ? 'border-accent font-semibold text-accent' : 'border-transparent font-medium text-secondary hover:text-fg'
              }`}
            >
              Bericht
              {state.reportVersions.length > 0 && <Badge tone="slate">{state.reportVersions.length}</Badge>}
            </button>
          </nav>
          <div
            className={`min-h-0 flex-1 ${
              pane === 'report' || pane === 'claims' || pane === 'map' || pane === 'carriers'
                ? 'overflow-y-auto p-6'
                : 'overflow-hidden bg-bg'
            }`}
          >
            {pane === 'plan' && (
              <PlanTab
                state={state}
                onReload={reload}
                onOpenProject={onOpenProject}
                onOpenSource={(sourceId) => {
                  setDeskFocus({ sourceId })
                  setPane('desk')
                }}
                onOpenClaim={() => setPane('claims')}
              />
            )}
            {pane === 'agent' && (
              <DeskTab
                surface="agent"
                state={state}
                onReload={reload}
                focus={deskFocus}
                onFocusConsumed={() => setDeskFocus(null)}
              />
            )}
            {pane === 'desk' && (
              <DeskTab
                surface="human"
                state={state}
                onReload={reload}
                focus={deskFocus}
                onFocusConsumed={() => setDeskFocus(null)}
              />
            )}
            {pane === 'claims' && (
              <ClaimsTab
                state={state}
                onOpenSource={(sourceId, range) => {
                  setDeskFocus({ sourceId, start: range?.start, end: range?.end })
                  setPane('desk')
                }}
              />
            )}
            {pane === 'map' && (
              <MapTab
                state={state}
                onReload={reload}
                onOpenSource={(sourceId) => {
                  setDeskFocus({ sourceId })
                  setPane('desk')
                }}
              />
            )}
            {pane === 'carriers' && <CarriersTab state={state} onReload={reload} />}
            {pane === 'report' && <ReportsTab state={state} onReload={reload} />}
          </div>
        </div>
      </div>
    </div>
  )
}
