import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openDb, type DB } from '../db'
import { Repo } from '../repo'
import { ServiceError, ingestLocalFile, listProjectInbox, linkClaim, planResearch } from '../services/research'
import { adoptMinimalBrief } from '../services/brief'
import { describeEvidenceMap } from '../services/visual'
import { mapSdkMessage } from './events'
import { researchAgents, TEILFRAGE_AGENT } from './subagents'
import { sessionPreamble, followUpPrefix, mentionContext, notebookPreamble, yoloDirective } from './instructions'
import { defaultAgentSettings, loadAgentSettings, normalizeParamValues, saveAgentSettings } from './settings'
import {
  listSkills,
  loadSkillContent,
  resetSkillContent,
  saveSkillContent,
  stripSkillFrontmatter,
} from './skills'
import { localInboxUrl, projectWorkspace, removeProjectWorkspace, resolveInboxFile, syncSkillsToRegisteredWorkspaces } from './workspace'

describe('Inbox-Pfade', () => {
  let root: string

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  it('löst nur den Dateinamen auf und bleibt in der Inbox', () => {
    root = mkdtempSync(join(tmpdir(), 'rop-ws-'))
    const ws = projectWorkspace('proj-a', root)
    writeFileSync(join(ws, 'inbox', 'note.txt'), 'hello')
    const resolved = resolveInboxFile(ws, '../inbox/note.txt')
    expect(resolved).toBe(join(ws, 'inbox', 'note.txt'))
    expect(resolveInboxFile(ws, '/etc/passwd')).toBe(join(ws, 'inbox', 'passwd'))
  })

  it('weist . und .. als Dateiname ab', () => {
    root = mkdtempSync(join(tmpdir(), 'rop-ws-'))
    const ws = projectWorkspace('proj-b', root)
    expect(() => resolveInboxFile(ws, '..')).toThrow(/Ungültig/)
    expect(() => resolveInboxFile(ws, '.')).toThrow(/Ungültig/)
  })

  it('entfernt den Workspace beim Projektlöschen', () => {
    root = mkdtempSync(join(tmpdir(), 'rop-ws-'))
    const ws = projectWorkspace('proj-del', root)
    writeFileSync(join(ws, 'inbox', 'note.txt'), 'bye')
    removeProjectWorkspace('proj-del', root)
    expect(existsSync(ws)).toBe(false)
  })

  it('erzeugt eine URL, die z.string().url() akzeptiert', () => {
    expect(z.string().url().safeParse(localInboxUrl('paper.pdf')).success).toBe(true)
    expect(z.string().url().safeParse(localInboxUrl('my file.txt')).success).toBe(true)
  })
})

describe('Agent-Settings', () => {
  let dataDir: string
  const prev = process.env.ROP_DATA_DIR

  afterEach(() => {
    if (prev === undefined) delete process.env.ROP_DATA_DIR
    else process.env.ROP_DATA_DIR = prev
    if (dataDir) rmSync(dataDir, { recursive: true, force: true })
  })

  it('defaulted Fast auf aus und YOLO auf aus', () => {
    expect(defaultAgentSettings().paramValues.fast).toBe('false')
    expect(defaultAgentSettings().yolo).toBe(false)
  })

  it('normalisiert Parameter: Fast bleibt false, Unbekanntes fällt auf den ersten Wert', () => {
    const params = [
      { id: 'fast', values: [{ value: 'true' }, { value: 'false' }] },
      { id: 'reasoning_effort', values: [{ value: 'low' }, { value: 'high' }] },
    ]
    expect(normalizeParamValues(params, {})).toEqual({ fast: 'false', reasoning_effort: 'low' })
    expect(normalizeParamValues(params, { fast: 'true', reasoning_effort: 'high' })).toEqual({
      fast: 'true',
      reasoning_effort: 'high',
    })
  })

  it('behält gemerkte Agent-IDs beim Speichern der Modellwahl', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'rop-data-'))
    process.env.ROP_DATA_DIR = dataDir
    saveAgentSettings({ modelId: 'composer-2.5', paramValues: { fast: 'false' }, yolo: false, agentIds: { p1: 'ag-1' } })
    const cur = loadAgentSettings()
    saveAgentSettings({ ...cur, modelId: 'gpt-5' })
    expect(loadAgentSettings().agentIds?.p1).toBe('ag-1')
    expect(loadAgentSettings().modelId).toBe('gpt-5')
  })

  it('behält YOLO beim Speichern der Modellwahl', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'rop-data-'))
    process.env.ROP_DATA_DIR = dataDir
    saveAgentSettings({ modelId: 'composer-2.5', paramValues: { fast: 'false' }, yolo: true, agentIds: {} })
    expect(loadAgentSettings().yolo).toBe(true)
    const cur = loadAgentSettings()
    saveAgentSettings({ ...cur, modelId: 'gpt-5' })
    expect(loadAgentSettings().yolo).toBe(true)
    expect(loadAgentSettings().modelId).toBe('gpt-5')
  })

  it('liest fehlendes YOLO-Feld als aus', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'rop-data-'))
    process.env.ROP_DATA_DIR = dataDir
    writeFileSync(join(dataDir, 'agent-settings.json'), JSON.stringify({ modelId: 'composer-2.5', paramValues: {} }), 'utf-8')
    expect(loadAgentSettings().yolo).toBe(false)
  })
})

describe('ingest_local_file + Evidenzkarte', () => {
  let db: DB
  let repo: Repo
  let root: string
  const ACTOR = 'test:agent'
  const prevRoot = process.env.ROP_AGENT_ROOT

  afterEach(() => {
    if (prevRoot === undefined) delete process.env.ROP_AGENT_ROOT
    else process.env.ROP_AGENT_ROOT = prevRoot
    if (root) rmSync(root, { recursive: true, force: true })
  })

  const setup = () => {
    db = openDb(':memory:')
    repo = new Repo(db)
    root = mkdtempSync(join(tmpdir(), 'rop-agent-'))
    process.env.ROP_AGENT_ROOT = root
    return repo.createProject({
      title: 'Inbox',
      research_question: 'Trägt die lokale Datei?',
      mode: 'academic',
      policy_preset: null,
      actor: ACTOR,
    })
  }

  const setupReady = () => {
    const project = setup()
    adoptMinimalBrief(repo, project.id, ACTOR)
    return project
  }

  it('legt ein Dokument aus der Inbox an und schneidet Offsets', async () => {
    const project = setupReady()
    const ws = projectWorkspace(project.id, root)
    const quote = 'Lokale Provenienz muss genauso unfälschbar sein wie Netzquellen.'
    writeFileSync(join(ws, 'inbox', 'memo.txt'), `Einleitung.\n${quote}\nSchluss.`)

    const listed = listProjectInbox(repo, { project_id: project.id })
    expect(listed.files.map((f) => f.filename)).toContain('memo.txt')

    const doc = await ingestLocalFile(
      repo,
      { project_id: project.id, filename: 'memo.txt', purpose: 'Lokale Notiz als Beleg einlesen' },
      ACTOR
    )
    expect(doc.url).toBe(localInboxUrl('memo.txt'))
    expect(doc.window.text).toContain(quote)
    const start = doc.window.text.indexOf(quote)
    expect(start).toBeGreaterThanOrEqual(0)
  })

  it('weist Traversal-Namen ab, die keine Inbox-Datei treffen', async () => {
    const project = setup()
    projectWorkspace(project.id, root)
    await expect(
      ingestLocalFile(repo, { project_id: project.id, filename: '..', purpose: 'Versuch, auszubrechen aus der Inbox' }, ACTOR)
    ).rejects.toBeInstanceOf(ServiceError)
  })

  it('lehnt unerlaubte Dateitypen ab', async () => {
    const project = setupReady()
    const ws = projectWorkspace(project.id, root)
    writeFileSync(join(ws, 'inbox', 'x.bin'), 'nope')
    await expect(
      ingestLocalFile(repo, { project_id: project.id, filename: 'x.bin', purpose: 'Binärdatei soll nicht durchrutschen' }, ACTOR)
    ).rejects.toMatchObject({ code: 'ingest_type' })
  })

  it('describe_evidence_map listet nur vorhandene Quellen und Aussagen', () => {
    const project = setupReady()
    const planned = planResearch(
      repo,
      { project_id: project.id, sub_questions: [{ question: 'Teilfrage Nummer 1 zum Sachverhalt?', min_sources: 1 }] },
      ACTOR
    )
    const sq = planned.sub_questions[0]!.id
    const src = repo.addSource({
      project_id: project.id,
      url: 'https://example.org/a',
      title: 'Beispielquelle',
      retrieval_method: 'test',
      accessed_at: new Date().toISOString(),
      reason: 'Weil sie das Kernargument der Studie dokumentiert.',
      extraction: 'Die Studie zeigt X unter Bedingung Y mit Effektstärke Z.',
      contribution: 'Stützt These 2 des Berichts.',
      verbatim_quote: 'Ein wörtliches Zitat mit ausreichender Länge.',
      sub_question_id: sq,
      actor: ACTOR,
    })
    linkClaim(
      repo,
      {
        project_id: project.id,
        claim_text: 'Zentrale Aussage des Berichts über den Sachverhalt.',
        source_id: src.id,
        quote_span: 'Ein wörtliches Zitat mit ausreichender Länge.',
        support_type: 'supports',
      },
      ACTOR
    )
    const map = describeEvidenceMap(repo, { project_id: project.id })
    expect(map.layout_kind).toBe('theme_clusters')
    expect(map.graph.nodes.every((n) => n.entity_id)).toBe(true)
    expect(map.graph.nodes.some((n) => n.kind === 'source' && n.entity_id === src.id)).toBe(true)
    expect(map.claims).toHaveLength(1)
    expect(map.claims[0]!.links[0]!.source_id).toBe(src.id)
  })
})

describe('SDK-Event-Mapping und Arbeitsvertrag', () => {
  it('mappt Assistententext und überspringt leere Tool-Blöcke', () => {
    const out = mapSdkMessage({
      type: 'assistant',
      agent_id: 'a',
      run_id: 'r',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }] },
    })
    expect(out).toEqual([])
    const text = mapSdkMessage({
      type: 'assistant',
      agent_id: 'a',
      run_id: 'r',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Hallo' }] },
    })
    expect(text).toEqual([{ type: 'assistant', text: 'Hallo' }])
  })

  it('enthält die project_id im ersten Turn', () => {
    const text = sessionPreamble({ projectId: 'proj-42', title: 'T', researchQuestion: 'Warum?' })
    expect(text).toContain('proj-42')
    expect(text).toContain(TEILFRAGE_AGENT)
    expect(researchAgents()[TEILFRAGE_AGENT]?.model).toBe('inherit')
    expect(text).toContain('list_related_research')
    expect(text).toContain('append_project_notes')
    expect(text).toContain('search_biblio')
    expect(text).toContain('propose_biblio')
    expect(text).toContain('search_documents')
    expect(text).toContain('reflect_search')
    expect(text).toContain('draft_research_brief')
    expect(text).toContain('Arbeitstisch')
    expect(text).toContain('human_signed')
    expect(text).toMatch(/Nicht `?wait_for_screening`?/)
    expect(text).not.toMatch(/sofort search_literature/i)
  })

  it('hängt @-Kontext an Folge-Turns', () => {
    const mentions = mentionContext([
      { kind: 'source', id: 'src-1', label: 'smith2024' },
      { kind: 'inbox', id: 'paper.pdf', label: 'paper.pdf' },
      { kind: 'question', id: 'sq-1', label: 'Wirkt X auf Y?' },
    ])
    expect(mentions).toContain('source_id: src-1')
    expect(mentions).toContain('paper.pdf')
    expect(mentions).toContain('sq-1')
    expect(followUpPrefix('proj-1', ['note.txt'], [{ kind: 'source', id: 'src-1', label: 'smith2024' }])).toContain('@-Erwähnungen')
  })

  it('Notebook-Preamble verlangt Korpus und den Speicher-Button, keinen Brief', () => {
    const text = notebookPreamble({ projectId: 'nb-1', title: 'Seminar' })
    expect(text).toContain('nb-1')
    expect(text).toContain('Als Notiz speichern')
    expect(text).toContain('list_corpus')
    expect(text).toContain('artifacts/')
    expect(text).toMatch(/`?save_note`? nur/i)
    expect(text).not.toContain('draft_research_brief')
  })

  it('YOLO-Direktive: Briefing bleibt, Suche ohne Nachfragen, Notizen per Button', () => {
    const before = yoloDirective('research', { briefAdopted: false })
    expect(before).toContain('YOLO ist AN')
    expect(before).toMatch(/draft_research_brief/)
    expect(before).toMatch(/Bestätigung/)
    expect(before).toMatch(/Nicht selbst adoptieren/)
    expect(before).toMatch(/kein Brief adoptiert/)
    expect(before).not.toMatch(/sofort adopt/)
    const after = yoloDirective('research', { briefAdopted: true })
    expect(after).toMatch(/Brief ist adoptiert/)
    expect(after).toMatch(/Offsets/)
    expect(after).toMatch(/Sign-off/)
    const notebook = yoloDirective('notebook')
    expect(notebook).toContain('Als Notiz speichern')
    expect(notebook).toMatch(/NICHT von selbst/)
    expect(notebook).toContain('YOLO ist AN')
  })

  it('mappt Usage-Events auf Token-Zahlen', () => {
    const out = mapSdkMessage({
      type: 'usage',
      agent_id: 'a',
      run_id: 'r',
      usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, cacheReadTokens: 0, cacheWriteTokens: 0 },
    })
    expect(out).toEqual([{ type: 'usage', inputTokens: 10, outputTokens: 4, totalTokens: 14 }])
  })

  it('mappt Summary-Events (running, completed, fallback, error)', () => {
    expect(
      mapSdkMessage({
        type: 'summary',
        agent_id: 'a',
        run_id: 'r',
        status: 'running',
      })
    ).toEqual([{ type: 'summary', phase: 'started' }])

    expect(
      mapSdkMessage({
        type: 'summary',
        agent_id: 'a',
        run_id: 'r',
        status: 'completed',
        fallback: true,
      })
    ).toEqual([{ type: 'summary', phase: 'completed', fallback: true }])

    expect(
      mapSdkMessage({
        type: 'summary',
        agent_id: 'a',
        run_id: 'r',
        status: 'error',
      })
    ).toEqual([{ type: 'summary', phase: 'error' }])
  })

  it('erzeugt bei unbeantwortetem request keinen falschen Auto-Review-Hinweis', () => {
    const out = mapSdkMessage({
      type: 'request',
      agent_id: 'a',
      run_id: 'r',
      request: { kind: 'approval', tool: 'shell' },
    } as never)
    expect(out).toHaveLength(1)
    expect(out[0]?.type).toBe('request')
    if (out[0]?.type === 'request') {
      expect(out[0].text).not.toMatch(/Auto-Review/i)
    }
  })

  it('bettet benutzerdefinierten Skill-Inhalt ohne Frontmatter direkt ins Preamble ein', () => {
    const custom = '---\nname: focused-research\ndescription: Custom\n---\n\n# Eigene Regeln\nImmer zuerst Primärquellen.'
    const res = sessionPreamble({ projectId: 'p-1', title: 'T', researchQuestion: 'Q?', skillContent: custom })
    expect(res).toContain('# Eigene Regeln')
    expect(res).toContain('Immer zuerst Primärquellen.')
    expect(res).not.toContain('name: focused-research')

    const nb = notebookPreamble({ projectId: 'nb-1', title: 'N', skillContent: custom })
    expect(nb).toContain('Immer zuerst Primärquellen.')
    expect(nb).not.toContain('name: focused-research')
  })
})

describe('Bearbeitbare Agent-Skills', () => {
  let dataDir: string
  let wsRoot: string
  const prevData = process.env.ROP_DATA_DIR
  const prevRoot = process.env.ROP_AGENT_ROOT

  afterEach(() => {
    if (prevData === undefined) delete process.env.ROP_DATA_DIR
    else process.env.ROP_DATA_DIR = prevData
    if (prevRoot === undefined) delete process.env.ROP_AGENT_ROOT
    else process.env.ROP_AGENT_ROOT = prevRoot
    if (dataDir) rmSync(dataDir, { recursive: true, force: true })
    if (wsRoot) rmSync(wsRoot, { recursive: true, force: true })
  })

  it('entfernt YAML-Frontmatter sauber', () => {
    expect(stripSkillFrontmatter('---\nname: x\n---\n\nHallo')).toBe('Hallo')
    expect(stripSkillFrontmatter('Ohne Frontmatter')).toBe('Ohne Frontmatter')
  })

  it('speichert, listet, synchronisiert in Workspaces und setzt auf Standard zurück', () => {
    dataDir = mkdtempSync(join(tmpdir(), 'rop-skills-data-'))
    wsRoot = mkdtempSync(join(tmpdir(), 'rop-skills-ws-'))
    process.env.ROP_DATA_DIR = dataDir
    process.env.ROP_AGENT_ROOT = wsRoot

    const ws = projectWorkspace('proj-sync', wsRoot)
    const before = listSkills()
    expect(before.every((s) => !s.customized)).toBe(true)

    const custom = '---\nname: focused-research\n---\n\n# Custom Research Skill'
    const saved = saveSkillContent('research', custom)
    expect(saved.customized).toBe(true)
    expect(loadSkillContent('research')).toBe(saved.content)
    expect(saved.content).toContain('# Custom Research Skill')

    syncSkillsToRegisteredWorkspaces()
    const primary = join(ws, '.cursor', 'skills', 'focused-research', 'SKILL.md')
    const fallback = join(ws, 'skills', 'focused-research', 'SKILL.md')
    const skillFile = existsSync(primary) ? primary : fallback
    const wsSkill = readFileSync(skillFile, 'utf-8')
    expect(wsSkill).toBe(saved.content)

    const reset = resetSkillContent('research')
    expect(reset.customized).toBe(false)
    expect(reset.content).toBe(reset.defaultContent)
  })
})

