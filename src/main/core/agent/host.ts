import { copyFileSync, mkdirSync, statSync } from 'fs'
import { randomUUID } from 'crypto'
import { applyDraft, createDraftFileSystem } from './draftFs'
import { extname, join } from 'path'
import {
  Agent,
  AgentBusyError,
  AgentNotFoundError,
  AuthenticationError,
  ConfigurationError,
  Cursor,
  CursorAgentError,
  JsonlLocalAgentStore,
  NetworkError,
  RateLimitError,
} from '@cursor/sdk'
import { disableIncompatibleSdkNatives } from './electron-natives'
import { researchAgents } from './subagents'
import type { ModelSelection, SDKAgent, SDKCustomTool, SDKJsonValue, SDKModel, Run, InteractionUpdate } from '@cursor/sdk'
import { MAX_PDF_BYTES } from '../enforce/pdf'
import { ToolBridge } from '../engine/tool-bridge'
import type { Repo } from '../repo'
import type {
  AgentAuthStatus,
  AgentChatEvent,
  AgentMentionable,
  AgentMode,
  AgentModelInfo,
  AgentRunState,
  AgentSendInput,
  AgentSendResult,
  AgentSessionResult,
  AgentSessionsSnapshot,
  AgentSettings,
  AgentSkillInfo,
  AgentSkillKind,
} from '../../../shared/agent'
import { APP_NAME } from '../../../shared/brand'
import {
  UNTITLED_CHAT,
  activateSession,
  addSession,
  closeOpenTab,
  removeSession,
  snapshotSessions,
  titleFromUserText,
  touchSession,
  type AgentSessionIndex,
} from '../../../shared/agentSessions'
import { mapSdkMessage } from './events'
import { parseDocumentFollow } from './follow-doc'
import { followUpPrefix, notebookPreamble, sessionPreamble, yoloDirective } from './instructions'
import { toolsForKind } from './notebook-tools'
import {
  apiKeySource,
  loadAgentSettings,
  loadApiKey,
  normalizeParamValues,
  rememberAgentId,
  rememberedAgentId,
  saveAgentSettings,
} from './settings'
import { listSkills, loadSkillContent, resetSkillContent, saveSkillContent } from './skills'
import { listInboxFiles, projectWorkspace, syncSkillsToRegisteredWorkspaces, uniqueInboxName } from './workspace'
import {
  deleteTranscript,
  loadOrMigrateIndex,
  loadTranscript,
  saveIndexFile,
  saveTranscript,
} from './transcripts'

export type AgentEventSink = (projectId: string, event: AgentChatEvent, sessionId: string | null) => void

const ALLOWED_ATTACH_EXT = new Set(['.pdf', '.txt', '.md', '.markdown', '.html', '.htm', '.csv'])
const BUSY_SWITCH = 'Der Agent arbeitet noch. Warte oder brich den Lauf ab, bevor du den Chat wechselst.'

interface BoundAgent {
  agent: SDKAgent
  store: JsonlLocalAgentStore
  cwd: string
  running: boolean
  run: Run | null
  fresh: boolean
  history: AgentChatEvent[]
  sessionId: string
}

function errText(err: unknown): string {
  if (err instanceof AuthenticationError) {
    return 'Cursor-Anmeldung ungültig oder abgelaufen. Bitte unter Einstellungen neu anmelden.'
  }
  if (err instanceof RateLimitError) {
    return 'Cursor-Rate-Limit erreicht. Bitte kurz warten und erneut senden.'
  }
  if (err instanceof NetworkError) {
    return `Netzwerkfehler beim Start des Agenten: ${err.message}`
  }
  if (err instanceof ConfigurationError) {
    return `Konfigurationsfehler beim Start des Agenten: ${err.message}`
  }
  if (err instanceof CursorAgentError) {
    return err.isRetryable
      ? `Startfehler (erneut versuchbar): ${err.message}`
      : `Startfehler: ${err.message}`
  }
  return err instanceof Error ? err.message : String(err)
}

function isRetryableError(err: unknown): boolean {
  return err instanceof CursorAgentError ? err.isRetryable : false
}

function toModelInfo(m: SDKModel): AgentModelInfo {
  return {
    id: m.id,
    displayName: m.displayName,
    description: m.description ?? null,
    parameters: (m.parameters ?? []).map((p) => ({
      id: p.id,
      displayName: p.displayName ?? p.id,
      values: p.values.map((v) => ({ value: v.value, displayName: v.displayName ?? v.value })),
    })),
  }
}

function selectionFrom(settings: AgentSettings, models: SDKModel[]): ModelSelection {
  const meta = models.find((m) => m.id === settings.modelId) ?? models.find((m) => m.id === 'composer-2.5') ?? models[0]
  const id = meta?.id ?? settings.modelId
  const params = normalizeParamValues(meta?.parameters ?? [], settings.paramValues)
  const list = Object.entries(params).map(([pid, value]) => ({ id: pid, value }))
  return { id, params: list.length ? list : undefined }
}

function asMode(value: AgentMode | undefined): AgentMode {
  return value === 'plan' ? 'plan' : 'agent'
}

disableIncompatibleSdkNatives()

/**
 * In-App-Host für den Cursor-Agenten. Mehrere Chats pro Projekt, Werkzeuge = MCP via ToolBridge.
 */
export class CursorAgentHost {
  private readonly bridge: ToolBridge
  private readonly bound = new Map<string, BoundAgent>()
  private readonly indexes = new Map<string, AgentSessionIndex>()
  private customTools: Record<string, SDKCustomTool> | null = null
  private questionProject: string | null = null
  private orchestratorSessionId: string | null = null
  private drafts = new Map<string, ReturnType<typeof createDraftFileSystem>>()
  private pendingAnswers = new Map<string, { resolve: (text: string) => void; reject: (err: Error) => void }>()
  private sink: AgentEventSink | null = null
  private modelsCache: SDKModel[] | null = null

  private loginAbort: AbortController | null = null

  constructor(private readonly repo: Repo) {
    this.bridge = new ToolBridge(repo, 'cursor-sdk', 'cursor-sdk')
  }

  private authOpts(): { apiKey?: string } {
    const key = loadApiKey()
    return key ? { apiKey: key } : {}
  }

  private unsigned(error: string | null, source: AgentAuthStatus['keySource'] = apiKeySource()): AgentAuthStatus {
    return {
      signedIn: false,
      email: null,
      name: null,
      keyName: null,
      error,
      keySource: source,
      expiresAtMs: null,
      expired: false,
    }
  }

  async hasAuth(): Promise<boolean> {
    if (loadApiKey()) return true
    try {
      const st = await Cursor.auth.status()
      return st.status === 'logged-in'
    } catch {
      return false
    }
  }

  setSink(sink: AgentEventSink | null): void {
    this.sink = sink
  }

  private emit(projectId: string, event: AgentChatEvent): void {
    const session = this.bound.get(projectId)
    const persist =
      event.type !== 'usage' &&
      event.type !== 'follow_doc' &&
      event.type !== 'assistant_delta' &&
      event.type !== 'thinking_delta' &&
      event.type !== 'question' &&
      event.type !== 'connection'
    if (session && persist) {
      session.history.push(event)
      if (
        event.type === 'user' ||
        event.type === 'assistant' ||
        event.type === 'run_end' ||
        event.type === 'summary' ||
        (event.type === 'tool' && event.status !== 'running')
      ) {
        saveTranscript(session.cwd, session.sessionId, session.history)
      }
    }
    this.sink?.(projectId, event, session?.sessionId ?? null)
  }

  private persistBound(projectId: string): void {
    const session = this.bound.get(projectId)
    if (!session) return
    saveTranscript(session.cwd, session.sessionId, session.history)
  }

  private indexFor(projectId: string): { cwd: string; index: AgentSessionIndex } {
    const cwd = projectWorkspace(projectId)
    let index = this.indexes.get(projectId)
    if (!index) {
      index = loadOrMigrateIndex(cwd, rememberedAgentId(projectId))
      this.indexes.set(projectId, index)
    }
    return { cwd, index }
  }

  private writeIndex(projectId: string, cwd: string, index: AgentSessionIndex): void {
    this.indexes.set(projectId, index)
    saveIndexFile(cwd, index)
    if (index.activeId) rememberAgentId(projectId, index.activeId)
  }

  private sessionSnapshot(projectId: string): AgentSessionsSnapshot {
    return snapshotSessions(this.indexFor(projectId).index)
  }

  private result(projectId: string, extra?: { ok?: boolean; error?: string }): AgentSessionResult {
    return {
      ok: extra?.ok ?? true,
      error: extra?.error,
      sessions: this.sessionSnapshot(projectId),
      history: this.history(projectId),
    }
  }

  async disposeAll(): Promise<void> {
    this.cancelBrowserLogin()
    for (const id of [...this.bound.keys()]) {
      await this.unbind(id)
    }
    await this.bridge.close()
  }

  private async unbind(projectId: string): Promise<void> {
    const session = this.bound.get(projectId)
    if (!session) return
    this.persistBound(projectId)
    try {
      if (session.run?.supports('cancel')) await session.run.cancel()
    } catch {
      /* egal */
    }
    try {
      await session.agent[Symbol.asyncDispose]()
    } catch {
      try {
        session.agent.close()
      } catch {
        /* egal */
      }
    }
    this.bound.delete(projectId)
  }

  async authStatus(): Promise<AgentAuthStatus> {
    const explicit = loadApiKey()
    const source = apiKeySource()
    try {
      if (explicit) {
        const me = await Cursor.me({ apiKey: explicit })
        const name = [me.userFirstName, me.userLastName].filter(Boolean).join(' ') || null
        return {
          signedIn: true,
          email: me.userEmail ?? null,
          name,
          keyName: me.apiKeyName,
          error: null,
          keySource: source,
          expiresAtMs: null,
          expired: false,
        }
      }
      const stored = await Cursor.auth.status()
      if (stored.status !== 'logged-in') {
        return this.unsigned('Nicht angemeldet. „Mit Cursor anmelden“ öffnet den Browser — ein selbst erzeugter API-Key ist nicht nötig.')
      }
      const me = await Cursor.me()
      const name = [me.userFirstName, me.userLastName].filter(Boolean).join(' ') || null
      const expiresAtMs = stored.apiKeyExpiresAtMs ?? null
      return {
        signedIn: true,
        email: me.userEmail ?? stored.email ?? null,
        name,
        keyName: me.apiKeyName,
        error: null,
        keySource: 'browser',
        expiresAtMs,
        expired: typeof expiresAtMs === 'number' && expiresAtMs < Date.now(),
      }
    } catch (err) {
      return this.unsigned(errText(err), source)
    }
  }

  /**
   * Browser-Login laut SDK 1.0.27+: mintet einen User-Key (90 Tage) nach Cursor-Website-Login.
   * `openUrl` muss den Systembrowser öffnen (in Electron: shell.openExternal).
   */
  async browserLogin(openUrl: (url: string) => Promise<void>, onLoginUrl?: (url: string) => void): Promise<AgentAuthStatus> {
    this.cancelBrowserLogin()
    const ac = new AbortController()
    this.loginAbort = ac
    try {
      await Cursor.auth.login({
        openBrowser: (url) => openUrl(url),
        onLoginUrl,
        signal: ac.signal,
        apiKeyName: APP_NAME,
      })
      this.modelsCache = null
      return this.authStatus()
    } catch (err) {
      if (ac.signal.aborted) return this.unsigned('Anmeldung abgebrochen.')
      return this.unsigned(errText(err))
    } finally {
      if (this.loginAbort === ac) this.loginAbort = null
    }
  }

  cancelBrowserLogin(): void {
    this.loginAbort?.abort()
    this.loginAbort = null
  }

  async logout(): Promise<AgentAuthStatus> {
    try {
      await Cursor.auth.logout()
    } catch {
      /* kein gespeicherter Browser-Login */
    }
    this.modelsCache = null
    return this.authStatus()
  }

  async listModels(): Promise<AgentModelInfo[]> {
    if (!(await this.hasAuth())) return []
    try {
      const models = await Cursor.models.list(this.authOpts())
      this.modelsCache = models
      return models.map(toModelInfo)
    } catch {
      return []
    }
  }

  getSettings(): AgentSettings {
    const stored = loadAgentSettings()
    return { modelId: stored.modelId, paramValues: stored.paramValues, yolo: stored.yolo === true }
  }

  setSettings(next: AgentSettings): AgentSettings {
    const cur = loadAgentSettings()
    const modelId = next.modelId.trim() || cur.modelId
    saveAgentSettings({
      ...cur,
      modelId,
      paramValues: next.paramValues ?? {},
      yolo: typeof next.yolo === 'boolean' ? next.yolo : cur.yolo,
    })
    return this.getSettings()
  }

  listSkills(): AgentSkillInfo[] {
    return listSkills()
  }

  saveSkill(kind: AgentSkillKind, content: string): AgentSkillInfo {
    const updated = saveSkillContent(kind, content)
    syncSkillsToRegisteredWorkspaces()
    return updated
  }

  resetSkill(kind: AgentSkillKind): AgentSkillInfo {
    const updated = resetSkillContent(kind)
    syncSkillsToRegisteredWorkspaces()
    return updated
  }

  history(projectId: string): AgentChatEvent[] {
    const session = this.bound.get(projectId)
    if (session) return session.history
    const { cwd, index } = this.indexFor(projectId)
    if (index.activeId) return loadTranscript(cwd, index.activeId)
    return []
  }

  runState(projectId: string): AgentRunState {
    const session = this.bound.get(projectId)
    const { index } = this.indexFor(projectId)
    return {
      projectId,
      running: session?.running ?? false,
      agentId: session?.agent.agentId ?? index.activeId ?? rememberedAgentId(projectId),
      sessionId: session?.sessionId ?? index.activeId,
    }
  }

  sessions(projectId: string): AgentSessionResult {
    return this.result(projectId)
  }

  mentionables(projectId: string): AgentMentionable[] {
    try {
      const state = this.repo.getProjectState(projectId)
      const out: AgentMentionable[] = []
      for (const filename of listInboxFiles(projectId).slice(0, 40)) {
        out.push({ kind: 'inbox', id: filename, label: filename, hint: 'Inbox' })
      }
      for (const source of state.sources.slice(0, 40)) {
        out.push({
          kind: 'source',
          id: source.id,
          label: source.citekey || source.title,
          hint: source.citekey ? source.title : source.url,
        })
      }
      for (const question of state.subQuestions.slice(0, 20)) {
        out.push({ kind: 'question', id: question.id, label: question.question, hint: 'Teilfrage' })
      }
      return out
    } catch {
      return []
    }
  }

  importFiles(projectId: string, absPaths: string[]): string[] {
    const cwd = projectWorkspace(projectId)
    const inbox = join(cwd, 'inbox')
    mkdirSync(inbox, { recursive: true })
    const copied: string[] = []
    for (const src of absPaths) {
      const ext = extname(src).toLowerCase()
      if (!ALLOWED_ATTACH_EXT.has(ext)) continue
      try {
        if (statSync(src).size > MAX_PDF_BYTES) continue
      } catch {
        continue
      }
      const name = uniqueInboxName(inbox, src)
      copyFileSync(src, join(inbox, name))
      copied.push(name)
    }
    return copied
  }

  async cancel(projectId: string): Promise<boolean> {
    this.rejectPendingAnswers('abgebrochen')
    const session = this.bound.get(projectId)
    if (!session?.run) return false
    if (session.run.supports('cancel')) {
      await session.run.cancel()
      return true
    }
    return false
  }

  async disposeProject(projectId: string): Promise<void> {
    await this.unbind(projectId)
  }

  async newSession(projectId: string): Promise<AgentSessionResult> {
    if (!this.repo.getProject(projectId)) return this.result(projectId, { ok: false, error: `Projekt ${projectId} existiert nicht.` })
    const current = this.bound.get(projectId)
    if (current?.running) return this.result(projectId, { ok: false, error: BUSY_SWITCH })
    if (current && current.history.length === 0) return this.result(projectId)
    try {
      this.persistBound(projectId)
      await this.bind(projectId, { forceCreate: true })
      return this.result(projectId)
    } catch (err) {
      return this.result(projectId, { ok: false, error: errText(err) })
    }
  }

  async switchSession(projectId: string, sessionId: string): Promise<AgentSessionResult> {
    const want = sessionId.trim()
    if (!want) return this.result(projectId, { ok: false, error: 'Fehlende Chat-ID.' })
    const current = this.bound.get(projectId)
    if (current?.running) return this.result(projectId, { ok: false, error: BUSY_SWITCH })
    const { cwd, index } = this.indexFor(projectId)
    if (!index.chats.some((c) => c.id === want)) {
      return this.result(projectId, { ok: false, error: 'Chat nicht gefunden.' })
    }
    if (current?.sessionId === want) {
      this.writeIndex(projectId, cwd, activateSession(index, want))
      return this.result(projectId)
    }
    try {
      this.persistBound(projectId)
      await this.bind(projectId, { resumeId: want })
      return this.result(projectId)
    } catch (err) {
      return this.result(projectId, { ok: false, error: errText(err) })
    }
  }

  async closeTab(projectId: string, sessionId: string): Promise<AgentSessionResult> {
    const { cwd, index } = this.indexFor(projectId)
    const current = this.bound.get(projectId)
    if (current?.running && current.sessionId === sessionId) {
      return this.result(projectId, { ok: false, error: BUSY_SWITCH })
    }
    if (index.openIds.length <= 1 && index.activeId === sessionId) return this.result(projectId)
    this.persistBound(projectId)
    const wasActive = index.activeId === sessionId
    const next = closeOpenTab(index, sessionId)
    this.writeIndex(projectId, cwd, next)
    if (!wasActive) return this.result(projectId)
    if (!next.activeId) return this.newSession(projectId)
    return this.switchSession(projectId, next.activeId)
  }

  async deleteSession(projectId: string, sessionId: string): Promise<AgentSessionResult> {
    const { cwd, index } = this.indexFor(projectId)
    const current = this.bound.get(projectId)
    if (current?.running && current.sessionId === sessionId) {
      return this.result(projectId, { ok: false, error: BUSY_SWITCH })
    }
    this.persistBound(projectId)
    const wasActive = index.activeId === sessionId
    try {
      deleteTranscript(cwd, sessionId)
    } catch {
      /* egal */
    }
    if (current?.sessionId === sessionId) await this.unbind(projectId)
    const next = removeSession(index, sessionId)
    this.writeIndex(projectId, cwd, next)
    if (next.chats.length === 0) return this.newSession(projectId)
    if (wasActive && next.activeId) return this.switchSession(projectId, next.activeId)
    return this.result(projectId)
  }

  async send(projectId: string, input: AgentSendInput): Promise<AgentSendResult> {
    const attached = input.attached ?? []
    const mentions = input.mentions ?? []
    const mode = asMode(input.mode)
    const yolo = input.yolo ?? this.getSettings().yolo
    const trimmed = input.text.trim()
    if (!trimmed && attached.length === 0 && mentions.length === 0) return { ok: false, error: 'Leere Nachricht.' }
    if (!(await this.hasAuth())) {
      return { ok: false, error: 'Nicht angemeldet. Unter Einstellungen „Mit Cursor anmelden“ wählen.' }
    }

    const project = this.repo.getProject(projectId)
    if (!project) return { ok: false, error: `Projekt ${projectId} existiert nicht.` }

    try {
      const session = await this.bind(projectId)
      if (session.running) return { ok: false, error: 'Der Agent arbeitet noch. Warte oder brich den Lauf ab.' }

      const visible = trimmed || (attached.length ? `(${attached.length} Datei(en) angehängt)` : mentions.map((m) => `@${m.label}`).join(' '))
      this.emit(projectId, { type: 'user', text: visible })
      this.touchActiveTitle(projectId, trimmed || attached[0] || mentions[0]?.label || '')
      session.running = true
      const notebook = project.kind === 'notebook'
      const kind = notebook ? 'notebook' : 'research'
      const briefAdopted = Boolean(this.repo.getAdoptedBrief(projectId))
      const yoloBlock = yolo ? `${yoloDirective(kind, { briefAdopted })}\n\n` : ''
      const linked = project.linked_research_id ? this.repo.getProject(project.linked_research_id) : null
      const related = this.repo.listResearchLinkTargetIds(projectId).flatMap((id) => {
        const p = this.repo.getProject(id)
        return p ? [{ id: p.id, title: p.title }] : []
      })
      const preamble = notebook
        ? notebookPreamble({
            projectId,
            title: project.title,
            linkedResearchTitle: linked?.title ?? null,
            skillContent: loadSkillContent('notebook'),
          })
        : sessionPreamble({
            projectId,
            title: project.title,
            researchQuestion: project.research_question,
            related,
            skillContent: loadSkillContent('research'),
          })
      const body = session.fresh
        ? `${yoloBlock}${preamble}\n\n${followUpPrefix(projectId, attached, mentions)}${trimmed}`
        : `${yoloBlock}${followUpPrefix(projectId, attached, mentions)}${trimmed}`
      session.fresh = false
      this.questionProject = projectId
      this.orchestratorSessionId = session.sessionId

      const models = this.modelsCache ?? (await Cursor.models.list(this.authOpts()).catch(() => [] as SDKModel[]))
      this.modelsCache = models.length ? models : this.modelsCache
      const model = selectionFrom(this.getSettings(), models)
      // `text-delta` is one piece of the open message. The stream turns that
      // same piece into an `assistant` event. Counting both draws a frame per token.
      let answer = ''
      let thought = ''
      let sawTextDelta = false
      let sawThinkingDelta = false
      const flushAnswer = () => {
        if (!answer) return
        this.emit(projectId, { type: 'assistant', text: answer })
        answer = ''
      }
      const flushThought = () => {
        if (!thought) return
        this.emit(projectId, { type: 'thinking', text: thought })
        thought = ''
      }
      const onDelta = ({ update }: { update: InteractionUpdate }) => {
        if (update.type === 'text-delta') {
          if (!update.text) return
          sawTextDelta = true
          flushThought()
          answer += update.text
          this.emit(projectId, { type: 'assistant_delta', text: update.text })
        } else if (update.type === 'thinking-delta') {
          if (!update.text) return
          sawThinkingDelta = true
          flushAnswer()
          thought += update.text
          this.emit(projectId, { type: 'thinking_delta', text: update.text })
        } else if (update.type === 'summary-started') {
          this.emit(projectId, { type: 'summary', phase: 'started' })
        } else if (update.type === 'summary-completed') {
          this.emit(projectId, {
            type: 'summary',
            phase: update.failed ? 'error' : 'completed',
            fallback: update.fallback === true ? true : undefined,
          })
        } else if (update.type === 'turn-ended' && update.usage) {
          const u = update.usage
          const totalTokens = u.inputTokens + u.outputTokens
          this.emit(projectId, {
            type: 'usage',
            inputTokens: u.inputTokens,
            outputTokens: u.outputTokens,
            totalTokens,
          })
        }
      }

      let run: Run
      try {
        run = await session.agent.send(body, { model, mode, onDelta })
      } catch (err) {
        if (err instanceof AgentBusyError) {
          run = await session.agent.send(body, { model, mode, local: { force: true }, onDelta })
        } else {
          throw err
        }
      }
      session.run = run
      console.log(`[apropos-agent] run started project=${projectId} agent=${session.agent.agentId} run=${run.id} model=${model.id} mode=${mode}`)

      const streaming = run.supports('stream')
        ? (async () => {
            for await (const msg of run.stream()) {
              for (const ev of mapSdkMessage(msg)) {
                if (ev.type === 'user') continue
                if (ev.type === 'assistant') {
                  if (sawTextDelta) continue
                  flushThought()
                  answer += ev.text
                  this.emit(projectId, { type: 'assistant_delta', text: ev.text })
                  continue
                }
                if (ev.type === 'thinking') {
                  if (sawThinkingDelta) continue
                  flushAnswer()
                  thought += ev.text
                  this.emit(projectId, { type: 'thinking_delta', text: ev.text })
                  continue
                }
                if (ev.type === 'tool') {
                  flushAnswer()
                  flushThought()
                }
                this.emit(projectId, ev)
              }
            }
          })()
        : Promise.resolve()

      const result = await run.wait()
      await streaming.catch(() => {})
      flushAnswer()
      flushThought()
      const status = result.status
      this.commitDraft(projectId, session.cwd, status)
      if (status === 'error') {
        console.error(`[apropos-agent] run failed project=${projectId} agent=${session.agent.agentId} run=${run.id}: ${result.result ?? 'unknown'}`)
      }
      const runError = status === 'error' ? `Lauf fehlgeschlagen: ${result.result || 'Unbekannter Fehler'}` : undefined
      this.emit(projectId, {
        type: 'run_end',
        status,
        error: runError,
      })
      return { ok: status === 'finished', error: runError, agentId: session.agent.agentId }
    } catch (err) {
      const msg = errText(err)
      const retryable = isRetryableError(err)
      console.error(`[apropos-agent] startup error project=${projectId} retryable=${retryable}:`, err)
      this.emit(projectId, { type: 'run_end', status: 'error', error: msg })
      return { ok: false, error: msg, retryable }
    } finally {
      const session = this.bound.get(projectId)
      if (session) {
        session.running = false
        session.run = null
        saveTranscript(session.cwd, session.sessionId, session.history)
      }
      this.questionProject = null
      this.orchestratorSessionId = null
    }
  }

  /** Komprimiert den bisherigen Chat-Kontext über `agent.summarize()` (SDK 1.4+). */
  async summarize(projectId: string): Promise<AgentSendResult> {
    if (!(await this.hasAuth())) {
      return { ok: false, error: 'Nicht angemeldet. Unter Einstellungen „Mit Cursor anmelden“ wählen.' }
    }
    const project = this.repo.getProject(projectId)
    if (!project) return { ok: false, error: `Projekt ${projectId} existiert nicht.` }

    try {
      const session = await this.bind(projectId)
      if (session.running) return { ok: false, error: 'Der Agent arbeitet noch. Warte oder brich den Lauf ab.' }
      if (session.history.length === 0) {
        return { ok: false, error: 'Noch kein Verlauf zum Zusammenfassen vorhanden.' }
      }
      session.running = true
      this.emit(projectId, { type: 'summary', phase: 'started' })

      const run = await session.agent.summarize()
      session.run = run
      console.log(`[apropos-agent] summarize started project=${projectId} agent=${session.agent.agentId} run=${run.id}`)

      let sawSummaryDone = false
      const streaming = run.supports('stream')
        ? (async () => {
            for await (const msg of run.stream()) {
              for (const ev of mapSdkMessage(msg)) {
                if (ev.type === 'summary') {
                  if (ev.phase !== 'started') sawSummaryDone = true
                  this.emit(projectId, ev)
                }
              }
            }
          })()
        : Promise.resolve()

      const result = await run.wait()
      await streaming.catch(() => {})
      if (!sawSummaryDone) {
        this.emit(projectId, {
          type: 'summary',
          phase: result.status === 'finished' ? 'completed' : 'error',
        })
      }
      const runError =
        result.status === 'error'
          ? `Zusammenfassung fehlgeschlagen: ${result.result || 'Unbekannter Fehler'}`
          : undefined
      this.emit(projectId, { type: 'run_end', status: result.status, error: runError })
      return { ok: result.status === 'finished', error: runError, agentId: session.agent.agentId }
    } catch (err) {
      const msg = errText(err)
      this.emit(projectId, { type: 'summary', phase: 'error' })
      this.emit(projectId, { type: 'run_end', status: 'error', error: msg })
      return { ok: false, error: msg, retryable: isRetryableError(err) }
    } finally {
      const session = this.bound.get(projectId)
      if (session) {
        session.running = false
        session.run = null
        saveTranscript(session.cwd, session.sessionId, session.history)
      }
      this.questionProject = null
      this.orchestratorSessionId = null
    }
  }

  private touchActiveTitle(projectId: string, text: string): void {
    const { cwd, index } = this.indexFor(projectId)
    if (!index.activeId) return
    const existing = index.chats.find((c) => c.id === index.activeId)
    const untitled = !existing?.title || existing.title === UNTITLED_CHAT
    const next = touchSession(index, index.activeId, {
      title: untitled ? titleFromUserText(text, UNTITLED_CHAT) : existing.title,
      updatedAt: Date.now(),
    })
    this.writeIndex(projectId, cwd, next)
  }

  private async bind(projectId: string, opts?: { resumeId?: string; forceCreate?: boolean }): Promise<BoundAgent> {
    const { cwd, index } = this.indexFor(projectId)
    const open = this.bound.get(projectId)
    const resumeId = opts?.forceCreate ? undefined : (opts?.resumeId ?? index.activeId ?? undefined)
    if (open && !opts?.forceCreate && (!resumeId || open.sessionId === resumeId)) return open

    const spawned = await this.spawnAgent(projectId, cwd, opts?.forceCreate ? null : resumeId ?? null)
    if (open) await this.unbind(projectId)

    const sessionId = spawned.agent.agentId
    const history = spawned.fresh ? [] : loadTranscript(cwd, sessionId)
    const session: BoundAgent = {
      agent: spawned.agent,
      store: spawned.store,
      cwd,
      running: false,
      run: null,
      fresh: spawned.fresh,
      history,
      sessionId,
    }
    this.bound.set(projectId, session)

    const known = index.chats.some((c) => c.id === sessionId)
    const next = known
      ? activateSession(index, sessionId)
      : addSession(index, { id: sessionId, title: UNTITLED_CHAT, createdAt: Date.now(), updatedAt: Date.now() })
    this.writeIndex(projectId, cwd, next)
    return session
  }

  private commitDraft(projectId: string, cwd: string, status: string): void {
    const draft = this.drafts.get(projectId)
    this.drafts.delete(projectId)
    if (!draft || status !== 'finished') return
    const applied = applyDraft(cwd, draft.changes())
    if (applied > 0) {
      this.emit(projectId, {
        type: 'status',
        text: applied === 1 ? '1 Entwurfsdatei übernommen.' : `${applied} Entwurfsdateien übernommen.`,
      })
    }
  }

  private rejectPendingAnswers(reason: string): void {
    for (const [id, pending] of this.pendingAnswers) {
      this.pendingAnswers.delete(id)
      pending.reject(new Error(reason))
    }
  }

  answerQuestion(id: string, text: string): { ok: boolean } {
    const pending = this.pendingAnswers.get(id)
    if (!pending) return { ok: false }
    this.pendingAnswers.delete(id)
    pending.resolve(text.trim() || '(keine Antwort)')
    return { ok: true }
  }

  private askUserTool(): SDKCustomTool {
    return {
      description: 'Frage den Menschen, wenn eine Entscheidung nötig ist. Warte auf die Antwort. Nicht raten.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
        },
        required: ['question'],
      },
      execute: async (args, ctx) => {
        if (this.orchestratorSessionId && ctx.sessionId && ctx.sessionId !== this.orchestratorSessionId) {
          return 'Unteragenten fragen den Menschen nicht. Berichte das Ergebnis an den Hauptagenten.'
        }
        const projectId = this.questionProject
        if (!projectId) return 'Kein offenes Projekt.'
        const question = typeof args.question === 'string' ? args.question : ''
        const options = Array.isArray(args.options) ? args.options.filter((item): item is string => typeof item === 'string') : []
        const id = randomUUID()
        this.emit(projectId, { type: 'question', id, text: question, options })
        return await new Promise<string>((resolve, reject) => {
          this.pendingAnswers.set(id, { resolve, reject })
        })
      },
    }
  }

  private async spawnAgent(
    projectId: string,
    cwd: string,
    resumeId: string | null
  ): Promise<{ agent: SDKAgent; store: JsonlLocalAgentStore; fresh: boolean }> {
    disableIncompatibleSdkNatives()
    const storeDir = join(cwd, '.sdk-store')
    mkdirSync(storeDir, { recursive: true })
    const store = new JsonlLocalAgentStore(storeDir)
    const kind = this.repo.getProject(projectId)?.kind === 'notebook' ? 'notebook' : 'research'
    const customTools = {
      ...toolsForKind(await this.ensureBridge(), kind),
      ask_user: this.askUserTool(),
    }
    const models = this.modelsCache ?? (await Cursor.models.list(this.authOpts()).catch(() => [] as SDKModel[]))
    this.modelsCache = models.length ? models : this.modelsCache
    const model = selectionFrom(this.getSettings(), models)
    const local = {
      cwd,
      store,
      customTools,
      settingSources: ['project' as const],
      autoReview: true,
      reportedWorkspacePath: '/',
      // Task-Kinder teilen den Entwurf, sobald fs gesetzt ist. subagentInherit
      // daneben lehnt das SDK ab ("local.fs cannot be combined with local.subagentInherit").
      onConnectionStateChange: (state: { state: 'connected' | 'reconnecting'; attempt?: number }) => {
        this.emit(projectId, {
          type: 'connection',
          state: state.state,
          attempt: state.state === 'reconnecting' ? state.attempt : undefined,
        })
      },
      fs: () => {
        const draft = createDraftFileSystem(cwd)
        this.drafts.set(projectId, draft)
        return draft.fs
      },
    }
    const base = {
      ...this.authOpts(),
      model,
      local,
      mode: 'agent' as const,
      ...(kind === 'research' ? { agents: researchAgents() } : {}),
    }

    if (resumeId) {
      try {
        const agent = await Agent.resume(resumeId, base)
        return { agent, store, fresh: false }
      } catch (err) {
        if (!(err instanceof AgentNotFoundError)) throw err
      }
    }
    const agent = await Agent.create({ ...base, name: `${kind}:${projectId.slice(0, 8)}` })
    return { agent, store, fresh: true }
  }

  private async ensureBridge(): Promise<Record<string, SDKCustomTool>> {
    if (this.customTools) return this.customTools
    await this.bridge.connect()
    const listed = await this.bridge.listAll()
    const tools: Record<string, SDKCustomTool> = {}
    for (const t of listed) {
      const name = t.name
      tools[name] = {
        description: t.description,
        inputSchema: t.parameters as Record<string, SDKJsonValue>,
        execute: async (args) => {
          const result = await this.bridge.call(name, args as Record<string, unknown>)
          const projectId = typeof (args as { project_id?: unknown }).project_id === 'string' ? (args as { project_id: string }).project_id : null
          if (projectId && !result.isError) {
            const follow = parseDocumentFollow(name, result.text)
            if (follow) {
              this.emit(projectId, {
                type: 'follow_doc',
                documentId: follow.documentId,
                start: follow.start,
                end: follow.end,
                capture: follow.capture,
              })
            }
          }
          return { content: [{ type: 'text' as const, text: result.text }], isError: result.isError }
        },
      }
    }
    this.customTools = tools
    return tools
  }
}
