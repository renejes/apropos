import { useState } from 'react'
import type { ProjectState } from '../../../shared/types'
import { Button } from '../components/ui'

export type WritingScopeInput = { visual_version_id?: string; scope?: 'marked' }
type ExportKind = 'penwright' | 'provenance' | 'easy-writing' | 'bibtex'
type EasyWritingDest = 'remembered' | 'new-blog' | 'new-paper' | 'existing'
type PenwrightDest = 'remembered' | 'pick'

export function writingScopeFromState(state: ProjectState, visualVersionId?: string): WritingScopeInput | null {
  if (visualVersionId) return { visual_version_id: visualVersionId }
  if (state.marks.length > 0) return { scope: 'marked' }
  const latest = state.visualVersions[state.visualVersions.length - 1]
  if (latest) return { visual_version_id: latest.id }
  return null
}

export default function ExportDialog({
  state,
  visualVersionId,
  onClose,
  onDone,
}: {
  state: ProjectState
  visualVersionId?: string
  onClose: () => void
  onDone: (msg: string) => void
}) {
  const remembered = state.project.easy_writing_dir
  const rememberedPenwright = state.project.penwright_dir ?? null
  const scope = writingScopeFromState(state, visualVersionId)
  const signedCount = state.sources.filter((s) => s.review_status === 'human_signed').length
  const [kind, setKind] = useState<ExportKind>(rememberedPenwright ? 'penwright' : 'provenance')
  const [dest, setDest] = useState<EasyWritingDest>(remembered ? 'remembered' : 'new-blog')
  const [pwDest, setPwDest] = useState<PenwrightDest>(rememberedPenwright ? 'remembered' : 'pick')
  const [busy, setBusy] = useState(false)
  const bibEmpty = kind === 'bibtex' && signedCount === 0

  const runEasyWriting = async () => {
    if (!scope) {
      onDone('Erst eine Version speichern oder Punkte markieren — Easy Writing braucht immer einen Scope.')
      return
    }
    setBusy(true)
    try {
      switch (dest) {
        case 'remembered': {
          if (!remembered) return
          const result = await window.api.exportEasyWriting({
            project_id: state.project.id,
            ...scope,
            target: 'existing',
            out_dir: remembered,
          })
          onDone(`Easy Writing: ${result.dir}`)
          break
        }
        case 'new-blog':
        case 'new-paper': {
          const parent = await window.api.pickDirectory('Elternordner für das Easy-Writing-Projekt')
          if (!parent) return
          const result = await window.api.exportEasyWriting({
            project_id: state.project.id,
            ...scope,
            target: 'new',
            out_dir: parent,
            project_type: dest === 'new-blog' ? 'blog' : 'paper',
          })
          onDone(`Easy Writing: ${result.dir}`)
          break
        }
        case 'existing': {
          const dir = await window.api.pickDirectory('Easy-Writing-Ordner (mit project.yaml)')
          if (!dir) return
          const result = await window.api.exportEasyWriting({
            project_id: state.project.id,
            ...scope,
            target: 'existing',
            out_dir: dir,
          })
          onDone(`Easy Writing: ${result.dir}`)
          break
        }
        default: {
          const _never: never = dest
          return _never
        }
      }
      onClose()
    } catch (err) {
      onDone(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const runBibtex = async (mode: 'save' | 'copy') => {
    if (signedCount === 0) {
      onDone('Keine übernommenen Quellen — erst Übernehmen auf dem Human Desk.')
      return
    }
    setBusy(true)
    try {
      if (mode === 'copy') {
        await window.api.copyBibliography(state.project.id)
        onDone('BibTeX der übernommenen Quellen in die Zwischenablage')
        onClose()
        return
      }
      const res = await window.api.exportBibliography(state.project.id)
      if (res.saved) {
        onDone(`Gespeichert: ${res.filePath}`)
        onClose()
      }
    } catch (err) {
      onDone(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const runPenwright = async () => {
    setBusy(true)
    try {
      let targetDir = rememberedPenwright ?? undefined
      if (pwDest === 'pick' || !targetDir) {
        const picked = await window.api.pickDirectory('Penwright-Projektordner wählen (mit main.typ)')
        if (!picked) return
        targetDir = picked
      }
      const res = await window.api.syncPenwright({
        project_id: state.project.id,
        out_dir: targetDir,
      })
      onDone(
        `Penwright synchronisiert (${res.signed_count} Quelle${res.signed_count === 1 ? '' : 'n'}, ${res.with_pdf_count} PDFs in sources/): ${res.dir}`
      )
      onClose()
    } catch (err) {
      onDone(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    switch (kind) {
      case 'penwright':
        await runPenwright()
        return
      case 'provenance': {
        setBusy(true)
        try {
          const res = await window.api.exportMarkdown(state.project.id, null)
          if (res.saved) {
            onDone(`Gespeichert: ${res.filePath}`)
            onClose()
          }
        } catch (err) {
          onDone(err instanceof Error ? err.message : String(err))
        } finally {
          setBusy(false)
        }
        return
      }
      case 'easy-writing':
        await runEasyWriting()
        return
      case 'bibtex':
        await runBibtex('save')
        return
      default: {
        const _never: never = kind
        return _never
      }
    }
  }

  const destDisabled = kind === 'easy-writing' && !scope

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        className="w-full max-w-lg rounded-[16px] border border-hairline bg-bg p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
        }}
      >
        <h2 id="export-title" className="text-base font-bold text-fg">
          Export
        </h2>
        <fieldset className="mt-4">
          <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">Format</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="export-kind" checked={kind === 'penwright'} onChange={() => setKind('penwright')} />
            Penwright — Bibliografie &amp; Research-Dossier
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="radio" name="export-kind" checked={kind === 'provenance'} onChange={() => setKind('provenance')} />
            Provenienz-Markdown
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="radio" name="export-kind" checked={kind === 'easy-writing'} onChange={() => setKind('easy-writing')} />
            Easy Writing
          </label>
          <label className="mt-1 flex items-center gap-2 text-sm">
            <input type="radio" name="export-kind" checked={kind === 'bibtex'} onChange={() => setKind('bibtex')} />
            BibTeX — übernommene Quellen
          </label>
        </fieldset>

        {kind === 'penwright' && (
          <fieldset className="mt-4">
            <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">Penwright-Projekt</legend>
            <p className="mb-2 text-sm leading-relaxed text-muted">
              Aktualisiert <code className="font-mono text-xs">references.bib</code> (PDFs als Kopie in <code className="font-mono text-xs">sources/</code>) und{' '}
              <code className="font-mono text-xs">apropos-dossier.md</code>. Jedes weitere „Übernehmen“ synchronisiert automatisch live nach Penwright.
            </p>
            {rememberedPenwright && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="pw-dest"
                  checked={pwDest === 'remembered'}
                  onChange={() => setPwDest('remembered')}
                />
                <span>
                  Verknüpftes Projekt aktualisieren
                  <span className="mt-0.5 block font-mono text-[11px] text-muted">{rememberedPenwright}</span>
                </span>
              </label>
            )}
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="pw-dest"
                checked={pwDest === 'pick'}
                onChange={() => setPwDest('pick')}
              />
              {rememberedPenwright ? 'Anderen Penwright-Ordner wählen' : 'Penwright-Projektordner wählen'}
            </label>
          </fieldset>
        )}

        {kind === 'easy-writing' && (
          <fieldset className="mt-4">
            <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">Ziel</legend>
            <p className="mb-2 text-sm leading-relaxed text-muted">
              Schreibt <code className="font-mono text-xs">research.mdx</code> und die Bibliografie. Schreibkapitel bleiben leer bzw.
              unangetastet. Beim Export in Easy Writing das Dossier abwählen.
            </p>
            {destDisabled && (
              <p className="mb-2 text-sm text-warn">Erst eine Karten-Version speichern oder Punkte markieren.</p>
            )}
            {remembered && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="ew-dest"
                  checked={dest === 'remembered'}
                  disabled={destDisabled}
                  onChange={() => setDest('remembered')}
                />
                <span>
                  Erneut schreiben
                  <span className="mt-0.5 block font-mono text-[11px] text-muted">{remembered}</span>
                </span>
              </label>
            )}
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="ew-dest"
                checked={dest === 'new-blog'}
                disabled={destDisabled}
                onChange={() => setDest('new-blog')}
              />
              Neuer Ordner — Blog
            </label>
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="ew-dest"
                checked={dest === 'new-paper'}
                disabled={destDisabled}
                onChange={() => setDest('new-paper')}
              />
              Neuer Ordner — Paper
            </label>
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="ew-dest"
                checked={dest === 'existing'}
                disabled={destDisabled}
                onChange={() => setDest('existing')}
              />
              In bestehenden Ordner
            </label>
          </fieldset>
        )}

        {kind === 'bibtex' && (
          <p className="mt-4 text-sm leading-relaxed text-muted">
            {signedCount > 0
              ? `${signedCount} übernommene Quelle${signedCount === 1 ? '' : 'n'}. BibTeX für Easy Writing, RIS für Citavi. Fehlende Angaben bleiben leer.`
              : 'Noch keine übernommenen Quellen. Erst auf dem Human Desk Übernehmen, dann die Datei für die Hausarbeit.'}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={onClose}>Abbrechen</Button>
          {kind === 'bibtex' && (
            <Button disabled={busy || bibEmpty} onClick={() => void runBibtex('copy')}>
              Kopieren
            </Button>
          )}
          {kind === 'bibtex' && (
            <Button
              disabled={busy || bibEmpty}
              onClick={() => {
                setBusy(true)
                void window.api
                  .exportRis(state.project.id)
                  .then((res) => {
                    if (res.saved) {
                      onDone(`Gespeichert: ${res.filePath}`)
                      onClose()
                    }
                  })
                  .catch((err: unknown) => onDone(err instanceof Error ? err.message : String(err)))
                  .finally(() => setBusy(false))
              }}
            >
              RIS
            </Button>
          )}
          <Button variant="primary" disabled={busy || destDisabled || bibEmpty} onClick={() => void submit()}>
            {kind === 'bibtex' ? 'Speichern' : 'Exportieren'}
          </Button>
        </div>
      </div>
    </div>
  )
}
