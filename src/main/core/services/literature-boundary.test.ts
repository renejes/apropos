import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type DB } from '../db'
import { Repo, type ScreeningHitInput } from '../repo'
import { ServiceError, recordExclusion } from './research'
import { excludeScreeningCandidate } from './screening'
import { assessAbstracts, researchQuestionCounterPlan } from './literature-boundary'
import { gegenperspektiveChapters, renderGegenperspektiveMarkdown, supportingQueriesStay } from '../../../shared/literature-boundary'

const ACTOR = 'test:boundary'
const NUANCE = 'Die Replikation findet keinen signifikanten Langzeiteffekt mehr.'

function hit(over: Partial<ScreeningHitInput> & Pick<ScreeningHitInput, 'title' | 'url'>): ScreeningHitInput {
  return {
    authors: ['A. Müller'],
    year: 2020,
    doi: null,
    oa_url: null,
    venue: 'Journal',
    abstract: 'A large randomized field experiment reports a null effect on observed behavior.',
    cited_by_count: 80,
    is_open_access: true,
    found_via: ['openalex'],
    ...over,
  }
}

describe('Gegenperspektive dockt an Suche, Slot und Dossier', () => {
  let db: DB
  let repo: Repo
  let projectId: string

  beforeEach(() => {
    db = openDb(':memory:')
    repo = new Repo(db)
    projectId = repo.createProject({
      title: 'Selbstwirksamkeit',
      research_question: 'Wirkt Selbstwirksamkeit auf Prüfungsangst?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    }).id
  })

  afterEach(() => {
    db?.close()
  })

  it('gibt jeder Research-Frage die drei Gegen-Queries und hält den Kapitel-Slot schlank', () => {
    const angst = repo.addSubQuestion({
      project_id: projectId,
      question: 'Wirkt Selbstwirksamkeit auf Prüfungsangst?',
      rationale: 'Prüfungsangst sinkt, wenn Selbstwirksamkeit steigt.',
      min_sources: 2,
      actor: ACTOR,
    })
    const schlaf = repo.addSubQuestion({
      project_id: projectId,
      question: 'Moderiert Schlaf den Effekt von Selbstwirksamkeit?',
      min_sources: 2,
      actor: ACTOR,
    })
    const plan = researchQuestionCounterPlan(repo, projectId)
    expect(plan.map((item) => item.sub_question_id)).toEqual([angst.id, schlaf.id])
    expect(plan[0]!.counter_queries.map((item) => item.focus)).toEqual(['review', 'null_or_replication', 'moderator'])
    expect(plan[1]!.counter_queries.map((item) => item.focus)).toEqual(['review', 'null_or_replication', 'moderator'])
    expect(plan[0]!.counter_queries[0]!.query).not.toBe(plan[1]!.counter_queries[0]!.query)
    const supporting = ['selbstwirksamkeit prüfungsangst experiment']
    expect(supportingQueriesStay(supporting, plan[0]!.counter_queries).slice(0, 1)).toEqual(supporting)

    repo.upsertScreeningHits(
      projectId,
      [
        hit({ title: 'Stützende Feldstudie', url: 'https://example.org/support', doi: '10.1/support' }),
        hit({ title: 'Replikation ohne Effekt', url: 'https://example.org/null', doi: '10.1/null' }),
        hit({ title: 'Kleine Ausreißerstudie', url: 'https://example.org/weak', doi: '10.1/weak' }),
      ],
      { query: supporting[0]!, search_log_id: null, actor: ACTOR }
    )
    const byUrl = new Map(repo.listScreeningCandidates(projectId).map((row) => [row.url, row]))
    const support = byUrl.get('https://example.org/support')!
    const counter = byUrl.get('https://example.org/null')!
    const weak = byUrl.get('https://example.org/weak')!

    const signed = repo.addSource({
      project_id: projectId,
      url: support.url,
      title: support.title,
      retrieval_method: 'test',
      accessed_at: '2026-01-01',
      reason: 'Stützt die Kapitelthese direkt.',
      extraction: 'Selbstwirksamkeit senkt Prüfungsangst.',
      contribution: 'Hauptbeleg des Kapitels.',
      verbatim_quote: 'Ein wörtliches Zitat mit ausreichender Länge.',
      sub_question_id: angst.id,
      doi: support.doi,
      actor: ACTOR,
    })
    repo.setSourceReviewStatus(signed.id, 'human_signed', ACTOR)

    const assessed = assessAbstracts(
      repo,
      {
        project_id: projectId,
        sub_question_id: angst.id,
        assessments: [
          {
            candidate_id: support.id,
            role: 'boundary_or_null',
            boundary_subtype: 'null_or_replication',
            evidence_quality_score: 10,
            nuance_summary: 'Diese übernommene Quelle darf den supporting-Slot nicht verlieren.',
          },
          {
            candidate_id: counter.id,
            role: 'boundary_or_null',
            boundary_subtype: 'null_or_replication',
            evidence_quality_score: 9,
            nuance_summary: NUANCE,
          },
          {
            candidate_id: weak.id,
            role: 'boundary_or_null',
            boundary_subtype: 'null_or_replication',
            evidence_quality_score: 3,
            nuance_summary: 'Zu klein, um die These zu tragen oder zu widerlegen.',
          },
        ],
      },
      ACTOR
    )
    expect(assessed.supporting_candidate_ids).toContain(support.id)
    expect(assessed.boundary.map((row) => row.candidate_id)).toEqual([counter.id])
    expect(repo.getSource(signed.id)?.boundary_slots).toBeUndefined()

    const added = repo.addSource({
      project_id: projectId,
      url: counter.url,
      title: counter.title,
      retrieval_method: 'test',
      accessed_at: '2026-01-01',
      reason: 'Grenzt die These ein.',
      extraction: 'Kein signifikanter Langzeiteffekt.',
      contribution: 'Gegenperspektive des Kapitels.',
      verbatim_quote: 'Ein wörtliches Zitat mit ausreichender Länge.',
      sub_question_id: angst.id,
      doi: counter.doi,
      actor: ACTOR,
    })
    expect(added.boundary_slots).toEqual([
      {
        sub_question_id: angst.id,
        boundary_subtype: 'null_or_replication',
        evidence_quality_score: 9,
        nuance_summary: NUANCE,
      },
    ])
    expect(repo.countAssignedPerSubQuestion(projectId).get(angst.id)).toBe(1)

    expect(() => recordExclusion(repo, { project_id: projectId, url: counter.url, title: counter.title, reason: 'Wirkt unpassend zur These.' }, ACTOR)).toThrow(
      ServiceError
    )
    expect(() => excludeScreeningCandidate(repo, counter.id, 'Wirkt unpassend zur These und wird verworfen.', ACTOR)).toThrow(/nicht unpassend/)
    const dropped = excludeScreeningCandidate(repo, weak.id, 'Unterpowerte Ausreißerstudie ohne belastbares Design.', ACTOR)
    expect(dropped.status).toBe('excluded')

    const stateSources = repo.listSources(projectId)
    const md = renderGegenperspektiveMarkdown(
      gegenperspektiveChapters({
        chapters: [
          { id: angst.id, title: angst.question },
          { id: schlaf.id, title: schlaf.question },
        ],
        sources: stateSources.map((source) => ({
          id: source.id,
          title: source.title,
          citekey: source.citekey,
          review_status: source.review_status,
          boundary_slots: source.boundary_slots,
          summary: 'Keine signifikanten Langzeiteffekte.',
          quoteLines: ['„no significant long-term effect“ `@mueller2020[S. 12]`'],
        })),
      })
    )
    expect(md).toContain('## Gegenperspektive')
    expect(md).toContain(angst.question)
    expect(md).not.toContain(schlaf.question)
    expect(md).toContain(NUANCE)
    expect(md).toContain('**Zusammenfassung:**')
    expect(md).toContain('**Zitat:**')
    expect(md).not.toContain('Kleine Ausreißerstudie')
    expect(md).not.toContain('Stützende Feldstudie')
  })
})
