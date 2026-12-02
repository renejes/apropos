import { z } from 'zod'

/**
 * Gegenbefunde in der bestehenden Literatur-Pipeline.
 *
 * Gegen- und Prüf-Queries hängen an der Research-Frage (Teilfrage), zusätzlich
 * zu ihren stützenden Queries. Der Slot bleibt am Kapitel — dieselbe Teilfrage
 * ist die Gliederungseinheit — und bleibt schlank: höchstens drei belastbare
 * Gegenquellen, nie gleichzeitig im supporting-Slot desselben Kapitels.
 */

export const ABSTRACT_ROLES = ['supporting', 'boundary_or_null', 'irrelevant'] as const
export type AbstractRole = (typeof ABSTRACT_ROLES)[number]

export const BOUNDARY_SUBTYPES = ['moderator', 'null_or_replication', 'measurement_mismatch'] as const
export type BoundarySubtype = (typeof BOUNDARY_SUBTYPES)[number]

export const COUNTER_FOCI = ['review', 'null_or_replication', 'moderator'] as const
export type CounterFocus = (typeof COUNTER_FOCI)[number]

export const BOUNDARY_SLOT_MAX = 3
export const BOUNDARY_QUALITY_FLOOR = 6

export interface CounterQuery {
  focus: CounterFocus
  label: string
  query: string
}

export interface AbstractAssessment {
  candidate_id: string
  role: AbstractRole
  boundary_subtype: BoundarySubtype | null
  evidence_quality_score: number
  nuance_summary: string | null
}

export type LiteratureSlot = 'supporting' | 'boundary'

export interface ScreeningAssessmentRecord extends AbstractAssessment {
  id: string
  project_id: string
  sub_question_id: string
  thematic_relevance: number
  slot: LiteratureSlot | null
}

export interface SlotCandidate {
  id: string
  role: AbstractRole
  boundary_subtype: BoundarySubtype | null
  evidence_quality_score: number
  thematic_relevance: number
  /**
   * Schon als stützende Quelle übernommen (human_signed).
   * Bleibt im supporting-Slot, auch wenn die neue Bewertung boundary_or_null sagt.
   */
  protectedSupporting?: boolean
}

export interface ChapterSlots {
  supporting: string[]
  boundary: string[]
}

const FOCUS_TERMS: Record<CounterFocus, { label: string; terms: string }> = {
  review: {
    label: 'Meta-Analyse und systematisches Review',
    terms: 'meta-analysis systematic review',
  },
  null_or_replication: {
    label: 'Replikation, Nullbefund und Publikationsbias',
    terms: 'replication null effect publication bias limitations mixed evidence',
  },
  moderator: {
    label: 'Moderator und Kontext',
    terms: 'moderator boundary conditions context',
  },
}

const STOPWORDS = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einer', 'einem', 'einen', 'eines',
  'und', 'oder', 'aber', 'auch', 'nur', 'nicht', 'wie', 'was', 'wer', 'warum', 'welche', 'welcher',
  'welches', 'welchen', 'welchem', 'in', 'im', 'inwiefern', 'zu', 'zur', 'zum', 'von', 'für', 'auf',
  'mit', 'bei', 'beim', 'nach', 'über', 'unter', 'durch', 'ohne', 'ist', 'sind', 'hat', 'haben',
  'wird', 'werden', 'kann', 'können', 'soll', 'sollen', 'dass', 'daß', 'sich', 'aus', 'als',
  'zwischen', 'sowie', 'diese', 'dieser', 'dieses', 'diesem', 'diesen', 'wirkt', 'wirken',
  'beeinflusst', 'beeinflussen', 'zusammenhang', 'frage', 'research',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'how', 'what', 'why', 'does', 'did',
  'are', 'was', 'were', 'have', 'has', 'into', 'onto', 'about', 'between', 'among',
])

export function boundarySubtypeLabel(subtype: BoundarySubtype): string {
  switch (subtype) {
    case 'moderator':
      return 'Moderator'
    case 'null_or_replication':
      return 'Nullbefund oder Replikation'
    case 'measurement_mismatch':
      return 'nur eine Messebene'
    default: {
      const _never: never = subtype
      return _never
    }
  }
}

export function counterFocusLabel(focus: CounterFocus): string {
  switch (focus) {
    case 'review':
      return FOCUS_TERMS.review.label
    case 'null_or_replication':
      return FOCUS_TERMS.null_or_replication.label
    case 'moderator':
      return FOCUS_TERMS.moderator.label
    default: {
      const _never: never = focus
      return _never
    }
  }
}

/** Inhaltswörter der Research-Frage. Die Gegen-Query hängt sie vor die Prüfbegriffe. */
export function researchQuestionTerms(question: string): string {
  const words = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word))
  const unique: string[] = []
  for (const word of words) {
    if (unique.includes(word)) continue
    unique.push(word)
    if (unique.length === 6) break
  }
  if (unique.length === 0) return question.trim().slice(0, 120)
  return unique.join(' ')
}

/**
 * Drei Gegen- und Prüf-Queries zu EINER Research-Frage.
 * Ersetzt keine stützende Query. Jede Frage bekommt alle drei Fokusse,
 * nicht eine rotierende Auswahl pro Kapitel.
 */
export function counterQueriesForResearchQuestion(question: string): CounterQuery[] {
  const terms = researchQuestionTerms(question)
  return COUNTER_FOCI.map((focus) => ({
    focus,
    label: counterFocusLabel(focus),
    query: `${terms} ${FOCUS_TERMS[focus].terms}`.replace(/\s+/g, ' ').trim(),
  }))
}

/** Stützende Queries bleiben vorn und unverändert. Gegen-Queries werden nur angehängt. */
export function supportingQueriesStay(supporting: string[], counter: CounterQuery[]): string[] {
  const seen = new Set(supporting.map((query) => query.trim().toLowerCase()))
  const extra = counter
    .map((item) => item.query)
    .filter((query) => !seen.has(query.trim().toLowerCase()))
  return [...supporting, ...extra]
}

export function counterQueryRan(loggedQueries: string[], query: string): boolean {
  const want = query.trim().toLowerCase().replace(/\s+/g, ' ')
  return loggedQueries.some((logged) => logged.trim().toLowerCase().replace(/\s+/g, ' ') === want)
}

const ROLE_SET = new Set<string>(ABSTRACT_ROLES)
const SUBTYPE_SET = new Set<string>(BOUNDARY_SUBTYPES)

export function isBoundarySubtype(value: string | null | undefined): value is BoundarySubtype {
  return typeof value === 'string' && SUBTYPE_SET.has(value)
}

export function isAbstractRole(value: string | null | undefined): value is AbstractRole {
  return typeof value === 'string' && ROLE_SET.has(value)
}

function normalizeNullableText(value: unknown): string | null {
  if (value == null) return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const abstractAssessmentSchema = z
  .object({
    candidate_id: z.string().min(1),
    role: z.enum(ABSTRACT_ROLES),
    boundary_subtype: z.enum(BOUNDARY_SUBTYPES).nullable(),
    evidence_quality_score: z.number().int().min(1).max(10),
    nuance_summary: z.string().nullable(),
  })
  .superRefine((value, ctx) => {
    const nuance = normalizeNullableText(value.nuance_summary)
    if (value.role === 'boundary_or_null') {
      if (!value.boundary_subtype) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['boundary_subtype'],
          message: 'Bei boundary_or_null ist boundary_subtype Pflicht (moderator, null_or_replication oder measurement_mismatch).',
        })
      }
      if (!nuance || nuance.length < 20) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['nuance_summary'],
          message: 'Bei boundary_or_null einen prägnanten deutschen Satz (mindestens 20 Zeichen), wie das Paper die Kapitelthese einschränkt.',
        })
      } else if (nuance.length > 400) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['nuance_summary'],
          message: 'nuance_summary auf einen Satz kürzen (höchstens 400 Zeichen).',
        })
      }
      return
    }
    if (value.boundary_subtype) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['boundary_subtype'],
        message: 'boundary_subtype nur bei role boundary_or_null, sonst null.',
      })
    }
    if (nuance) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nuance_summary'],
        message: 'nuance_summary nur bei role boundary_or_null, sonst null.',
      })
    }
  })

export function parseAbstractAssessment(
  raw: unknown
): { ok: true; value: AbstractAssessment } | { ok: false; issues: string[] } {
  const parsed = abstractAssessmentSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    }
  }
  const nuance = normalizeNullableText(parsed.data.nuance_summary)
  return {
    ok: true,
    value: {
      candidate_id: parsed.data.candidate_id,
      role: parsed.data.role,
      boundary_subtype: parsed.data.role === 'boundary_or_null' ? parsed.data.boundary_subtype : null,
      evidence_quality_score: parsed.data.evidence_quality_score,
      nuance_summary: parsed.data.role === 'boundary_or_null' ? nuance : null,
    },
  }
}

/**
 * Prompt für das Modell, das Abstracts bewertet.
 * Nicht mehr nur passend gegen unpassend.
 */
export const ABSTRACT_SCORING_PROMPT = `Bewerte jedes Abstract anhand von Kapitelthema und Kapitelthese. Nicht mehr nur passend gegen unpassend.

role:
- "supporting": stützt die Kapitelthese oder die Argumentation direkt.
- "boundary_or_null": schränkt die These ein, moderiert sie oder relativiert sie.
- "irrelevant": anderes Konstrukt, falsche Population oder Domäne ohne Übertragbarkeit. Bleibt draußen.

boundary_subtype, nur bei role "boundary_or_null", sonst null:
- "moderator": Effekt nur unter bestimmten Bedingungen, oder Umkehr je nach Kontext.
- "null_or_replication": keine signifikanten Effekte, gescheiterte Replikation, Publikationsbias, schwache Langzeitwirkung.
- "measurement_mismatch": Effekt nur auf einer Ebene (zum Beispiel implizite Einstellung oder Selbstauskunft), nicht auf reales Verhalten.

evidence_quality_score: ganze Zahl 1–10 aus Studiendesign und Stichprobengröße im Abstract.
Bei boundary_or_null nur methodisch belastbare Arbeiten hoch bewerten: Meta-Analysen, systematische Reviews, RCTs, Feldexperimente, große Stichproben. Kleine, unterpowerte Ausreißer-Studien niedrig bewerten (1–4). Sie füllen den Slot nicht.

nuance_summary: ein prägnanter Satz auf Deutsch, wie das Paper die Kapitelthese einschränkt, moderiert oder relativiert. Nur wenn role "boundary_or_null", sonst null.

Der Server behält die bisherigen supporting-Quellen und legt zusätzlich höchstens drei belastbare boundary_or_null in den Kapitel-Slot. Dieselbe Arbeit nicht in beiden Slots desselben Kapitels. Irrelevant bleibt draußen.`

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^-+|-+$/g, ''))
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word))
}

/** 1–10 aus der Überlappung von Abstract/Titel mit Kapitelthema und Kapitelthese. */
export function thematicRelevanceScore(paperText: string, topic: string, thesis: string | null): number {
  const topicTokens = [...new Set(tokens(`${topic} ${thesis ?? ''}`))]
  if (topicTokens.length === 0) return 5
  const paper = new Set(tokens(paperText))
  if (paper.size === 0) return 1
  let hits = 0
  for (const token of topicTokens) {
    if (paper.has(token)) hits += 1
  }
  const ratio = hits / topicTokens.length
  return Math.max(1, Math.min(10, Math.round(ratio * 10)))
}

function byEvidenceThenRelevance(a: SlotCandidate, b: SlotCandidate): number {
  if (b.evidence_quality_score !== a.evidence_quality_score) return b.evidence_quality_score - a.evidence_quality_score
  if (b.thematic_relevance !== a.thematic_relevance) return b.thematic_relevance - a.thematic_relevance
  return a.id.localeCompare(b.id)
}

function byRelevanceThenEvidence(a: SlotCandidate, b: SlotCandidate): number {
  if (b.thematic_relevance !== a.thematic_relevance) return b.thematic_relevance - a.thematic_relevance
  if (b.evidence_quality_score !== a.evidence_quality_score) return b.evidence_quality_score - a.evidence_quality_score
  return a.id.localeCompare(b.id)
}

function mergeSlotCandidates(items: SlotCandidate[]): SlotCandidate[] {
  const map = new Map<string, SlotCandidate>()
  for (const item of items) {
    const prev = map.get(item.id)
    if (!prev) {
      map.set(item.id, item)
      continue
    }
    const protectedSupporting = Boolean(prev.protectedSupporting || item.protectedSupporting)
    const preferPrev = prev.role === 'supporting' && item.role !== 'supporting'
    const chosen = preferPrev ? prev : item
    map.set(item.id, { ...chosen, id: item.id, protectedSupporting })
  }
  return [...map.values()]
}

/**
 * Supporting-Slot: geschützte Top-N bleiben, neue supporting-Treffer füllen bis zum Limit.
 * Boundary-Slot: höchstens drei belastbare Gegenquellen, nie eine Id aus dem supporting-Slot.
 */
export function allocateChapterSlots(items: SlotCandidate[], supportingLimit: number): ChapterSlots {
  const limit = Math.max(0, Math.floor(supportingLimit))
  const merged = mergeSlotCandidates(items)
  const protectedIds = merged.filter((item) => item.protectedSupporting).map((item) => item.id)
  const supporting: string[] = []
  const seenSupporting = new Set<string>()
  for (const id of protectedIds) {
    if (seenSupporting.has(id)) continue
    seenSupporting.add(id)
    supporting.push(id)
  }
  if (supporting.length < limit) {
    const ranked = merged.filter((item) => item.role === 'supporting' && !seenSupporting.has(item.id)).sort(byRelevanceThenEvidence)
    for (const item of ranked) {
      seenSupporting.add(item.id)
      supporting.push(item.id)
      if (supporting.length >= limit) break
    }
  }
  const supportingSet = new Set(supporting)
  const boundary = merged
    .filter(
      (item) =>
        item.role === 'boundary_or_null' &&
        !supportingSet.has(item.id) &&
        item.evidence_quality_score >= BOUNDARY_QUALITY_FLOOR
    )
    .sort(byEvidenceThenRelevance)
    .slice(0, BOUNDARY_SLOT_MAX)
    .map((item) => item.id)
  return { supporting, boundary }
}

export interface DossierBoundarySource {
  id: string
  title: string
  citekey: string | null
  review_status: string
  retracted?: boolean
  boundary_slots?: Array<{
    sub_question_id: string
    boundary_subtype: BoundarySubtype
    nuance_summary: string
  }>
  summary?: string | null
  quoteLines?: string[]
}

export interface GegenperspektiveEntry {
  sourceId: string
  title: string
  cite: string
  subtypeLabel: string
  nuance: string
  summary: string | null
  quoteLines: string[]
  adopted: boolean
}

export interface GegenperspektiveChapter {
  id: string
  title: string
  entries: GegenperspektiveEntry[]
}

/** Nur der Slot. Abgelehnt, zurückgezogen und Quellen ohne Boundary-Slot bleiben draußen. */
export function gegenperspektiveChapters(input: {
  chapters: Array<{ id: string; title: string; dropped?: boolean }>
  sources: DossierBoundarySource[]
}): GegenperspektiveChapter[] {
  const chapters: GegenperspektiveChapter[] = []
  for (const chapter of input.chapters) {
    if (chapter.dropped) continue
    const entries: GegenperspektiveEntry[] = []
    for (const source of input.sources) {
      if (source.review_status === 'rejected' || source.retracted) continue
      const slot = source.boundary_slots?.find((item) => item.sub_question_id === chapter.id)
      if (!slot || !isBoundarySubtype(slot.boundary_subtype)) continue
      const cite = source.citekey ? `@${source.citekey}` : source.title
      entries.push({
        sourceId: source.id,
        title: source.title,
        cite,
        subtypeLabel: boundarySubtypeLabel(slot.boundary_subtype),
        nuance: slot.nuance_summary.trim(),
        summary: source.summary?.trim() || null,
        quoteLines: source.quoteLines ?? [],
        adopted: source.review_status === 'human_signed',
      })
    }
    if (entries.length > 0) chapters.push({ id: chapter.id, title: chapter.title, entries })
  }
  return chapters
}

export function renderGegenperspektiveMarkdown(chapters: GegenperspektiveChapter[]): string {
  if (chapters.length === 0) return ''
  const lines: string[] = [
    '## Gegenperspektive',
    '',
    'Belastbare Gegenquellen, Moderatoren und Nullbefunde je Kapitel. Nicht der Rest der verworfenen Treffer.',
    '',
  ]
  for (const chapter of chapters) {
    lines.push(`### ${chapter.title}`, '')
    for (const entry of chapter.entries) {
      const status = entry.adopted ? 'übernommen' : 'offen auf dem Human Desk'
      lines.push(`- **Rolle:** Gegenperspektive`)
      lines.push(`- **Art:** ${entry.subtypeLabel}`)
      lines.push(`- **Einschränkung:** ${entry.nuance}`)
      lines.push(`- **Quelle:** \`${entry.cite}\` — ${entry.title} (${status})`)
      lines.push(`- **Zusammenfassung:** ${entry.summary ?? 'folgt, sobald der Volltext gelesen ist.'}`)
      if (entry.quoteLines.length === 0) {
        lines.push('- **Zitat:** folgt mit der Synthese, sobald der Volltext gelesen ist.')
      } else {
        for (const quote of entry.quoteLines) lines.push(`- **Zitat:** ${quote}`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}

export function boundaryExclusionMessage(title: string): { message: string; hint: string } {
  return {
    message: `„${title}“ steht in der Gegenperspektive eines Kapitels und ist nicht unpassend.`,
    hint:
      'Hol den Volltext mit fetch_source, lege add_source mit der Teilfrage an und rufe set_source_synthesis auf, sobald Text da ist. ' +
      'Kleine, schwache Studien bleiben draußen — diese nicht. Vermutlich sinnvoll und Übernehmen bleiben.',
  }
}
