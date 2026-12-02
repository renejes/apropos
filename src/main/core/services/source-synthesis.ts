import { z } from 'zod'
import { resolveCitedPage } from '../../../shared/page-offset'
import { resolveQuoteAnchors } from '../../../shared/quote-anchors'
import type { SourceSynthesis, SynthesisQuote } from '../../../shared/types'
import type { Repo } from '../repo'
import { formatLocator } from './bibliography-format'
import { ServiceError } from './research'

const quoteInputSchema = z.object({
  quote_start_anchor: z.string().min(6).optional(),
  quote_end_anchor: z.string().min(1).optional(),
  near_offset: z.number().int().min(0).optional(),
  quote_start: z.number().int().min(0).optional(),
  quote_end: z.number().int().min(1).optional(),
})

const synthesisInputSchema = z.object({
  project_id: z.string().min(1),
  source_id: z.string().min(1),
  summary: z.string().trim().min(40).max(4000),
  quotes: z.array(quoteInputSchema).min(1).max(6),
})

function parseOrThrow(input: unknown): z.infer<typeof synthesisInputSchema> {
  const parsed = synthesisInputSchema.safeParse(input)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
    throw new ServiceError(
      'synthesis_invalid',
      `Eingabe ungültig — ${detail}`,
      'Korrigiere die genannten Felder und rufe set_source_synthesis erneut auf.'
    )
  }
  return parsed.data
}

/**
 * Synthese einer Quelle: Zusammenfassung zur Forschungsfrage plus Zitate aus dem gespeicherten Volltext.
 * Die Seite rechnet der Server. Ohne Volltext gibt es keine Synthese.
 */
export function setSourceSynthesis(repo: Repo, rawInput: unknown, actor: string): SourceSynthesis {
  const input = parseOrThrow(rawInput)
  const source = repo.getSource(input.source_id)
  if (!source || source.project_id !== input.project_id) {
    throw new ServiceError(
      'synthesis_source_missing',
      'Diese Quelle liegt nicht in diesem Projekt.',
      'Nimm die source_id aus get_project_state, nicht aus dem Screening und nicht aus einem anderen Projekt.'
    )
  }
  if (!source.document_id) {
    throw new ServiceError(
      'synthesis_needs_fulltext',
      'Diese Quelle hat noch keinen Volltext. Die Synthese entsteht erst, nachdem ein PDF oder Text nachgelegt wurde.',
      'Leg die Datei auf genau dieses Werk. Danach read_document und set_source_synthesis. Vorher nicht zusammenfassen.'
    )
  }
  const doc = repo.getDocument(source.document_id)
  if (!doc || doc.project_id !== input.project_id || doc.char_len <= 0 || !doc.text.trim()) {
    throw new ServiceError(
      'synthesis_needs_fulltext',
      'Der Volltext dieser Quelle ist noch nicht gespeichert. Die Synthese entsteht erst, nachdem ein PDF oder Text nachgelegt wurde.',
      'Warte auf den Capture oder leg die PDF auf dem Human Desk nach. Danach read_document und set_source_synthesis.'
    )
  }

  const quotes: SynthesisQuote[] = input.quotes.map((quote, index) => {
    const hasOffsets = quote.quote_start != null && quote.quote_end != null
    const hasAnchor = Boolean(quote.quote_start_anchor?.trim())
    if (!hasOffsets && !hasAnchor) {
      throw new ServiceError(
        'synthesis_quote_missing',
        `Zitat ${index + 1} hat weder Offsets noch einen Textanker.`,
        'Übergib quote_start_anchor und quote_end_anchor aus read_document, oder quote_start und quote_end.'
      )
    }
    let start = quote.quote_start ?? null
    let end = quote.quote_end ?? null
    if (start == null || end == null) {
      const anchored = resolveQuoteAnchors(doc.text, {
        startAnchor: quote.quote_start_anchor ?? '',
        endAnchor: quote.quote_end_anchor,
        nearOffset: quote.near_offset,
        minChars: 20,
        maxChars: 2000,
      })
      if (!anchored.ok) {
        throw new ServiceError(
          'synthesis_quote_anchor',
          `Zitat ${index + 1}: ${anchored.message}`,
          'Lies das Fenster mit read_document und übergib die exakten Wörter aus diesem Text.'
        )
      }
      start = anchored.start
      end = anchored.end
    }
    if (end <= start || end > doc.char_len) {
      throw new ServiceError(
        'synthesis_quote_range',
        `Zitat ${index + 1} liegt außerhalb des gespeicherten Texts (${doc.char_len} Zeichen).`,
        'Nimm quote_start und quote_end aus read_document, innerhalb des Dokuments.'
      )
    }
    const sliced = doc.text.slice(start, end)
    if (sliced.trim().length < 20) {
      throw new ServiceError(
        'synthesis_quote_short',
        `Zitat ${index + 1} ist kürzer als 20 Zeichen.`,
        'Wähle einen vollständigen Satz aus dem gespeicherten Text.'
      )
    }
    const resolved = resolveCitedPage({
      quoteStart: start,
      quoteEnd: end,
      pageStarts: doc.page_starts,
      pageLabels: doc.page_labels,
      workPages: source.pages,
    })
    const locator = resolved.citedPage ? formatLocator(resolved.citedPage, 'dgps') : null
    return {
      quote: sliced.trim(),
      page: resolved.citedPage,
      page_hint: resolved.hint,
      locator,
      quote_start: start,
      quote_end: end,
    }
  })

  return repo.upsertSourceSynthesis({
    source_id: source.id,
    project_id: source.project_id,
    summary: input.summary.trim(),
    quotes,
    actor,
  })
}
