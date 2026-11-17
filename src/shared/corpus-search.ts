/**
 * Mehrwort-Kontextsuche für den Dokument-Korpus.
 *
 * Behebt den früheren Fehler, bei dem nur die ersten 8 Vorkommen des ERSTEN
 * Suchbegriffs zurückgegeben wurden und spätere Absätze mit ALLEN Suchbegriffen
 * unsichtbar blieben.
 *
 * Fenster werden nach der Anzahl UNTERSCHIEDLICHER getroffener Suchbegriffe
 * (Term-Abdeckung), exakter Nachbarschaft und Trefferdichte gerankt.
 */

export interface CorpusTextMatch {
  start: number
  end: number
  snippet: string
  matched_terms?: number
}

const GLUE_WORDS = new Set([
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'einer',
  'einem',
  'einen',
  'und',
  'oder',
  'aber',
  'wie',
  'was',
  'wer',
  'wo',
  'wann',
  'warum',
  'welche',
  'welcher',
  'welches',
  'ueber',
  'über',
  'fuer',
  'für',
  'mit',
  'von',
  'aus',
  'bei',
  'nach',
  'vor',
  'zum',
  'zur',
  'im',
  'in',
  'am',
  'an',
  'auf',
  'ist',
  'sind',
  'wird',
  'werden',
  'steht',
  'stehen',
  'sagt',
  'sagen',
  'quelle',
  'quellen',
  'paper',
  'papers',
  'the',
  'and',
  'or',
  'not',
  'for',
  'with',
  'from',
  'into',
  'about',
  'what',
  'how',
  'which',
  'that',
  'this',
  'are',
  'was',
  'were',
])

const BOOL_OPS = new Set(['and', 'or', 'not'])

/** Extrahiert bereinigte Suchbegriffe aus einer Nutzer- oder Agenten-Query. */
export function extractCorpusTerms(raw: string): string[] {
  const tokens = raw
    .replace(/[()[\]{}"“”„'‘’*?~^:]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.,;!+-]+|[.,;!+-]+$/g, '').trim())
    .filter((t) => t.length >= 2 && !BOOL_OPS.has(t.toLowerCase()))

  if (tokens.length === 0) return []

  const content = tokens.filter((t) => !GLUE_WORDS.has(t.toLowerCase()))
  const chosen = content.length > 0 ? content : tokens

  const seen = new Set<string>()
  const unique: string[] = []
  for (const t of chosen) {
    const low = t.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    unique.push(low)
  }
  return unique.slice(0, 12)
}

/** Sichere FTS5-Prefix-Query (AND bzw. OR für Fallback). */
export function buildFtsMatchQuery(raw: string, operator: 'AND' | 'OR' = 'AND'): string {
  const terms = extractCorpusTerms(raw)
  if (terms.length === 0) return ''
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(` ${operator} `)
}

interface TermOccurrence {
  termIndex: number
  start: number
  end: number
}

const MAX_OCCURRENCES_PER_TERM = 250
const CLUSTER_SPAN_CHARS = 320
const SNIPPET_PAD_CHARS = 90

function expandToWordEnd(text: string, from: number): number {
  let pos = from
  while (pos < text.length && pos - from < 40 && /[\p{L}\p{N}_-]/u.test(text[pos]!)) {
    pos += 1
  }
  return pos
}

/**
 * Findet und rankt die besten Textstellen in `text` für `query`.
 * Bevorzugt Abschnitte, in denen möglichst viele unterschiedliche Suchbegriffe
 * nahe beieinander auftreten.
 */
export function findTextMatches(text: string, query: string, maxHits = 8): CorpusTextMatch[] {
  if (!text || maxHits <= 0) return []
  const terms = extractCorpusTerms(query)
  if (terms.length === 0) return []

  const lower = text.toLowerCase()
  const occurrences: TermOccurrence[] = []

  for (let tIdx = 0; tIdx < terms.length; tIdx++) {
    const needle = terms[tIdx]!
    let from = 0
    let count = 0
    while (count < MAX_OCCURRENCES_PER_TERM) {
      const i = lower.indexOf(needle, from)
      if (i < 0) break
      const end = expandToWordEnd(text, i + needle.length)
      occurrences.push({ termIndex: tIdx, start: i, end })
      from = i + Math.max(1, needle.length)
      count += 1
    }
  }

  if (occurrences.length === 0) return []
  occurrences.sort((a, b) => a.start - b.start || a.end - b.end)

  // Sliding-Window-Kandidaten um jeden Vorkommens-Anker bilden
  interface CandidateWindow {
    firstStart: number
    lastEnd: number
    distinctTerms: number
    totalHits: number
    span: number
    score: number
  }

  const candidates: CandidateWindow[] = []
  for (let i = 0; i < occurrences.length; i++) {
    const anchor = occurrences[i]!
    const seenTerms = new Set<number>([anchor.termIndex])
    let lastEnd = anchor.end
    let totalHits = 1

    for (let j = i + 1; j < occurrences.length; j++) {
      const next = occurrences[j]!
      if (next.end - anchor.start > CLUSTER_SPAN_CHARS) break
      seenTerms.add(next.termIndex)
      lastEnd = Math.max(lastEnd, next.end)
      totalHits += 1
    }

    const distinct = seenTerms.size
    const span = Math.max(1, lastEnd - anchor.start)
    // Hauptgewicht: Anzahl unterschiedlicher Suchbegriffe (1000 Punkte je Term).
    // Zweitgewicht: Kompaktheit (kleinerer Abstand bei mehreren Begriffen = höherer Bonus) + gedeckelte Trefferdichte.
    const proximityBonus = distinct > 1 ? Math.max(0, CLUSTER_SPAN_CHARS - span) : 0
    const densityBonus = Math.min(totalHits, 6) * 15
    const score = distinct * 1000 + proximityBonus + densityBonus

    candidates.push({
      firstStart: anchor.start,
      lastEnd,
      distinctTerms: distinct,
      totalHits,
      span,
      score,
    })
  }

  // Beste Fenster zuerst; bei Gleichstand frühere Position im Dokument bevorzugen
  candidates.sort((a, b) => b.score - a.score || a.firstStart - b.firstStart)

  const selected: CandidateWindow[] = []
  const MIN_SEPARATION = 180
  for (const cand of candidates) {
    if (selected.length >= maxHits) break
    const overlaps = selected.some(
      (s) => cand.firstStart < s.lastEnd + MIN_SEPARATION && cand.lastEnd > s.firstStart - MIN_SEPARATION
    )
    if (overlaps) continue
    selected.push(cand)
  }

  // Für die Lesbarkeit in Dokumentreihenfolge sortieren? Nein: Beste Treffer oben zeigen,
  // damit das Modell und der Mensch sofort die dichteste Stelle ganz oben sehen!
  return selected.map((w) => {
    const snipFrom = Math.max(0, w.firstStart - SNIPPET_PAD_CHARS)
    const snipTo = Math.min(text.length, w.lastEnd + SNIPPET_PAD_CHARS)
    const rawSnippet = text.slice(snipFrom, snipTo).replace(/\s+/g, ' ').trim()
    return {
      start: w.firstStart,
      end: w.lastEnd,
      snippet: `${snipFrom > 0 ? '…' : ''}${rawSnippet}${snipTo < text.length ? '…' : ''}`,
      matched_terms: w.distinctTerms,
    }
  })
}
