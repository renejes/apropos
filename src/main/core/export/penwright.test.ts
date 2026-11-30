import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openDb, SCHEMA_VERSION, type DB } from '../db'
import { Repo } from '../repo'
import { adoptMinimalBrief } from '../services/brief'
import { assessCarrier } from '../services/carriers'
import { fetchDocument, linkClaim, recordSource } from '../services/research'
import { inspectDocumentOpen, resolveDocumentDiskPath } from '../services/reader'
import { buildMinimalPdf } from '../enforce/minimal-pdf'
import { APROPOS_DOSSIER_FILE, autoSyncLinkedPenwright, syncToPenwright } from './penwright'

const QUOTE = 'Mastery experiences are the most influential source of efficacy information.'

describe('Penwright-Integration ohne Zotero (PDFs im Projekt + Dossier)', () => {
  let db: DB
  let repo: Repo
  let server: Server
  let pdfUrl: string
  let tmpRoot: string
  const prevRoot = process.env.ROP_AGENT_ROOT
  const ACTOR = 'test:penwright'

  beforeAll(async () => {
    process.env.RESEARCH_ALLOW_PRIVATE_FETCH = '1'
    const pdf = buildMinimalPdf(QUOTE)
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf' })
      res.end(pdf)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    pdfUrl = `http://127.0.0.1:${port}/bandura1977-self-efficacy.pdf`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  })

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'apropos-pw-'))
    process.env.ROP_AGENT_ROOT = join(tmpRoot, 'agent-workspaces')
    db = openDb(':memory:')
    repo = new Repo(db)
  })

  afterEach(() => {
    if (prevRoot === undefined) delete process.env.ROP_AGENT_ROOT
    else process.env.ROP_AGENT_ROOT = prevRoot
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('hat Schema v22 mit penwright_dir und external_path', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    const p = repo.createProject({
      title: 'Test',
      research_question: 'Frage?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
    expect(p.penwright_dir).toBeNull()
    repo.setPenwrightDir(p.id, '/tmp/mein-penwright', ACTOR)
    expect(repo.getProject(p.id)?.penwright_dir).toBe('/tmp/mein-penwright')
  })

  it('kopiert übernommene PDFs nach sources/ und verweist in der .bib auf diese Kopie', async () => {
    const project = repo.createProject({
      title: 'Selbstwirksamkeit in Prüfungen',
      research_question: 'Wie beeinflusst Selbstwirksamkeit Prüfungsangst?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
    adoptMinimalBrief(repo, project.id, ACTOR)

    const fetched = await fetchDocument(
      repo,
      { project_id: project.id, url: pdfUrl, purpose: 'Primärquelle zu Selbstwirksamkeit lesen' },
      ACTOR
    )
    const openInfo = inspectDocumentOpen(repo, fetched.document_id)
    expect(openInfo.kind).toBe('pdf')
    expect(openInfo.file_exists).toBe(true)
    const storedPdfPath = resolveDocumentDiskPath(repo, fetched.document_id)
    expect(storedPdfPath).toBeTruthy()
    expect(existsSync(storedPdfPath!)).toBe(true)

    await assessCarrier(
      repo,
      {
        project_id: project.id,
        carrier_id: fetched.carrier_id,
        observed: 'Lokaler Testserver mit wissenschaftlicher PDF.',
        interpretation: 'Akademische Primärquelle einer Fachzeitschrift.',
        uncertainty: 'Kein vollständiges Impressum im Testabruf geprüft.',
        carrier_kind: 'journal',
        evidence_basis: 'landing',
      },
      ACTOR
    )

    const idx = fetched.window.text.indexOf(QUOTE)
    const added = await recordSource(
      repo,
      {
        project_id: project.id,
        url: pdfUrl,
        title: 'Self-efficacy: Toward a unifying theory of behavioral change',
        retrieval_method: 'fetch_source',
        reason: 'Grundlagenarbeit zu Mastery Experiences.',
        extraction: 'Eigene Erfolgserfahrungen sind die stärkste Quelle für Selbstwirksamkeit.',
        contribution: 'Begründet Hypothese H1 der Hausarbeit.',
        document_id: fetched.document_id,
        quote_start: fetched.window.offset + idx,
        quote_end: fetched.window.offset + idx + QUOTE.length,
      },
      ACTOR
    )
    repo.setSourceBiblio(added.source.id, {
      authors_json: JSON.stringify(['Albert Bandura']),
      year: 1977,
      venue: 'Psychological Review',
      entry_type: 'article',
      citekey: 'bandura1977self',
    })

    const pwDir = join(tmpRoot, 'meine-hausarbeit')
    mkdirSync(join(pwDir, 'chapters'), { recursive: true })
    mkdirSync(join(pwDir, 'sources'), { recursive: true })
    writeFileSync(
      join(pwDir, 'main.typ'),
      '#import "style.typ": *\n#show: apply-style\n#set text(lang: "de")\n\n#include "chapters/01-einleitung.typ"\n',
      'utf-8'
    )
    writeFileSync(join(pwDir, 'chapters', '01-einleitung.typ'), '= Einleitung\n\nHier entsteht die Arbeit.\n', 'utf-8')
    writeFileSync(
      join(pwDir, 'references.bib'),
      '@book{bestehend2020,\n  author = {Muster, Max},\n  title = {Handbuch},\n  year = {2020}\n}\n',
      'utf-8'
    )

    // Vor menschlichem Sign-off wird die Quelle NICHT in references.bib aufgenommen
    const beforeSign = syncToPenwright(repo, { project_id: project.id, out_dir: pwDir }, ACTOR)
    expect(beforeSign.signed_count).toBe(0)
    expect(readFileSync(join(pwDir, 'references.bib'), 'utf-8')).toContain('bestehend2020')
    expect(readFileSync(join(pwDir, 'references.bib'), 'utf-8')).not.toContain('bandura1977self')
    expect(existsSync(join(pwDir, 'sources', 'bandura1977self.pdf'))).toBe(false)

    // Sign-off + Claim + Auto-Sync
    repo.signSourceHuman(added.source.id, 'human_signed', 'geprüft', ACTOR)
    linkClaim(
      repo,
      {
        project_id: project.id,
        claim_text: 'Eigene Bewältigungserfahrungen stärken die Selbstwirksamkeit am deutlichsten.',
        source_id: added.source.id,
        quote_span: QUOTE,
        support_type: 'supports',
      },
      ACTOR
    )
    const synced = autoSyncLinkedPenwright(repo, project.id, ACTOR)
    expect(synced).not.toBeNull()
    expect(synced!.signed_count).toBe(1)
    expect(synced!.with_pdf_count).toBe(1)

    const bibContent = readFileSync(join(pwDir, 'references.bib'), 'utf-8')
    const copiedPdf = join(pwDir, 'sources', 'bandura1977self.pdf')
    const copiedField = copiedPdf.replace(/\\/g, '/').replace(/([;:])/g, '\\$1')
    expect(bibContent).toContain('@book{bestehend2020')
    expect(bibContent).toContain('@article{bandura1977self')
    expect(existsSync(copiedPdf)).toBe(true)
    expect(bibContent).toContain(`file = {:${copiedField}:PDF}`)
    expect(bibContent).not.toContain(storedPdfPath!.replace(/\\/g, '/'))

    // #bibliography wurde sauber in main.typ ergänzt (mit deutschem DGPs-Stil wegen lang: "de")
    const mainTyp = readFileSync(join(pwDir, 'main.typ'), 'utf-8')
    expect(mainTyp).toContain('#bibliography("references.bib", style: "deutsche-gesellschaft-für-psychologie")')

    // Dossier erfindet OHNE bekannten Werkumfang keine falsche "[S. 1]", sondern warnt ehrlich vor PDF-Blatt 1:
    const dossierUnverifiedPage = readFileSync(join(pwDir, APROPOS_DOSSIER_FILE), 'utf-8')
    expect(dossierUnverifiedPage).toContain('### `@bandura1977self` —')
    expect(dossierUnverifiedPage).not.toContain('@bandura1977self[S. 1]')
    expect(dossierUnverifiedPage).toContain('PDF-Blatt 1')
    expect(dossierUnverifiedPage).toContain(QUOTE)
    expect(dossierUnverifiedPage).toContain('Eigene Bewältigungserfahrungen stärken die Selbstwirksamkeit am deutlichsten.')

    // Sobald der echte Werkumfang (z. B. S. 191 für die 1-seitige Fixture) bekannt ist, erscheint die echte Druckseite S. 191:
    repo.setSourceBiblio(added.source.id, { pages: '191' })
    autoSyncLinkedPenwright(repo, project.id, ACTOR)
    const dossierVerifiedPage = readFileSync(join(pwDir, APROPOS_DOSSIER_FILE), 'utf-8')
    expect(dossierVerifiedPage).toContain('@bandura1977self[S. 191]')
  })
})
