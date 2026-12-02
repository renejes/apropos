import { z } from 'zod'
import type { Repo } from '../repo'
import type { Source } from '../../../shared/types'
import {
  BOUNDARY_QUALITY_FLOOR,
  abstractAssessmentSchema,
  allocateChapterSlots,
  counterQueriesForResearchQuestion,
  counterQueryRan,
  isBoundarySubtype,
  thematicRelevanceScore,
  type CounterQuery,
  type ScreeningAssessmentRecord,
  type SlotCandidate,
} from '../../../shared/literature-boundary'
import { ServiceError } from './research'

const assessInputSchema = z.object({
  project_id: z.string().min(1),
  sub_question_id: z.string().min(1),
  chapter_thesis: z.string().min(10).optional(),
  assessments: z.array(abstractAssessmentSchema).min(1).max(40),
})

export interface ResearchQuestionCounterPlan {
  sub_question_id: string
  question: string
  counter_queries: CounterQuery[]
}

/** Eine Query-Gruppe je offener Research-Frage. Keine zusätzliche Query-Runde pro Kapitel. */
export function researchQuestionCounterPlan(repo: Repo, projectId: string): ResearchQuestionCounterPlan[] {
  return repo
    .listSubQuestions(projectId)
    .filter((sq) => sq.status !== 'dropped')
    .map((sq) => ({
      sub_question_id: sq.id,
      question: sq.question,
      counter_queries: counterQueriesForResearchQuestion(sq.question),
    }))
}

export function counterQueriesForLoggedQuestion(
  question: string,
  loggedQueries: string[]
): Array<CounterQuery & { already_run: boolean }> {
  return counterQueriesForResearchQuestion(question).map((item) => ({
    ...item,
    already_run: counterQueryRan(loggedQueries, item.query),
  }))
}

function sourceMatchesCandidate(
  source: Source,
  candidate: { url: string; oa_url: string | null; doi: string | null }
): boolean {
  if (source.url === candidate.url) return true
  if (candidate.oa_url && source.url === candidate.oa_url) return true
  if (candidate.doi && source.doi && source.doi.toLowerCase() === candidate.doi.toLowerCase()) return true
  return false
}

/**
 * Bewertet Abstracts zum Kapitel und setzt den schlanken Boundary-Slot.
 * Übernommene stützende Quellen bleiben stützend. Irrelevant und schwache
 * Gegenstudien bleiben draußen.
 */
export function assessAbstracts(repo: Repo, rawInput: unknown, actor: string): {
  sub_question_id: string
  question: string
  supporting_candidate_ids: string[]
  boundary: Array<{
    candidate_id: string
    title: string
    boundary_subtype: ScreeningAssessmentRecord['boundary_subtype']
    evidence_quality_score: number
    nuance_summary: string | null
    thematic_relevance: number
  }>
  rejected: Array<{ candidate_id: string; issues: string[] }>
  next_action: string
} {
  const parsed = assessInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
    throw new ServiceError(
      'assessment_invalid',
      `Eingabe ungültig — ${detail}`,
      'Korrigiere die genannten Felder. role ist supporting, boundary_or_null oder irrelevant. nuance_summary nur bei boundary_or_null.'
    )
  }
  const input = parsed.data
  if (!repo.getProject(input.project_id)) {
    throw new ServiceError(
      'project_not_found',
      `Projekt ${input.project_id} existiert nicht.`,
      'Rufe list_projects auf und nimm eine project_id von dort.'
    )
  }
  const sq = repo.getSubQuestion(input.sub_question_id)
  if (!sq || sq.project_id !== input.project_id) {
    throw new ServiceError(
      'sub_question_not_found',
      `Teilfrage ${input.sub_question_id} liegt nicht in diesem Projekt.`,
      'Nimm die sub_question_id aus plan_research. Das ist das Kapitel für den Slot.'
    )
  }
  const thesis =
    input.chapter_thesis?.trim() ||
    (sq.rationale && !sq.rationale.startsWith('Aus dem adoptierten') ? sq.rationale : sq.question)

  const rejected: Array<{ candidate_id: string; issues: string[] }> = []
  let storedAny = false
  for (const item of input.assessments) {
    const candidate = repo.getScreeningCandidate(item.candidate_id)
    if (!candidate || candidate.project_id !== input.project_id) {
      rejected.push({ candidate_id: item.candidate_id, issues: ['Dieser Treffer liegt nicht im Projekt.'] })
      continue
    }
    if (candidate.is_retracted) {
      rejected.push({ candidate_id: item.candidate_id, issues: ['Zurückgezogene Arbeit kommt nicht in den Slot.'] })
      continue
    }
    const relevance = thematicRelevanceScore(`${candidate.title}\n${candidate.abstract ?? ''}`, sq.question, thesis)
    repo.upsertScreeningAssessment({
      project_id: input.project_id,
      candidate_id: item.candidate_id,
      sub_question_id: sq.id,
      role: item.role,
      boundary_subtype: item.role === 'boundary_or_null' ? item.boundary_subtype : null,
      evidence_quality_score: item.evidence_quality_score,
      nuance_summary: item.role === 'boundary_or_null' ? item.nuance_summary?.trim() || null : null,
      thematic_relevance: relevance,
      slot: null,
    })
    storedAny = true
  }
  if (!storedAny) {
    throw new ServiceError(
      'assessment_invalid',
      rejected.map((row) => `${row.candidate_id}: ${row.issues.join(' ')}`).join('; '),
      'Nimm candidate_id aus list_screening oder search_literature. Zurückgezogenes bleibt draußen.'
    )
  }

  const stored = repo.listScreeningAssessments(input.project_id, sq.id)
  const candidates = repo.listScreeningCandidates(input.project_id)
  const candidateById = new Map(candidates.map((candidate) => [candidate.id, candidate]))
  const chapterSources = repo
    .listSources(input.project_id)
    .filter((source) => source.review_status !== 'rejected' && (source.sub_question_ids ?? []).includes(sq.id))

  const items: SlotCandidate[] = []
  for (const row of stored) {
    const candidate = candidateById.get(row.candidate_id)
    if (!candidate || candidate.is_retracted) continue
    const source = chapterSources.find((item) => sourceMatchesCandidate(item, candidate))
    const alreadyBoundary = Boolean(source?.boundary_slots?.some((slot) => slot.sub_question_id === sq.id))
    items.push({
      id: row.candidate_id,
      role: row.role,
      boundary_subtype: row.boundary_subtype,
      evidence_quality_score: row.evidence_quality_score,
      thematic_relevance: row.thematic_relevance,
      protectedSupporting: Boolean(source && source.review_status === 'human_signed' && !alreadyBoundary),
    })
  }

  const slots = allocateChapterSlots(items, sq.min_sources)
  const supportingSet = new Set(slots.supporting)
  const boundarySet = new Set(slots.boundary)

  for (const row of stored) {
    const slot = boundarySet.has(row.candidate_id) ? 'boundary' : supportingSet.has(row.candidate_id) ? 'supporting' : null
    repo.setAssessmentSlot(row.candidate_id, sq.id, slot)
    const candidate = candidateById.get(row.candidate_id)
    if (!candidate) continue
    const source = chapterSources.find((item) => sourceMatchesCandidate(item, candidate))
    if (!source) continue
    if (slot === 'boundary' && isBoundarySubtype(row.boundary_subtype) && row.nuance_summary) {
      repo.setSourceBoundarySlot(source.id, sq.id, {
        boundary_subtype: row.boundary_subtype,
        evidence_quality_score: row.evidence_quality_score,
        nuance_summary: row.nuance_summary,
      })
    } else if (source.boundary_slots?.some((item) => item.sub_question_id === sq.id)) {
      repo.setSourceBoundarySlot(source.id, sq.id, null)
    }
  }

  const fresh = repo.listScreeningAssessments(input.project_id, sq.id).filter((row) => row.slot === 'boundary')
  const boundary = fresh.map((row) => ({
    candidate_id: row.candidate_id,
    title: candidateById.get(row.candidate_id)?.title ?? row.candidate_id,
    boundary_subtype: row.boundary_subtype,
    evidence_quality_score: row.evidence_quality_score,
    nuance_summary: row.nuance_summary,
    thematic_relevance: row.thematic_relevance,
  }))
  const names = boundary.map((row) => row.title)
  const next_action =
    names.length > 0
      ? `Stützende Quellen dieses Kapitels bleiben. Zusätzlich auf den Human Desk, nicht als unpassend verwerfen: ${names.join('; ')}. ` +
        `Jede mit fetch_source lesen, add_source mit sub_question_id="${sq.id}", und set_source_synthesis sobald Volltext da ist. ` +
        `Irrelevant und Gegenstudien unter ${BOUNDARY_QUALITY_FLOOR} bleiben draußen. Vermutlich sinnvoll und Übernehmen bleiben.`
      : `Keine belastbare Gegenquelle für „${sq.question}“. Die stützenden Quellen bleiben. Irrelevant nicht aufnehmen.`

  repo.logEvent(input.project_id, actor, 'screening.assessed', {
    sub_question_id: sq.id,
    supporting: slots.supporting,
    boundary: boundary.map((row) => row.candidate_id),
    rejected: rejected.length,
  })
  return {
    sub_question_id: sq.id,
    question: sq.question,
    supporting_candidate_ids: slots.supporting,
    boundary,
    rejected,
    next_action,
  }
}
