import { describe, expect, it } from 'vitest'
import {
  ABSTRACT_SCORING_PROMPT,
  allocateChapterSlots,
  boundarySubtypeLabel,
  counterQueriesForResearchQuestion,
  gegenperspektiveChapters,
  parseAbstractAssessment,
  renderGegenperspektiveMarkdown,
  supportingQueriesStay,
  type SlotCandidate,
} from './literature-boundary'

const NUANCE = 'Der Effekt zeigt sich nur in der Selbstauskunft, nicht im beobachteten Verhalten.'

function slot(over: Partial<SlotCandidate> & Pick<SlotCandidate, 'id' | 'role'>): SlotCandidate {
  return {
    boundary_subtype: over.role === 'boundary_or_null' ? 'null_or_replication' : null,
    evidence_quality_score: 8,
    thematic_relevance: 5,
    ...over,
  }
}

describe('Abstract-Klassifikation', () => {
  it('nimmt boundary_or_null mit Subtyp und deutschem Satz an', () => {
    const parsed = parseAbstractAssessment({
      candidate_id: 'c1',
      role: 'boundary_or_null',
      boundary_subtype: 'measurement_mismatch',
      evidence_quality_score: 8,
      nuance_summary: NUANCE,
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.boundary_subtype).toBe('measurement_mismatch')
    expect(parsed.value.nuance_summary).toBe(NUANCE)
    expect(boundarySubtypeLabel(parsed.value.boundary_subtype!)).toBe('nur eine Messebene')
  })

  it('lehnt Subtyp und Nuance bei supporting und irrelevant ab', () => {
    for (const role of ['supporting', 'irrelevant'] as const) {
      const parsed = parseAbstractAssessment({
        candidate_id: 'c1',
        role,
        boundary_subtype: 'moderator',
        evidence_quality_score: 7,
        nuance_summary: NUANCE,
      })
      expect(parsed.ok).toBe(false)
      if (parsed.ok) return
      expect(parsed.issues.join(' ')).toMatch(/boundary_subtype/)
      expect(parsed.issues.join(' ')).toMatch(/nuance_summary/)
    }
  })

  it('setzt nuance bei supporting auf null und verlangt sie bei boundary', () => {
    const supporting = parseAbstractAssessment({
      candidate_id: 'c1',
      role: 'supporting',
      boundary_subtype: null,
      evidence_quality_score: 9,
      nuance_summary: null,
    })
    expect(supporting.ok).toBe(true)
    if (supporting.ok) expect(supporting.value.nuance_summary).toBeNull()

    const missing = parseAbstractAssessment({
      candidate_id: 'c2',
      role: 'boundary_or_null',
      boundary_subtype: 'moderator',
      evidence_quality_score: 9,
      nuance_summary: null,
    })
    expect(missing.ok).toBe(false)

    const low = parseAbstractAssessment({
      candidate_id: 'c3',
      role: 'boundary_or_null',
      boundary_subtype: 'null_or_replication',
      evidence_quality_score: 0,
      nuance_summary: NUANCE,
    })
    expect(low.ok).toBe(false)
  })

  it('nennt im Prompt die drei Rollen und den Qualitätsfilter', () => {
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/supporting/)
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/boundary_or_null/)
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/irrelevant/)
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/unterpowerte/)
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/Meta-Analysen/)
    expect(ABSTRACT_SCORING_PROMPT).toMatch(/nuance_summary/)
  })
})

describe('Gegen-Queries je Research-Frage', () => {
  it('gibt jeder Frage alle drei Fokusse und lässt stützende Queries stehen', () => {
    const questions = ['Wirkt Selbstwirksamkeit auf Prüfungsangst?', 'Moderiert Schlaf den Effekt von Selbstwirksamkeit?']
    const plans = questions.map((question) => counterQueriesForResearchQuestion(question))
    expect(plans).toHaveLength(2)
    for (const plan of plans) {
      expect(plan.map((item) => item.focus)).toEqual(['review', 'null_or_replication', 'moderator'])
      expect(plan[0]!.query).toMatch(/meta-analysis/)
      expect(plan[0]!.query).toMatch(/systematic review/)
      expect(plan[1]!.query).toMatch(/replication/)
      expect(plan[1]!.query).toMatch(/publication bias/)
      expect(plan[2]!.query).toMatch(/moderator/)
      expect(plan[2]!.query).toMatch(/boundary conditions/)
    }
    expect(plans[0]![0]!.query).not.toBe(plans[1]![0]!.query)

    const supporting = ['selbstwirksamkeit prüfungsangst experiment']
    const all = supportingQueriesStay(supporting, plans[0]!)
    expect(all.slice(0, supporting.length)).toEqual(supporting)
    expect(all).toHaveLength(supporting.length + 3)
  })
})

describe('Slot-Dedup je Kapitel', () => {
  it('hält supporting und boundary auseinander und kappt auf drei belastbare', () => {
    const slots = allocateChapterSlots(
      [
        slot({ id: 'signed', role: 'boundary_or_null', evidence_quality_score: 10, protectedSupporting: true }),
        slot({ id: 'support-a', role: 'supporting', thematic_relevance: 9, evidence_quality_score: 6 }),
        slot({ id: 'support-b', role: 'supporting', thematic_relevance: 4, evidence_quality_score: 9 }),
        slot({ id: 'weak', role: 'boundary_or_null', evidence_quality_score: 4, thematic_relevance: 10 }),
        slot({ id: 'off', role: 'irrelevant', evidence_quality_score: 10, thematic_relevance: 10 }),
        slot({ id: 'b9', role: 'boundary_or_null', evidence_quality_score: 9, thematic_relevance: 2 }),
        slot({ id: 'b8-low', role: 'boundary_or_null', evidence_quality_score: 8, thematic_relevance: 1 }),
        slot({ id: 'b8-high', role: 'boundary_or_null', evidence_quality_score: 8, thematic_relevance: 9 }),
        slot({ id: 'b7', role: 'boundary_or_null', evidence_quality_score: 7, thematic_relevance: 8 }),
      ],
      2
    )
    expect(slots.supporting).toEqual(['signed', 'support-a'])
    expect(slots.boundary).toEqual(['b9', 'b8-high', 'b8-low'])
    expect(slots.boundary).not.toContain('signed')
    expect(slots.boundary).not.toContain('weak')
    expect(slots.boundary).not.toContain('b7')
    expect(slots.boundary).not.toContain('off')
    expect(slots.supporting).not.toContain('b9')
  })

  it('behält mehr geschützte supporting-Quellen als das Limit', () => {
    const slots = allocateChapterSlots(
      [
        slot({ id: 's1', role: 'supporting', protectedSupporting: true }),
        slot({ id: 's2', role: 'supporting', protectedSupporting: true }),
        slot({ id: 's3', role: 'supporting', thematic_relevance: 10 }),
      ],
      1
    )
    expect(slots.supporting).toEqual(['s1', 's2'])
  })
})

describe('Dossier-Abschnitt Gegenperspektive', () => {
  it('zeigt nur den Slot, je Kapitel, mit Rolle, Nuance, Zusammenfassung und Zitat', () => {
    const chapters = gegenperspektiveChapters({
      chapters: [
        { id: 'k1', title: 'Wirkt X auf Y?' },
        { id: 'k2', title: 'Hält der Effekt langfristig?' },
        { id: 'dropped', title: 'Verworfen', dropped: true },
      ],
      sources: [
        {
          id: 'keep',
          title: 'Meta-Analyse zum Nullbefund',
          citekey: 'mueller2020',
          review_status: 'pending',
          boundary_slots: [
            {
              sub_question_id: 'k1',
              boundary_subtype: 'null_or_replication',
              nuance_summary: 'Die Replikation findet keinen signifikanten Effekt.',
            },
          ],
          summary: 'Keine signifikanten Langzeiteffekte über die Primärstudien.',
          quoteLines: ['„no significant effect“ `@mueller2020[S. 12]`'],
        },
        {
          id: 'other-chapter',
          title: 'Moderatorstudie',
          citekey: 'schulz2021',
          review_status: 'human_signed',
          boundary_slots: [
            {
              sub_question_id: 'k2',
              boundary_subtype: 'moderator',
              nuance_summary: 'Der Effekt kehrt sich bei hohem Schlafmangel um.',
            },
          ],
          summary: 'Schlaf moderiert den Zusammenhang.',
          quoteLines: ['„the effect reversed“ `@schulz2021[S. 4]`'],
        },
        {
          id: 'rejected',
          title: 'Schwache Ausreißerstudie',
          citekey: 'klein2019',
          review_status: 'rejected',
          boundary_slots: [
            {
              sub_question_id: 'k1',
              boundary_subtype: 'null_or_replication',
              nuance_summary: 'Diese Zeile darf nicht ins Dossier.',
            },
          ],
          summary: 'n = 18.',
          quoteLines: ['„weg“'],
        },
        {
          id: 'support-only',
          title: 'Stützende Primärstudie',
          citekey: 'bandura1977',
          review_status: 'human_signed',
          summary: 'Stützt die These.',
          quoteLines: ['„stützt“'],
        },
      ],
    })
    const md = renderGegenperspektiveMarkdown(chapters)
    expect(md).toContain('## Gegenperspektive')
    expect(md).toContain('### Wirkt X auf Y?')
    expect(md).toContain('### Hält der Effekt langfristig?')
    expect(md).toContain('**Rolle:** Gegenperspektive')
    expect(md).toContain('**Art:** Nullbefund oder Replikation')
    expect(md).toContain('Die Replikation findet keinen signifikanten Effekt.')
    expect(md).toContain('**Zusammenfassung:** Keine signifikanten Langzeiteffekte über die Primärstudien.')
    expect(md).toContain('**Zitat:** „no significant effect“ `@mueller2020[S. 12]`')
    expect(md).toContain('offen auf dem Human Desk')
    expect(md).toContain('übernommen')
    expect(md).not.toContain('klein2019')
    expect(md).not.toContain('bandura1977')
    expect(md).not.toContain('Verworfen')
    expect(chapters.find((chapter) => chapter.id === 'k1')?.entries.map((entry) => entry.sourceId)).toEqual(['keep'])
    expect(renderGegenperspektiveMarkdown([])).toBe('')
  })
})
