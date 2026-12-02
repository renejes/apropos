import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type DB } from '../db'
import { Repo } from '../repo'
import { APROPOS_DOSSIER_FILE, APROPOS_REPORT_FILE, syncToPenwright } from '../export/penwright'
import { ServiceError } from './research'
import { setSourceSynthesis } from './source-synthesis'

const ACTOR = 'test:synthesis'
const SENTENCE = 'Die Selbstwirksamkeit steigt, wenn Menschen eigene Bewältigungserfahrungen machen und diese bewusst auswerten.'

describe('Synthese je Quelle', () => {
  let db: DB
  let repo: Repo
  let projectId: string
  let tmp: string

  beforeEach(() => {
    db = openDb(':memory:')
    repo = new Repo(db)
    tmp = mkdtempSync(join(tmpdir(), 'apropos-synth-'))
    projectId = repo.createProject({
      title: 'Synthese',
      research_question: 'Wie wirkt eigene Bewältigung?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    }).id
  })

  afterEach(() => {
    db?.close()
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })

  function addSource(documentId: string | null) {
    return repo.addSource({
      project_id: projectId,
      url: 'https://example.edu/paper',
      title: 'Selbstwirksamkeit im Studium',
      retrieval_method: 'upload',
      accessed_at: '2026-01-01T00:00:00.000Z',
      reason: 'Trägt die Forschungsfrage, weil eigene Erfahrung der stärkste Weg ist.',
      extraction: 'Eigene Bewältigung stärkt die Selbstwirksamkeit.',
      contribution: 'Belegt den Kern der Frage.',
      verbatim_quote: SENTENCE,
      document_id: documentId,
      quote_start: documentId ? 0 : null,
      quote_end: documentId ? SENTENCE.length : null,
      citekey: 'bandura1977self',
      pages: '191',
      actor: ACTOR,
    })
  }

  it('lehnt die Synthese ab, solange kein Volltext vorliegt', () => {
    const source = addSource(null)
    expect(() =>
      setSourceSynthesis(
        repo,
        {
          project_id: projectId,
          source_id: source.id,
          summary: 'Eine Zusammenfassung, die lang genug ist, um als Synthese zu gelten und nicht nur ein Titel.',
          quotes: [{ quote_start: 0, quote_end: SENTENCE.length }],
        },
        ACTOR
      )
    ).toThrow(ServiceError)
  })

  it('schneidet Zitate aus dem Volltext, setzt die Seite und schreibt Bericht plus Dossier', () => {
    const doc = repo.addDocument({
      project_id: projectId,
      url: 'https://example.edu/paper.pdf',
      title: 'PDF',
      text: SENTENCE,
      content_hash: 'abc',
      actor: ACTOR,
      origin: 'upload',
      page_starts: [0],
      page_labels: ['191'],
    })
    const source = addSource(doc.id)
    const stored = setSourceSynthesis(
      repo,
      {
        project_id: projectId,
        source_id: source.id,
        summary: 'Eigene Bewältigungserfahrungen sind für diese Forschungsfrage der stärkste belegte Weg.',
        quotes: [{ quote_start_anchor: 'Die Selbstwirksamkeit steigt', quote_end_anchor: 'bewusst auswerten.' }],
      },
      ACTOR
    )
    expect(stored.quotes).toHaveLength(1)
    expect(stored.quotes[0]?.quote).toContain('Bewältigungserfahrungen')
    expect(stored.quotes[0]?.locator).toBe('S. 191')
    expect(stored.quotes[0]?.quote).not.toContain('erfunden')

    repo.signSourceHuman(source.id, 'human_signed', null, 'human:ui')
    const pw = join(tmp, 'pw')
    mkdirSync(pw)
    writeFileSync(join(pw, 'main.typ'), '#set text(lang: "de")\n= Text\n', 'utf-8')
    syncToPenwright(repo, { project_id: projectId, out_dir: pw }, ACTOR)

    const dossier = readFileSync(join(pw, APROPOS_DOSSIER_FILE), 'utf-8')
    const report = readFileSync(join(pw, APROPOS_REPORT_FILE), 'utf-8')
    expect(dossier).toContain('**Zusammenfassung:**')
    expect(dossier).toContain('@bandura1977self[S. 191]')
    expect(dossier).toContain('Bewältigungserfahrungen')
    expect(report).toContain('@bandura1977self[S. 191]')
    expect(report).toContain('stärkste belegte Weg')
  })
})
