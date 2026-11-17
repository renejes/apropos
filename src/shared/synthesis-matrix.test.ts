import { describe, expect, it } from 'vitest'
import { openDb } from '../main/core/db'
import { Repo } from '../main/core/repo'
import { adoptMinimalBrief } from '../main/core/services/brief'
import { linkClaim, planResearch } from '../main/core/services/research'
import { buildSynthesisMatrix, renderSynthesisMatrixMarkdown } from './synthesis-matrix'

const ACTOR = 'test:synthesis'

describe('Wissenschaftliche Synthese-Matrix (Audit 3.2)', () => {
  it('sortiert nach Evidenzstärke, summiert Primär-Stichproben ohne Meta-Analyse-Doppelzählung und hebt Widersprüche hervor', () => {
    const db = openDb(':memory:')
    const repo = new Repo(db)
    const project = repo.createProject({
      title: 'Synthese-Test',
      research_question: 'Wirkt Intervention X auf Prüfungsangst?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
    adoptMinimalBrief(repo, project.id, ACTOR)
    const planned = planResearch(repo, { project_id: project.id }, ACTOR)
    const sq1 = planned.sub_questions[0]!.id

    const crossSec = repo.addSource({
      project_id: project.id,
      url: 'https://doi.org/10.1000/querschnitt',
      title: 'Querschnittsstudie zur Prüfungsangst',
      retrieval_method: 'test',
      accessed_at: '2026-01-01T00:00:00Z',
      reason: 'Erste Feldstudie.',
      extraction: 'Kein signifikanter Effekt bei einmaliger Kurzübung.',
      contribution: 'Zeigt Randbedingung.',
      verbatim_quote: 'A single brief session showed no statistically significant reduction in test anxiety.',
      citekey: 'mueller2021brief',
      authors_json: JSON.stringify(['Hans Müller']),
      year: 2021,
      source_kind: 'empirical',
      study_design: 'cross_sectional',
      sample_size: 120,
      peer_reviewed: 'yes',
      sub_question_ids: [sq1],
      actor: ACTOR,
    })

    const meta = repo.addSource({
      project_id: project.id,
      url: 'https://doi.org/10.1000/meta',
      title: 'Meta-Analysis of Self-Efficacy Interventions',
      retrieval_method: 'test',
      accessed_at: '2026-01-01T00:00:00Z',
      reason: 'Aggregierte Evidenz über 40 Einzelstudien.',
      extraction: 'Mehrwöchige Trainings senken Prüfungsangst mittelstark (g = -0.48).',
      contribution: 'Hauptbeleg.',
      verbatim_quote: 'Multi-week mastery interventions significantly reduced test anxiety across 40 trials.',
      citekey: 'smith2023meta',
      authors_json: JSON.stringify(['Jane Smith', 'Paul Jones']),
      year: 2023,
      source_kind: 'review',
      study_design: 'meta_analysis',
      sample_size: 4800,
      peer_reviewed: 'yes',
      sub_question_ids: [sq1],
      actor: ACTOR,
    })

    const rct = repo.addSource({
      project_id: project.id,
      url: 'https://doi.org/10.1000/rct',
      title: 'Randomized Trial of Mastery Training',
      retrieval_method: 'test',
      accessed_at: '2026-01-01T00:00:00Z',
      reason: 'Kausaler Nachweis im RCT.',
      extraction: 'Signifikante Angstreduktion in der Interventionsgruppe nach 4 Wochen.',
      contribution: 'Kausalbeleg.',
      verbatim_quote: 'Participants randomized to mastery training reported lower anxiety after four weeks.',
      citekey: 'chen2024rct',
      authors_json: JSON.stringify(['Wei Chen']),
      year: 2024,
      source_kind: 'empirical',
      study_design: 'rct',
      sample_size: 200,
      peer_reviewed: 'yes',
      sub_question_ids: [sq1],
      actor: ACTOR,
    })

    repo.signSourceHuman(crossSec.id, 'human_signed', 'ok', ACTOR)
    repo.signSourceHuman(meta.id, 'human_signed', 'ok', ACTOR)
    repo.signSourceHuman(rct.id, 'human_signed', 'ok', ACTOR)

    const c1 = linkClaim(
      repo,
      {
        project_id: project.id,
        claim_text: 'Selbstwirksamkeits-Interventionen reduzieren Prüfungsangst.',
        source_id: meta.id,
        quote_span: 'Multi-week mastery interventions significantly reduced test anxiety across 40 trials.',
        support_type: 'supports',
      },
      ACTOR
    )
    linkClaim(
      repo,
      {
        project_id: project.id,
        claim_id: c1.claim_id,
        source_id: crossSec.id,
        quote_span: 'A single brief session showed no statistically significant reduction in test anxiety.',
        support_type: 'contrasts',
      },
      ACTOR
    )

    const state = repo.getProjectState(project.id)
    const matrix = buildSynthesisMatrix(state, { onlySigned: true })
    const b1 = matrix.blocks[0]!

    // Evidenzhierarchie: Meta-Analyse (1) -> RCT (2) -> Querschnitt (3)
    expect(b1.cells.map((c) => c.citekey)).toEqual(['smith2023meta', 'chen2024rct', 'mueller2021brief'])
    // Primär-N zählt RCT (200) + Querschnitt (120) = 320, ohne die Meta-Analyse (4800) doppelt draufzuschlagen!
    expect(b1.primarySampleSum).toBe(320)
    // Kontroverse erkannt:
    expect(b1.controversies).toHaveLength(1)
    expect(b1.controversies[0]!.supporting).toEqual(['@smith2023meta'])
    expect(b1.controversies[0]!.contrasting).toEqual(['@mueller2021brief'])

    const md = renderSynthesisMatrixMarkdown(state)
    expect(md).toContain('## Synthese-Matrix nach Teilfragen')
    expect(md).toContain('Meta-Analyse · N = 4.800 · Peer-Reviewed')
    expect(md).toContain('Forschungskontroverse / Widerspruch')
    expect(md).toContain('Widerspricht: @mueller2021brief')
  })
})
