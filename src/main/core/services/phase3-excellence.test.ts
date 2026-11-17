import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDb, SCHEMA_VERSION } from '../db'
import { Repo } from '../repo'
import { adoptMinimalBrief } from './brief'
import {
  computeCoverage,
  linkClaim,
  planResearch,
  recordExtraction,
  recordReportVersion,
  recordSource,
} from './research'
import { exportBibliography } from './biblio'
import { APROPOS_DOSSIER_FILE, syncToPenwright } from '../export/penwright'

const ACTOR = 'test:phase3'

describe('Phase 3 — Retraction-Guard, Studien-Methodik, Synthese-Matrix & Text-Anker', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('schneidet Zitate in add_source, log_extraction und link_claim_to_source per Text-Anker ohne Kopfrechnen aus', async () => {
    const db = openDb(':memory:')
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    const repo = new Repo(db)
    const project = repo.createProject({
      title: 'Anker-Workflow',
      research_question: 'Wirkt Selbstregulation im Studium?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
    adoptMinimalBrief(repo, project.id, ACTOR)
    const planned = planResearch(repo, { project_id: project.id }, ACTOR)
    const sq1 = planned.sub_questions[0]!.id

    const docText =
      'Abstract.\n\n' +
      'Randomized allocation of 280 undergraduate students revealed a significant reduction in test anxiety across three exams.\n\n' +
      'Limitation: Self-report measures may introduce social desirability bias in high-stakes contexts.'
    const doc = repo.addDocument({
      project_id: project.id,
      url: 'local://inbox/rct2025.pdf',
      title: 'RCT 2025',
      text: docText,
      content_hash: 'h-rct',
      actor: ACTOR,
      origin: 'upload',
      filename: 'rct2025.pdf',
      status: 'used',
    })

    // 1. add_source NUR mit quote_start_anchor + quote_end_anchor (keine numerischen Offsets nötig!)
    const added = await recordSource(
      repo,
      {
        project_id: project.id,
        url: doc.url,
        title: 'Randomized Trial of Self-Regulation',
        retrieval_method: 'upload',
        reason: 'Kontrollierte Interventionsstudie an Studierenden.',
        extraction: 'Selbstregulations-Training senkt Prüfungsangst über drei Prüfungen hinweg signifikant.',
        contribution: 'Hauptbeleg für Hypothese 1.',
        document_id: doc.id,
        quote_start_anchor: 'Randomized allocation of 280',
        quote_end_anchor: 'across three exams.',
        sub_question_id: sq1,
        source_kind: 'empirical',
        study_design: 'rct',
        sample_size: 280,
        sample_description: 'N = 280 Bachelor-Studierende, 3 Prüfungen',
        peer_reviewed: 'yes',
      },
      ACTOR
    )

    expect(added.source.verbatim_quote).toBe(
      'Randomized allocation of 280 undergraduate students revealed a significant reduction in test anxiety across three exams.'
    )
    expect(added.source.study_design).toBe('rct')
    expect(added.source.sample_size).toBe(280)
    expect(added.checks.quote_verified).toBe(true)

    // 2. log_extraction ebenfalls per Text-Anker:
    const ext = recordExtraction(
      repo,
      {
        source_id: added.source.id,
        reasoning_freetext: 'Wichtige methodische Einschränkung für den Diskussionsteil.',
        extracted_fact: 'Selbstberichte unterliegen sozialer Erwünschtheit.',
        quote_start_anchor: 'Self-report measures may',
        quote_end_anchor: 'high-stakes contexts.',
      },
      ACTOR
    )
    expect(ext.method).toBe('anchor_exact')
    expect(ext.extraction.verbatim_quote).toBe(
      'Self-report measures may introduce social desirability bias in high-stakes contexts.'
    )

    // 3. link_claim_to_source ebenfalls per Text-Anker:
    const linked = linkClaim(
      repo,
      {
        project_id: project.id,
        claim_text: 'Selbstregulations-Training senkt Prüfungsangst im RCT.',
        source_id: added.source.id,
        quote_start_anchor: 'Randomized allocation of 280',
        quote_end_anchor: 'across three exams.',
        support_type: 'supports',
      },
      ACTOR
    )
    expect(linked.link.quote_span).toContain('Randomized allocation of 280')
  })

  it('erkennt zurückgezogene Publikationen (Crossref Retraction), blockiert Coverage/Bericht/BibTeX und liefert Synthese-Matrix ins Penwright-Dossier', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'apropos-p3-pw-'))
    try {
      vi.stubGlobal('fetch', async (url: string) => {
        const u = String(url)
        if (u.includes('10.9999%2Fretracted-study') || u.includes('10.9999/retracted-study')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              message: {
                DOI: '10.9999/retracted-study',
                type: 'journal-article',
                title: ['Fabricated Miracle Effect on Exam Scores'],
                author: [{ given: 'Fraud', family: 'Author' }],
                issued: { 'date-parts': [[2020]] },
                'container-title': ['Journal of Questionable Results'],
                'update-to': [{ type: 'retraction', DOI: '10.9999/retraction-notice' }],
              },
            }),
          }
        }
        if (u.includes('10.1000%2Fsolid-rct') || u.includes('10.1000/solid-rct')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              message: {
                DOI: '10.1000/solid-rct',
                type: 'journal-article',
                title: ['Solid Randomized Study on Mastery'],
                author: [{ given: 'Clara', family: 'Weber' }],
                issued: { 'date-parts': [[2024]] },
                'container-title': ['Learning and Instruction'],
                page: '101-101',
              },
            }),
          }
        }
        throw new Error('unerwartete URL: ' + u)
      })

      const db = openDb(':memory:')
      const repo = new Repo(db)
      const project = repo.createProject({
        title: 'Retraction-Schutz',
        research_question: 'Was wirkt wirklich?',
        mode: 'academic',
        policy_preset: null,
        actor: ACTOR,
      })
      adoptMinimalBrief(repo, project.id, ACTOR)
      const planned = planResearch(repo, { project_id: project.id, sub_questions: [{ question: 'Wirkt Mastery-Training im Studium?', min_sources: 1 }] }, ACTOR)
      const sqId = planned.sub_questions[0]!.id

      const docBad = repo.addDocument({
        project_id: project.id,
        url: 'local://inbox/bad.pdf',
        title: 'Bad Paper',
        text: 'Miracle interventions triple exam scores overnight without any study effort.',
        content_hash: 'h-bad',
        actor: ACTOR,
        origin: 'upload',
        status: 'used',
      })
      const badRes = await recordSource(
        repo,
        {
          project_id: project.id,
          url: 'local://inbox/bad.pdf',
          doi: '10.9999/retracted-study',
          title: 'Fabricated Miracle Effect',
          retrieval_method: 'upload',
          reason: 'Scheinbar starker Effekt.',
          extraction: 'Verdreifachung der Noten über Nacht.',
          contribution: 'Wäre spektakulär.',
          document_id: docBad.id,
          quote_start_anchor: 'Miracle interventions triple',
          quote_end_anchor: 'without any study effort.',
          sub_question_id: sqId,
        },
        ACTOR
      )

      // 1. Crossref-Retraction wurde sofort erkannt und als Warnung + Flag gespeichert!
      expect(badRes.source.is_retracted).toBe(1)
      expect(badRes.status).toContain('ZURÜCKGEZOGENE PUBLIKATION')
      expect(repo.listUncertaintyFlags(project.id).some((f) => f.entity_id === badRes.source.id)).toBe(true)

      // Selbst wenn sie (z. B. vor einem späteren Retraction-Check) bereits human_signed wäre:
      repo.signSourceHuman(badRes.source.id, 'human_signed', 'früher übernommen', 'human:ui')

      // 2. Coverage meldet blockierende Lücke source_retracted und zählt die Quelle NICHT als gültigen Beleg:
      const covWithRetracted = computeCoverage(repo, project.id)
      expect(covWithRetracted.ready_for_report).toBe(false)
      expect(covWithRetracted.blocking_gaps.some((g) => g.kind === 'source_retracted')).toBe(true)
      expect(covWithRetracted.stats.sub_questions_covered).toBe(0)

      // 3. BibTeX-Export enthält das zurückgezogene Paper NICHT:
      expect(exportBibliography(repo, project.id)).not.toContain('author2020fabricated')

      // 4. Bericht darf die zurückgezogene Quelle NIEMALS zitieren:
      expect(() =>
        recordReportVersion(
          repo,
          {
            project_id: project.id,
            content_markdown: `## Ergebnis\n\nLaut [@${badRes.source.citekey}] verdreifachen sich die Noten über Nacht. `.padEnd(90, '.'),
            acknowledge_gaps: true,
            gap_acknowledgement: 'Trotzdem probieren',
          },
          ACTOR
        )
      ).toThrow(/ZURÜCKGEZOGENE Publikationen/)

      // 5. Fügen wir eine solide RCT-Studie hinzu und synchronisieren nach Penwright:
      const docGood = repo.addDocument({
        project_id: project.id,
        url: 'local://inbox/good.pdf',
        title: 'Solid RCT',
        text: 'Structured mastery practice improved exam performance moderately across two semesters.',
        content_hash: 'h-good',
        actor: ACTOR,
        origin: 'upload',
        page_starts: [0],
        status: 'used',
      })
      const goodRes = await recordSource(
        repo,
        {
          project_id: project.id,
          url: 'local://inbox/good.pdf',
          doi: '10.1000/solid-rct',
          title: 'Solid Randomized Study on Mastery',
          retrieval_method: 'upload',
          reason: 'Saubere randomisierte Studie.',
          extraction: 'Strukturierte Übung verbessert Prüfungsleistung moderat über zwei Semester.',
          contribution: 'Trägt die Hauptthese.',
          document_id: docGood.id,
          quote_start_anchor: 'Structured mastery practice',
          quote_end_anchor: 'across two semesters.',
          sub_question_id: sqId,
          source_kind: 'empirical',
          study_design: 'rct',
          sample_size: 310,
        },
        ACTOR
      )
      repo.signSourceHuman(goodRes.source.id, 'human_signed', 'geprüft', 'human:ui')

      const pwDir = join(tmpDir, 'hausarbeit')
      mkdirSync(pwDir, { recursive: true })
      writeFileSync(join(pwDir, 'main.typ'), '#set text(lang: "de")\n= Einleitung\n', 'utf-8')

      const synced = syncToPenwright(repo, { project_id: project.id, out_dir: pwDir }, ACTOR)
      expect(synced.signed_count).toBe(1)

      const bib = readFileSync(join(pwDir, 'references.bib'), 'utf-8')
      expect(bib).toContain('weber2024solid')
      expect(bib).not.toContain('author2020fabricated')

      const dossier = readFileSync(join(pwDir, APROPOS_DOSSIER_FILE), 'utf-8')
      // Synthese-Matrix mit RCT und N = 310 ist im Dossier:
      expect(dossier).toContain('## Synthese-Matrix nach Teilfragen')
      expect(dossier).toContain('RCT · N = 310 · Peer-Reviewed')
      expect(dossier).toContain('@weber2024solid[S. 101]')
      // Und das zurückgezogene Paper steht prominent unter "Was du nicht behaupten darfst":
      expect(dossier).toContain('Zurückgezogene Publikationen (RETRACTED — niemals zitieren!)')
      expect(dossier).toContain('10.9999/retraction-notice')
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
