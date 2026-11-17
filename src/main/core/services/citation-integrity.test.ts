import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb, SCHEMA_VERSION } from '../db'
import { Repo } from '../repo'
import { adoptMinimalBrief } from './brief'
import {
  assignSource,
  computeCoverage,
  linkClaim,
  planResearch,
  recordExtraction,
  recordSource,
} from './research'
import { citekeyBase, enrichSourceBiblio, exportBibliography, exportRis, sourceToBibtex } from './biblio'

const ACTOR = 'test:integrity'

describe('Phase 1 — Zitier- und Provenienz-Integrität (Audit 1.1–1.4)', () => {
  it('1.1 wehrt halluzinierte Zitate in log_extraction und link_claim_to_source ab und schneidet Offsets serverseitig', async () => {
    const db = openDb(':memory:')
    const repo = new Repo(db)
    const project = repo.createProject({
      title: 'Provenienz-Lückenlos',
      research_question: 'Sind Zweitzitate und Claim-Belege genauso geschützt wie add_source?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
    adoptMinimalBrief(repo, project.id, ACTOR)

    const fullText =
      'Einleitung: Kognitive Belastung reduziert die Lernleistung unter Zeitdruck erheblich. ' +
      'Diskussion: Strukturierte Vorübungen senken die intrinsische Belastung messbar um 18 Prozent.'
    const doc = repo.addDocument({
      project_id: project.id,
      url: 'local://inbox/studie.pdf',
      title: 'Studie zur kognitiven Belastung',
      text: fullText,
      content_hash: 'h-studie',
      actor: ACTOR,
      origin: 'upload',
      filename: 'studie.pdf',
      status: 'used',
    })

    const q1 = 'Kognitive Belastung reduziert die Lernleistung unter Zeitdruck erheblich.'
    const s1 = fullText.indexOf(q1)
    const recorded = await recordSource(
      repo,
      {
        project_id: project.id,
        url: doc.url,
        title: 'Studie 2024',
        retrieval_method: 'upload',
        reason: 'Primärstudie zur Fragestellung mit sauberer Messung.',
        extraction: 'Zeitdruck erhöht die kognitive Belastung und senkt die Lernleistung.',
        contribution: 'Belegt Teilfrage 1.',
        document_id: doc.id,
        quote_start: s1,
        quote_end: s1 + q1.length,
      },
      ACTOR
    )

    // 1. Halluziniertes Zweitzitat in log_extraction MUSS abgelehnt werden:
    expect(() =>
      recordExtraction(
        repo,
        {
          source_id: recorded.source.id,
          reasoning_freetext: 'Ich erinnere mich vage an einen weiteren Satz in dieser Studie.',
          extracted_fact: 'Angeblich steigert Musik die Lernleistung um 50 Prozent.',
          verbatim_quote: 'Classical music increases retention under exam pressure by fifty percent.',
        },
        ACTOR
      )
    ).toThrow(/NICHT im gespeicherten Quelltext/)

    // 2. Offset-basiertes Zweitzitat schneidet exakt aus dem Dokument:
    const q2 = 'Strukturierte Vorübungen senken die intrinsische Belastung messbar um 18 Prozent.'
    const s2 = fullText.indexOf(q2)
    const extRes = recordExtraction(
      repo,
      {
        source_id: recorded.source.id,
        reasoning_freetext: 'Zweiter zentraler Befund in der Diskussion derselben Studie.',
        extracted_fact: 'Vorübungen senken die Belastung um 18 Prozent.',
        quote_start: s2,
        quote_end: s2 + q2.length,
      },
      ACTOR
    )
    expect(extRes.extraction.verbatim_quote).toBe(q2)
    expect(extRes.extraction.document_id).toBe(doc.id)
    expect(extRes.extraction.quote_start).toBe(s2)

    // 3. Halluziniertes quote_span in link_claim_to_source MUSS abgelehnt werden (und hinterlässt keinen Waisen-Claim):
    expect(() =>
      linkClaim(
        repo,
        {
          project_id: project.id,
          claim_text: 'Musik steigert die Leistung um 50 Prozent.',
          source_id: recorded.source.id,
          quote_span: 'Ein frei erfundener Satz, der nirgends in der Studie steht.',
          support_type: 'supports',
        },
        ACTOR
      )
    ).toThrow(/NICHT im gespeicherten Quelltext/)
    expect(repo.listClaims(project.id)).toHaveLength(0)

    // 4. Offset-basiertes link_claim_to_source schneidet exakt und speichert die Kante:
    const claimLinked = linkClaim(
      repo,
      {
        project_id: project.id,
        claim_text: 'Vorübungen reduzieren die Belastung um 18 Prozent.',
        source_id: recorded.source.id,
        quote_start: s2,
        quote_end: s2 + q2.length,
        support_type: 'supports',
      },
      ACTOR
    )
    expect(claimLinked.link.quote_span).toBe(q2)
    expect(claimLinked.link.quote_start).toBe(s2)
  })

  it('1.2 erlaubt einer einzelnen Quelle mehrere Teilfragen (n:m) inkl. Abdeckungsrechnung & DB-Migration', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'apropos-v22-mig-'))
    const dbFile = join(tmpDir, 'legacy.db')
    try {
      // Simuliere bestehende v21-Datenbank mit sources.sub_question_id ohne source_sub_questions-Tabelle
      const raw = new Database(dbFile)
      raw.exec(`
        CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, research_question TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT 'academic', policy_preset TEXT, easy_writing_dir TEXT, kind TEXT NOT NULL DEFAULT 'research',
          linked_research_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sub_questions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, question TEXT NOT NULL,
          rationale TEXT, status TEXT NOT NULL DEFAULT 'open', min_sources INTEGER NOT NULL DEFAULT 1,
          closed_reason TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT 'test');
        CREATE TABLE sources (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
          retrieval_method TEXT NOT NULL DEFAULT 'test', accessed_at TEXT NOT NULL, reason TEXT NOT NULL,
          extraction TEXT NOT NULL, contribution TEXT NOT NULL, verbatim_quote TEXT NOT NULL, quote_locator TEXT,
          quote_verified INTEGER, quote_match_score REAL, url_resolved INTEGER, review_status TEXT NOT NULL DEFAULT 'human_signed',
          confidence TEXT, sub_question_id TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT 'test');
      `)
      raw.prepare(`INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'Hausarbeit', '2026-01-01', '2026-01-01')`).run()
      raw.prepare(`INSERT INTO sub_questions (id, project_id, question, min_sources, created_at) VALUES ('sq1', 'p1', 'Teilfrage Eins zum Thema?', 1, '2026-01-01')`).run()
      raw.prepare(`INSERT INTO sub_questions (id, project_id, question, min_sources, created_at) VALUES ('sq2', 'p1', 'Teilfrage Zwei zum Thema?', 1, '2026-01-01')`).run()
      raw
        .prepare(
          `INSERT INTO sources (id, project_id, url, title, accessed_at, reason, extraction, contribution, verbatim_quote, review_status, sub_question_id, created_at)
           VALUES ('s1', 'p1', 'https://doi.org/10.1000/keypaper', 'Schlüsselpaper', '2026-01-01', 'Grundlagenstudie zum Thema.', 'Deckt Theorie und Methode ab.', 'Zentral.', 'Ein langes wörtliches Zitat aus dem Schlüsselpaper.', 'human_signed', 'sq1', '2026-01-01')`
        )
        .run()
      raw.pragma('user_version = 21')
      raw.close()

      const migrated = openDb(dbFile)
      expect(migrated.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
      const repo = new Repo(migrated)

      // Bestehende Zuordnung sq1 wurde in source_sub_questions übernommen:
      expect(repo.getSource('s1')?.sub_question_ids).toEqual(['sq1'])

      // Jetzt wird dasselbe Schlüsselpaper per mode="add" auch für sq2 zugeordnet (kein Duplikat nötig!):
      const updated = assignSource(repo, { source_id: 's1', sub_question_id: 'sq2', mode: 'add' }, ACTOR)
      expect(updated.sub_question_ids).toEqual(['sq1', 'sq2'])
      expect(updated.sub_question_id).toBe('sq1')

      linkClaim(
        repo,
        {
          project_id: 'p1',
          claim_text: 'Kernaussage des Schlüsselpapers trägt beide Teilfragen.',
          source_id: 's1',
          quote_span: 'Ein langes wörtliches Zitat aus dem Schlüsselpaper.',
          support_type: 'supports',
        },
        ACTOR
      )

      const cov = computeCoverage(repo, 'p1')
      expect(cov.stats.sub_questions_covered).toBe(2)
      expect(cov.stats.sources_unassigned).toBe(0)
      expect(cov.ready_for_report).toBe(true)

      // Auch bei Neuanlage mit sub_question_ids werden mehrere Teilfragen direkt verknüpft:
      const p2 = repo.createProject({
        title: 'Neu',
        research_question: 'Frage?',
        mode: 'academic',
        policy_preset: null,
        actor: ACTOR,
      })
      adoptMinimalBrief(repo, p2.id, ACTOR)
      const planned = planResearch(repo, { project_id: p2.id }, ACTOR)
      const ids = planned.sub_questions.slice(0, 2).map((q) => q.id)
      const sNew = repo.addSource({
        project_id: p2.id,
        url: 'https://doi.org/10.1000/multi',
        title: 'Multi-Paper',
        retrieval_method: 'test',
        accessed_at: '2026-01-01T00:00:00Z',
        reason: 'Deckt zwei Teilfragen gleichzeitig ab.',
        extraction: 'Befund für Teilfrage 1 und 2.',
        contribution: 'Doppelbeitrag.',
        verbatim_quote: 'Ein ausreichend langes wörtliches Zitat für den Test.',
        sub_question_ids: ids,
        actor: ACTOR,
      })
      expect(sNew.sub_question_ids).toEqual(ids)
      migrated.close()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('1.4 exportiert komplexe Autorennamen, Präfixe, Suffixe und Körperschaften fehlerfrei in BibTeX und RIS', async () => {
    const db = openDb(':memory:')
    const repo = new Repo(db)
    const project = repo.createProject({
      title: 'Autoren-Präzision',
      research_question: 'Stimmen BibTeX und RIS?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })

    const src = repo.addSource({
      project_id: project.id,
      url: 'https://doi.org/10.1000/discourse',
      title: 'Discourse and Context',
      retrieval_method: 'test',
      accessed_at: '2026-08-20T12:00:00.000Z',
      reason: 'Standardwerk der Diskursanalyse.',
      extraction: 'Kontextmodelle steuern die Sprachproduktion.',
      contribution: 'Theorierahmen.',
      verbatim_quote: 'Context models control how discourse is adapted to the communicative situation.',
      entry_type: 'book',
      year: 2008,
      publisher: 'Cambridge University Press',
      authors_json: JSON.stringify([
        'Teun A. van Dijk',
        'García Márquez, Gabriel',
        'John Smith Jr.',
        'World Health Organization',
      ]),
      editors_json: JSON.stringify(['Statistisches Bundesamt']),
      citekey: citekeyBase(['Teun A. van Dijk'], 2008, 'Discourse and Context'),
      actor: ACTOR,
    })
    repo.signSourceHuman(src.id, 'human_signed', 'ok', ACTOR)

    expect(src.citekey).toBe('vandijk2008discourse')
    const bib = exportBibliography(repo, project.id)
    expect(bib).toContain(
      'author = {van Dijk, Teun A. and García Márquez, Gabriel and Smith, Jr., John and {World Health Organization}}'
    )
    expect(bib).toContain('editor = {{Statistisches Bundesamt}}')

    const ris = exportRis(repo, project.id)
    expect(ris).toContain('AU  - van Dijk, Teun A.')
    expect(ris).toContain('AU  - García Márquez, Gabriel')
    expect(ris).toContain('AU  - Smith, John, Jr.')
    expect(ris).toContain('AU  - World Health Organization')
    expect(ris).toContain('ED  - Statistisches Bundesamt')

    // Und direkter Check mit Crossref-Körperschafts-JSON ({ name: "..." } ohne family):
    const whoSrc = { ...src, authors_json: JSON.stringify(['{World Health Organization}']) }
    expect(sourceToBibtex(whoSrc)).toContain('author = {{World Health Organization}}')
    void enrichSourceBiblio
  })
})
