import type { ProjectState, Source, SourceSynthesis, SynthesisQuote } from './types'

/** Volltext ist da, sobald der gespeicherte Text Zeichen hat. Capture ohne Datei bleibt 0. */
export function documentHasFullText(doc: { char_len: number } | null | undefined): boolean {
  return Boolean(doc && doc.char_len > 0)
}

export function synthesisForSource(
  state: Pick<ProjectState, 'syntheses'>,
  sourceId: string
): SourceSynthesis | undefined {
  return state.syntheses.find((item) => item.source_id === sourceId)
}

export function signedSourcesForReport(state: Pick<ProjectState, 'sources'>): Source[] {
  return state.sources.filter((source) => source.review_status === 'human_signed' && source.is_retracted !== 1)
}

/** Belegzeile, die Penwright als `@citekey[S. 12]` übernehmen kann. */
export function formatSynthesisQuoteLine(source: Pick<Source, 'citekey'>, quote: SynthesisQuote): string {
  const key = source.citekey?.trim()
  const cite = key && quote.locator ? `@${key}[${quote.locator}]` : key ? `@${key}` : quote.locator
  const clean = quote.quote.replace(/\s+/g, ' ').trim()
  const hint = !quote.locator && quote.page_hint ? ` _(${quote.page_hint})_` : ''
  return cite ? `„${clean}“ \`${cite}\`${hint}` : `„${clean}“${hint}`
}

/**
 * Bericht aus den Quell-Synthesen übernommener Quellen.
 * Liegt noch keine Synthese, bleibt ein bisheriger Bericht sichtbar, ohne eine Seite zu erfinden.
 */
export function renderHandoverReport(
  state: Pick<ProjectState, 'project' | 'sources' | 'syntheses' | 'reportVersions'>
): string {
  const title = state.project.title
  const question = state.project.research_question?.trim() || '_(keine hinterlegt)_'
  const signed = signedSourcesForReport(state)
  const blocks = signed
    .map((source) => ({ source, synthesis: synthesisForSource(state, source.id) }))
    .filter((block): block is { source: Source; synthesis: SourceSynthesis } => Boolean(block.synthesis))

  if (blocks.length === 0) {
    const latest = state.reportVersions[state.reportVersions.length - 1]
    const lines = [
      `# Bericht · ${title}`,
      '',
      'Noch keine Synthese an einer übernommenen Quelle. Die Zusammenfassung und die Zitate legt die KI auf dem Human Desk an, sobald ein Volltext vorliegt. Quellen ohne PDF oder Text warten, bis der Text nachgelegt ist.',
      '',
      '## Forschungsfrage',
      '',
      question,
      '',
    ]
    if (latest?.content_markdown?.trim()) {
      lines.push('## Bisheriger Bericht', '', latest.content_markdown.trim(), '')
    }
    return lines.join('\n')
  }

  const lines = [
    `# Bericht · ${title}`,
    '',
    'Zusammengesetzt aus den Zusammenfassungen und Zitaten je übernommener Quelle. Die Seitenangabe steht so, dass Penwright direkt zitieren kann.',
    '',
    '## Forschungsfrage',
    '',
    question,
    '',
  ]
  for (const { source, synthesis } of blocks) {
    lines.push(`## ${source.title}`, '', synthesis.summary.trim(), '')
    if (synthesis.quotes.length > 0) {
      lines.push('Zitate für die Forschungsfrage:', '')
      for (const quote of synthesis.quotes) {
        lines.push(`- ${formatSynthesisQuoteLine(source, quote)}`)
      }
      lines.push('')
    }
  }
  const waiting = signed.filter((source) => !synthesisForSource(state, source.id))
  if (waiting.length > 0) {
    lines.push('## Übernommen, noch ohne Synthese', '')
    for (const source of waiting) lines.push(`- ${source.title}`)
    lines.push('')
  }
  return lines.join('\n')
}
