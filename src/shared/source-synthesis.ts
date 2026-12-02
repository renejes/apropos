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

/** Belegzeile, die Penwright als `@citekey[S. 12]` übernehmen kann. */
export function formatSynthesisQuoteLine(source: Pick<Source, 'citekey'>, quote: SynthesisQuote): string {
  const key = source.citekey?.trim()
  const cite = key && quote.locator ? `@${key}[${quote.locator}]` : key ? `@${key}` : quote.locator
  const clean = quote.quote.replace(/\s+/g, ' ').trim()
  const hint = !quote.locator && quote.page_hint ? ` _(${quote.page_hint})_` : ''
  return cite ? `„${clean}“ \`${cite}\`${hint}` : `„${clean}“${hint}`
}
