import { useMemo, useState } from 'react'
import { buildSynthesisMatrix, type SynthesisSourceCell } from '../../../../shared/synthesis-matrix'
import type { ProjectState, SupportType } from '../../../../shared/types'
import { Badge, Card, EmptyState, Icon, statusBadge } from '../../components/ui'

/**
 * Wissenschaftliche Synthese & Aussagen:
 * 1. Synthese-Matrix nach Teilfragen (Evidenzstärke, Methodik/Stichprobe N, Stützung vs. Widersprüche)
 * 2. Einzelaussagen (Claims) mit ihren verifizierten Belegkanten
 */
export default function ClaimsTab({
  state,
  onOpenSource,
}: {
  state: ProjectState
  onOpenSource: (sourceId: string, range?: { start: number; end: number }) => void
}) {
  const hasMatrixContent = state.subQuestions.length > 0 || state.sources.length > 0
  const [view, setView] = useState<'matrix' | 'claims'>(hasMatrixContent ? 'matrix' : 'claims')

  const matrix = useMemo(() => buildSynthesisMatrix(state, { onlySigned: false }), [state])
  const sourceIndex = useMemo(() => new Map(state.sources.map((s, i) => [s.id, i + 1])), [state.sources])

  if (!hasMatrixContent && state.claims.length === 0) {
    return (
      <EmptyState
        icon="fact_check"
        title="Noch keine Synthese oder Aussagen"
        hint="Sobald Teilfragen, Quellen und Aussagen vorliegen, siehst du hier die Synthese-Matrix (inkl. Studiendesign, Stichprobe N und Widersprüchen) sowie alle verknüpften Belegkanten."
      />
    )
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-[9px] bg-[#e9eaee] p-[3px] gap-0.5">
          <button
            type="button"
            onClick={() => setView('matrix')}
            className={`cursor-pointer rounded-[6px] px-3 py-1 text-xs transition-all ${
              view === 'matrix'
                ? 'bg-bg font-semibold text-accent shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'font-medium text-secondary hover:text-fg'
            }`}
          >
            Synthese-Matrix ({matrix.blocks.length})
          </button>
          <button
            type="button"
            onClick={() => setView('claims')}
            className={`cursor-pointer rounded-[6px] px-3 py-1 text-xs transition-all ${
              view === 'claims'
                ? 'bg-bg font-semibold text-accent shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'font-medium text-secondary hover:text-fg'
            }`}
          >
            Einzelaussagen ({state.claims.length})
          </button>
        </div>
        {matrix.globalControversies.length > 0 && (
          <Badge tone="red" icon="compare_arrows">
            {matrix.globalControversies.length}{' '}
            {matrix.globalControversies.length === 1 ? 'Forschungskontroverse' : 'Forschungskontroversen'}
          </Badge>
        )}
      </div>

      {view === 'matrix' ? (
        <div className="space-y-6">
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <Icon name="info" className="!text-[14px]" />
            Vergleicht alle Quellen je Teilfrage nach Evidenzstärke, Studiendesign und Stichprobe. Übernommene Quellen fließen automatisch als Synthese-Tabelle in <code className="font-mono">apropos-dossier.md</code> für Penwright ein.
          </p>

          {matrix.blocks.map((block) => {
            const covered = block.signedCount >= block.minSources
            return (
              <Card key={block.subQuestionId} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-hairline pb-3">
                  <div>
                    <h3 className="text-sm font-semibold leading-snug">{block.question}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone={covered ? 'emerald' : 'amber'}>
                        {block.signedCount}/{block.minSources} übernommen
                      </Badge>
                      {block.openCount > 0 && <Badge tone="slate">{block.openCount} offen</Badge>}
                      {block.empiricalSignedCount > 0 && <span>{block.empiricalSignedCount} empirisch</span>}
                      {block.primarySampleSum > 0 && (
                        <span>Primär-N gesamt: {block.primarySampleSum.toLocaleString('de-DE')}</span>
                      )}
                    </div>
                  </div>
                </div>

                {block.controversies.length > 0 && (
                  <div className="mt-3 rounded-[10px] border border-warn-border bg-warn-bg p-3 text-xs">
                    <div className="font-semibold text-warn">Widerspruch / Kontroverse in der Beleglage (wichtig für Diskussion!)</div>
                    <ul className="mt-1.5 space-y-1 text-fg">
                      {block.controversies.map((c) => (
                        <li key={c.claimId}>
                          <span className="font-medium">{c.claimText}</span>
                          <span className="ml-2 text-muted">
                            {c.supporting.length > 0 && <>Stützt: <code className="font-mono">{c.supporting.join(', ')}</code> · </>}
                            Widerspricht: <code className="font-mono text-bad">{c.contrasting.join(', ')}</code>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {block.cells.length === 0 ? (
                  <p className="mt-3 text-xs text-muted">Noch keine Quelle dieser Teilfrage zugeordnet.</p>
                ) : (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline font-mono text-[11px] uppercase tracking-wider text-muted">
                          <th className="py-2 pr-3">Quelle</th>
                          <th className="py-2 pr-3">Methodik &amp; N</th>
                          <th className="py-2 pr-3">Kernbefund</th>
                          <th className="py-2 pr-3">Rolle</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {block.cells.map((cell) => (
                          <MatrixRow key={cell.sourceId} cell={cell} onOpen={() => onOpenSource(cell.sourceId)} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )
          })}

          {matrix.unassignedCells.length > 0 && (
            <Card className="p-4">
              <h3 className="text-sm font-semibold text-warn">Noch keiner Teilfrage zugeordnet ({matrix.unassignedCells.length})</h3>
              <p className="mt-1 text-xs text-muted">Öffne die Akte, um sie einer oder mehreren Teilfragen zuzuweisen.</p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <tbody className="divide-y divide-hairline">
                    {matrix.unassignedCells.map((cell) => (
                      <MatrixRow key={cell.sourceId} cell={cell} onOpen={() => onOpenSource(cell.sourceId)} />
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      ) : state.claims.length === 0 ? (
        <EmptyState
          icon="fact_check"
          title="Noch keine Einzelaussagen verknüpft"
          hint="Die KI verknüpft Berichts-Aussagen über link_claim_to_source mit Quellen und Belegstellen — inklusive widersprechender Quellen (contrasts)."
        />
      ) : (
        <div className="space-y-3">
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <Icon name="info" className="!text-[14px]" />
            Belegkante anklicken → Akte auf dem Human Desk direkt an der Belegstelle öffnen.
          </p>
          {state.claims.map((claim) => {
            const links = state.links.filter((l) => l.claim_id === claim.id)
            return (
              <Card key={claim.id} className="p-4">
                <div className="flex items-start gap-2">
                  <Icon name="format_quote" className="mt-0.5 text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium leading-snug">{claim.claim_text}</p>
                    {claim.report_section && <div className="mt-0.5 text-xs text-muted">Abschnitt: {claim.report_section}</div>}

                    <div className="mt-3 space-y-2">
                      {links.length === 0 && (
                        <div className="flex items-center gap-1.5 text-xs text-bad">
                          <Icon name="warning" className="!text-[15px]" /> Unbelegt — keine Quelle verknüpft
                        </div>
                      )}
                      {links.map((link) => {
                        const src = state.sources.find((s) => s.id === link.source_id)
                        const start = link.quote_start ?? src?.quote_start ?? undefined
                        const end = link.quote_end ?? src?.quote_end ?? undefined
                        const range = start != null && end != null && end > start ? { start, end } : undefined
                        return (
                          <button
                            key={link.id}
                            onClick={() => onOpenSource(link.source_id, range)}
                            disabled={!src}
                            title={src ? 'Akte auf dem Human Desk öffnen' : 'Quelle nicht in diesem Projekt'}
                            className="group w-full cursor-pointer rounded-[10px] border border-hairline bg-bg p-2.5 text-left transition-colors hover:border-accent-border hover:bg-accent-soft/30 disabled:cursor-not-allowed"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <Badge tone="slate">
                                {src?.citekey ? `@${src.citekey}` : `[S${sourceIndex.get(link.source_id) ?? '?'}]`}
                              </Badge>
                              {src?.is_retracted === 1 && <Badge tone="red">ZURÜCKGEZOGEN</Badge>}
                              <span className="truncate font-medium text-muted">{src?.title ?? link.source_id}</span>
                              <SupportBadge type={link.support_type} />
                              <VerificationBadge status={link.verification_status} />
                              {link.confidence && <span className="text-muted">Konfidenz: {link.confidence}</span>}
                              <Icon
                                name="open_in_new"
                                className="!text-[14px] ml-auto text-muted transition-colors group-hover:text-fg"
                              />
                            </div>
                            <div className="mt-1.5 text-xs italic text-muted">„{link.quote_span}“</div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}

function MatrixRow({ cell, onOpen }: { cell: SynthesisSourceCell; onOpen: () => void }) {
  return (
    <tr className="cursor-pointer hover:bg-wash" onClick={onOpen}>
      <td className="py-2.5 pr-3 align-top">
        <div className="font-mono text-[11px] font-medium text-fg">{cell.typstCite}</div>
        <div className="text-[11px] text-muted">
          {cell.authorsShort}
          {cell.year ? ` (${cell.year})` : ''}
        </div>
      </td>
      <td className="py-2.5 pr-3 align-top text-muted">{cell.methodologyLabel}</td>
      <td className="max-w-md py-2.5 pr-3 align-top">
        <div className="text-fg">{cell.extraction}</div>
      </td>
      <td className="py-2.5 pr-3 align-top">
        <div className="flex flex-wrap gap-1">
          {cell.stances.length === 0 ? (
            <Badge tone="slate">Beleg</Badge>
          ) : (
            cell.stances.map((st) => <SupportBadge key={st} type={st} />)
          )}
        </div>
      </td>
      <td className="py-2.5 align-top">
        <div className="flex flex-wrap gap-1">
          {cell.isRetracted && <Badge tone="red">ZURÜCKGEZOGEN</Badge>}
          {statusBadge(cell.reviewStatus)}
        </div>
      </td>
    </tr>
  )
}

function SupportBadge({ type }: { type: SupportType }) {
  if (type === 'supports')
    return (
      <Badge tone="emerald" icon="thumb_up">
        stützt
      </Badge>
    )
  if (type === 'contrasts')
    return (
      <Badge tone="red" icon="thumb_down">
        widerspricht
      </Badge>
    )
  return (
    <Badge tone="slate" icon="remove">
      erwähnt
    </Badge>
  )
}

function VerificationBadge({ status }: { status: string }) {
  switch (status) {
    case 'supported':
      return (
        <Badge tone="emerald" icon="check_circle">
          verifiziert
        </Badge>
      )
    case 'partial':
      return (
        <Badge tone="amber" icon="incomplete_circle">
          teilweise
        </Badge>
      )
    case 'unsupported':
      return (
        <Badge tone="red" icon="cancel">
          nicht gestützt
        </Badge>
      )
    case 'source_unreachable':
      return (
        <Badge tone="slate" icon="public_off">
          Quelle unerreichbar
        </Badge>
      )
    default:
      return (
        <Badge tone="amber" icon="schedule">
          Verifikation offen
        </Badge>
      )
  }
}
