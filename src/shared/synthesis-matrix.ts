import { formatCreatorDisplay } from './authors'
import { resolveCitedPage } from './page-offset'
import {
  PEER_REVIEW_LABELS,
  STUDY_DESIGN_LABELS,
  sourceSubQuestionIds,
  type FetchedDocument,
  type ProjectState,
  type ReviewStatus,
  type Source,
  type StudyDesign,
  type SupportType,
} from './types'

const DESIGN_RANK: Record<StudyDesign, number> = {
  meta_analysis: 1,
  systematic_review: 2,
  rct: 3,
  experimental: 4,
  longitudinal: 5,
  cross_sectional: 6,
  qualitative: 7,
  case_study: 8,
  theoretical: 9,
  other: 10,
}

export interface SynthesisSourceCell {
  sourceId: string
  citekey: string | null
  typstCite: string
  authorsShort: string
  year: number | null
  title: string
  reviewStatus: ReviewStatus
  isRetracted: boolean
  studyDesign: StudyDesign | null
  methodologyLabel: string
  sampleSize: number | null
  extraction: string
  contribution: string
  stances: SupportType[]
}

export interface SynthesisControversy {
  claimId: string
  claimText: string
  supporting: string[]
  contrasting: string[]
}

export interface SynthesisSubQuestionBlock {
  subQuestionId: string
  question: string
  minSources: number
  signedCount: number
  openCount: number
  empiricalSignedCount: number
  primarySampleSum: number
  cells: SynthesisSourceCell[]
  controversies: SynthesisControversy[]
}

export interface SynthesisMatrix {
  blocks: SynthesisSubQuestionBlock[]
  unassignedCells: SynthesisSourceCell[]
  globalControversies: SynthesisControversy[]
}

function shortAuthors(authorsJson: string | null): string {
  if (!authorsJson) return 'o. A.'
  try {
    const parsed = JSON.parse(authorsJson) as unknown
    if (!Array.isArray(parsed)) return 'o. A.'
    const list = parsed
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .map((x) => formatCreatorDisplay(x))
    if (list.length === 0) return 'o. A.'
    if (list.length === 1) return list[0]!
    if (list.length === 2) return `${list[0]} & ${list[1]}`
    return `${list[0]} u. a.`
  } catch {
    return 'o. A.'
  }
}

export function formatStudyMethodology(source: Pick<Source, 'study_design' | 'sample_size' | 'sample_description' | 'peer_reviewed' | 'source_kind'>): string {
  const parts: string[] = []
  if (source.study_design) {
    parts.push(STUDY_DESIGN_LABELS[source.study_design])
  } else if (source.source_kind) {
    const kindMap: Record<NonNullable<Source['source_kind']>, string> = {
      empirical: 'Empirisch',
      review: 'Review',
      textbook: 'Lehrbuch',
      grey: 'Graue Lit.',
      web: 'Webquelle',
    }
    parts.push(kindMap[source.source_kind])
  }
  if (source.sample_description?.trim()) {
    parts.push(source.sample_description.trim())
  } else if (source.sample_size != null) {
    parts.push(`N = ${source.sample_size.toLocaleString('de-DE')}`)
  }
  if (source.peer_reviewed && source.peer_reviewed !== 'unknown') {
    parts.push(PEER_REVIEW_LABELS[source.peer_reviewed])
  }
  return parts.length > 0 ? parts.join(' · ') : 'keine Methodik-Angabe'
}

function formatTypstCite(source: Source, docMeta: Omit<FetchedDocument, 'text'> | undefined): string {
  const key = source.citekey || `S-${source.id.slice(0, 6)}`
  const resolved = resolveCitedPage({
    quoteLocator: source.quote_locator,
    quoteStart: source.quote_start,
    quoteEnd: source.quote_end,
    pageStarts: docMeta?.page_starts ?? null,
    pageLabels: docMeta?.page_labels ?? null,
    workPages: source.pages,
  })
  if (resolved.citedPage) {
    const numRange = resolved.citedPage.match(/^(?:(?:pp?|ss?|seiten?)\.?\s*)?(\d+(?:\s*[–-]\s*\d+)?)$/i)
    const loc = numRange ? `S. ${numRange[1]!.replace(/\s+/g, '').replace('-', '–')}` : resolved.citedPage
    return `@${key}[${loc}]`
  }
  return `@${key}`
}

function toCell(state: ProjectState, source: Source): SynthesisSourceCell {
  const docMeta = source.document_id ? state.documents.find((d) => d.id === source.document_id) : undefined
  const links = state.links.filter((l) => l.source_id === source.id)
  const stances = [...new Set(links.map((l) => l.support_type))]
  return {
    sourceId: source.id,
    citekey: source.citekey,
    typstCite: formatTypstCite(source, docMeta),
    authorsShort: shortAuthors(source.authors_json),
    year: source.year,
    title: source.title,
    reviewStatus: source.review_status,
    isRetracted: source.is_retracted === 1,
    studyDesign: source.study_design ?? null,
    methodologyLabel: formatStudyMethodology(source),
    sampleSize: source.sample_size ?? null,
    extraction: source.extraction,
    contribution: source.contribution,
    stances,
  }
}

function compareSourcesForSynthesis(a: Source, b: Source): number {
  const aSigned = a.review_status === 'human_signed' && a.is_retracted !== 1 ? 0 : 1
  const bSigned = b.review_status === 'human_signed' && b.is_retracted !== 1 ? 0 : 1
  if (aSigned !== bSigned) return aSigned - bSigned
  const aRank = a.study_design ? DESIGN_RANK[a.study_design] : 99
  const bRank = b.study_design ? DESIGN_RANK[b.study_design] : 99
  if (aRank !== bRank) return aRank - bRank
  return (b.year ?? 0) - (a.year ?? 0)
}

function collectControversies(
  state: ProjectState,
  allowedSourceIds: Set<string>,
  onlySigned: boolean
): SynthesisControversy[] {
  const validSources = new Map(
    state.sources
      .filter(
        (s) =>
          s.review_status !== 'rejected' &&
          s.is_retracted !== 1 &&
          (!onlySigned || s.review_status === 'human_signed')
      )
      .map((s) => [s.id, s])
  )

  const out: SynthesisControversy[] = []
  for (const claim of state.claims) {
    const links = state.links.filter((l) => l.claim_id === claim.id && validSources.has(l.source_id))
    if (!links.some((l) => allowedSourceIds.has(l.source_id))) continue
    const contrasting = links
      .filter((l) => l.support_type === 'contrasts')
      .map((l) => {
        const s = validSources.get(l.source_id)!
        return s.citekey ? `@${s.citekey}` : s.title
      })
    if (contrasting.length === 0) continue
    const supporting = links
      .filter((l) => l.support_type === 'supports')
      .map((l) => {
        const s = validSources.get(l.source_id)!
        return s.citekey ? `@${s.citekey}` : s.title
      })
    out.push({
      claimId: claim.id,
      claimText: claim.claim_text,
      supporting: [...new Set(supporting)],
      contrasting: [...new Set(contrasting)],
    })
  }
  return out
}

export function buildSynthesisMatrix(state: ProjectState, opts?: { onlySigned?: boolean }): SynthesisMatrix {
  const onlySigned = Boolean(opts?.onlySigned)
  const candidates = state.sources.filter((s) => {
    if (s.review_status === 'rejected') return false
    if (onlySigned) return s.review_status === 'human_signed' && s.is_retracted !== 1
    return true
  })

  const activeSqs = state.subQuestions.filter((sq) => sq.status !== 'dropped')
  const blocks: SynthesisSubQuestionBlock[] = activeSqs.map((sq) => {
    const matching = candidates
      .filter((s) => sourceSubQuestionIds(s).includes(sq.id))
      .sort(compareSourcesForSynthesis)
    const cells = matching.map((s) => toCell(state, s))
    const validSigned = matching.filter((s) => s.review_status === 'human_signed' && s.is_retracted !== 1)
    const signedUrls = new Set(validSigned.map((s) => s.url))
    const openCount = matching.filter((s) => s.review_status !== 'human_signed' && s.is_retracted !== 1).length
    const empiricalSignedCount = validSigned.filter((s) => s.source_kind === 'empirical' || (s.study_design && s.study_design !== 'theoretical')).length
    // Primärstudien-N addieren (ohne Meta-Analysen/Reviews, um Doppelzählungen zu vermeiden)
    const primarySampleSum = validSigned
      .filter((s) => s.study_design !== 'meta_analysis' && s.study_design !== 'systematic_review')
      .reduce((acc, s) => acc + (s.sample_size ?? 0), 0)

    const sourceIdSet = new Set(matching.map((s) => s.id))
    const controversies = collectControversies(state, sourceIdSet, onlySigned)

    return {
      subQuestionId: sq.id,
      question: sq.question,
      minSources: sq.min_sources,
      signedCount: signedUrls.size,
      openCount,
      empiricalSignedCount,
      primarySampleSum,
      cells,
      controversies,
    }
  })

  const unassigned = candidates
    .filter((s) => sourceSubQuestionIds(s).length === 0)
    .sort(compareSourcesForSynthesis)
    .map((s) => toCell(state, s))

  const allSourceIds = new Set(candidates.map((s) => s.id))
  const globalControversies = collectControversies(state, allSourceIds, onlySigned)

  return {
    blocks,
    unassignedCells: unassigned,
    globalControversies,
  }
}

function escapeMdCell(text: string, maxLen = 180): string {
  const clean = text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`
}

function stanceLabelDe(stances: SupportType[]): string {
  if (stances.includes('contrasts') && stances.includes('supports')) return 'differenziert (stützt & widerspricht)'
  if (stances.includes('contrasts')) return 'widerspricht'
  if (stances.includes('supports')) return 'stützt'
  if (stances.includes('mentions')) return 'erwähnt'
  return 'Beleg'
}

/**
 * Rendert die Synthese-Matrix als strukturiertes Markdown für `apropos-dossier.md` in Penwright.
 */
export function renderSynthesisMatrixMarkdown(state: ProjectState): string {
  const matrix = buildSynthesisMatrix(state, { onlySigned: true })
  if (matrix.blocks.length === 0 && matrix.globalControversies.length === 0) return ''

  const lines: string[] = ['## Synthese-Matrix nach Teilfragen', '']

  for (const block of matrix.blocks) {
    const metaParts = [`${block.signedCount}/${block.minSources} übernommen`]
    if (block.empiricalSignedCount > 0) metaParts.push(`${block.empiricalSignedCount} empirisch`)
    if (block.primarySampleSum > 0) metaParts.push(`Primär-N gesamt = ${block.primarySampleSum.toLocaleString('de-DE')}`)
    lines.push(`### ${block.question}`)
    lines.push(`_${metaParts.join(' · ')}_`, '')

    if (block.cells.length === 0) {
      lines.push('_Noch keine übernommene Quelle für diese Teilfrage._', '')
    } else {
      lines.push('| Quelle | Methodik & Stichprobe | Rolle | Kernbefund |')
      lines.push('|---|---|---|---|')
      for (const cell of block.cells) {
        lines.push(
          `| \`${cell.typstCite}\` (${escapeMdCell(cell.authorsShort, 40)}${cell.year ? `, ${cell.year}` : ''}) | ${escapeMdCell(cell.methodologyLabel, 80)} | ${stanceLabelDe(cell.stances)} | ${escapeMdCell(cell.extraction, 180)} |`
        )
      }
      lines.push('')
    }

    if (block.controversies.length > 0) {
      lines.push('**Forschungskontroverse / Widerspruch in dieser Teilfrage:**')
      for (const c of block.controversies) {
        const pro = c.supporting.length > 0 ? `Stützt: ${c.supporting.join(', ')} · ` : ''
        const contra = `Widerspricht: ${c.contrasting.join(', ')}`
        lines.push(`- *${c.claimText}* (${pro}${contra})`)
      }
      lines.push('')
    }
  }

  return lines.join('\n')
}
