import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type {
  AgentChatEvent,
  AgentMention,
  AgentMentionable,
  AgentMode,
  AgentSessionMeta,
  AgentSessionResult,
  AgentSessionsSnapshot,
  AgentSettings,
} from '../../../shared/agent'
import { activitySummaryLine, formatUsageLine, groupChatActivity, reduceChatEvents, shortToolName, type DisplayChatItem } from '../../../shared/agentStream'
import { Badge, Button, Icon } from '../components/ui'
import ChatMarkdown from '../components/ChatMarkdown'
import { ModelPicker, useCursorAccount } from '../components/CursorSettings'

const NOTEBOOK_STARTERS = [
  {
    id: 'ask',
    label: 'Quellen zusammenfassen',
    text: 'Lies den Korpus mit list_corpus und search_documents. Fasse zusammen, was in den Quellen steht. Keine Fakten aus dem Gedächtnis.',
  },
  {
    id: 'slides',
    label: 'Als HTML aufbereiten',
    text: 'Erstelle aus den Quellen eine kurze HTML-Präsentation unter artifacts/slides.html. Eigenständig, kein CDN. Zitate nur aus read_document.',
  },
] as const

const STARTERS = [
  {
    id: 'start',
    label: 'Research starten',
    text: 'Lies die Aufgabenstellung, die ich als Nächstes schicke. Kläre mit ask_user, was noch fehlt (Umfang, Adressat, was recherchiert wird, Tabus). Schreib dann draft_research_brief. Suche nicht und starte keinen Task, bis ich den Plan im Tab Plan bestätigt habe.',
  },
  {
    id: 'report',
    label: 'Bericht erstellen',
    text: 'Lege für jede übernommene Quelle mit Volltext set_source_synthesis an: Zusammenfassung zur Forschungsfrage und Zitate nur als Anker im gespeicherten Text. Ohne Volltext keine Synthese. Der Bericht entsteht aus diesen Zusammenfassungen und Zitaten. add_report_version nur aus human_signed und nur mit diesen Zitaten. Offene Ordner nicht zitieren.',
  },
] as const

const MAX_ATTACH = 8
const STALL_AFTER_SEC = 45

function sessionTitle(title: string): string {
  const t = title.trim()
  return t || 'Neuer Chat'
}

function mentionQueryOf(draft: string): string | null {
  const m = draft.match(/@([^\s]*)$/)
  return m ? (m[1] ?? '') : null
}

const EMPTY_SESSIONS: AgentSessionsSnapshot = { activeId: null, open: [], all: [] }

export default function AgentChat({
  projectId,
  onRunEnd,
  onCorpusChange,
  onFollowDoc,
  variant = 'research',
  onSaveNote,
}: {
  projectId: string
  onRunEnd: () => void
  onCorpusChange?: () => void
  onFollowDoc?: (follow: { documentId: string; start: number; end: number; capture: boolean }) => void
  variant?: 'research' | 'notebook'
  onSaveNote?: (text: string) => void
}) {
  const { auth, models, settings, saveSettings, loginBrowser } = useCursorAccount()
  const [pendingQuestion, setPendingQuestion] = useState<{ id: string; text: string; options: string[] } | null>(null)
  const [answerDraft, setAnswerDraft] = useState('')
  const [connectionNote, setConnectionNote] = useState<string | null>(null)
  const [events, setEvents] = useState<AgentChatEvent[]>([])
  const [draft, setDraft] = useState('')
  const [pendingFiles, setPendingFiles] = useState<string[]>([])
  const [pendingMentions, setPendingMentions] = useState<AgentMention[]>([])
  const [running, setRunning] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [mode, setMode] = useState<AgentMode>('agent')
  const [sessions, setSessions] = useState<AgentSessionsSnapshot>(EMPTY_SESSIONS)
  const [usageLine, setUsageLine] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [mentionables, setMentionables] = useState<AgentMentionable[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [quietSec, setQuietSec] = useState(0)
  const [autoFollow, setAutoFollow] = useState(true)
  const [pendingFollow, setPendingFollow] = useState<{ documentId: string; start: number; end: number; capture: boolean } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const menuRoot = useRef<HTMLDivElement>(null)
  const historyRoot = useRef<HTMLDivElement>(null)
  const activeIdRef = useRef<string | null>(null)
  const autoFollowRef = useRef(true)
  const lastActivityAt = useRef(Date.now())

  useEffect(() => {
    autoFollowRef.current = autoFollow
  }, [autoFollow])

  const bumpActivity = () => {
    lastActivityAt.current = Date.now()
    setQuietSec(0)
  }

  const applySession = (res: AgentSessionResult) => {
    setSessions(res.sessions)
    setEvents(res.history)
    activeIdRef.current = res.sessions.activeId
    if (!res.ok && res.error) setSendError(res.error)
    else setSendError(null)
  }

  useEffect(() => {
    activeIdRef.current = sessions.activeId
  }, [sessions.activeId])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [history, state, sessionRes] = await Promise.all([
        window.api.agentHistory(projectId),
        window.api.agentRunState(projectId),
        window.api.agentSessions(projectId),
      ])
      if (cancelled) return
      setEvents(history)
      setRunning(state.running)
      setSessions(sessionRes.sessions)
      activeIdRef.current = sessionRes.sessions.activeId
      setDraft('')
      setPendingFiles([])
      setPendingMentions([])
      setPendingFollow(null)
      setUsageLine('')
      setSendError(null)
    })()
    return () => {
      cancelled = true
    }
  }, [projectId])

  useEffect(() => {
    const off = window.api.onAgentEvent((payload) => {
      if (payload.projectId !== projectId) return
      if (payload.sessionId && activeIdRef.current && payload.sessionId !== activeIdRef.current) return
      bumpActivity()
      if (payload.event.type === 'usage') {
        setUsageLine(formatUsageLine(payload.event))
        return
      }
      if (payload.event.type === 'question') {
        setPendingQuestion({ id: payload.event.id, text: payload.event.text, options: payload.event.options ?? [] })
        return
      }
      if (payload.event.type === 'connection') {
        setConnectionNote(
          payload.event.state === 'reconnecting'
            ? `Verbindung weg. Neuverbinden (${payload.event.attempt ?? 1})…`
            : null
        )
        return
      }
      if (payload.event.type === 'follow_doc') {
        onCorpusChange?.()
        if (autoFollowRef.current) {
          onFollowDoc?.(payload.event)
          setPendingFollow(null)
        } else {
          setPendingFollow(payload.event)
        }
        return
      }
      setEvents((cur) => [...cur, payload.event])
      if (payload.event.type === 'run_end') {
        setRunning(false)
        onRunEnd()
        void window.api.agentSessions(projectId).then((res) => setSessions(res.sessions))
      }
    })
    return off
  }, [projectId, onRunEnd, onFollowDoc, onCorpusChange])

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [events, running, elapsedSec])

  useEffect(() => {
    if (!running) {
      setElapsedSec(0)
      setQuietSec(0)
      return
    }
    bumpActivity()
    const started = Date.now()
    const t = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000))
      setQuietSec(Math.floor((Date.now() - lastActivityAt.current) / 1000))
    }, 500)
    return () => window.clearInterval(t)
  }, [running])

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (menuRoot.current && !menuRoot.current.contains(t)) setMenuOpen(false)
      if (historyRoot.current && !historyRoot.current.contains(t)) setHistoryOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const mentionQuery = mentionQueryOf(draft)
  const mentionHits = useMemo(() => {
    if (mentionQuery === null) return []
    const q = mentionQuery.toLowerCase()
    return mentionables
      .filter((m) => m.label.toLowerCase().includes(q) || (m.hint ?? '').toLowerCase().includes(q))
      .slice(0, 12)
  }, [mentionQuery, mentionables])

  useEffect(() => {
    setMentionIndex(0)
  }, [mentionQuery])

  useEffect(() => {
    if (mentionQuery === null) return
    let cancelled = false
    void window.api.agentMentionables(projectId).then((list) => {
      if (!cancelled) setMentionables(list)
    })
    return () => {
      cancelled = true
    }
  }, [mentionQuery, projectId])

  const items = useMemo(() => groupChatActivity(reduceChatEvents(events)), [events])
  const lastAssistantIdx = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it?.kind === 'assistant' && it.text) return i
    }
    return -1
  }, [items])
  const hasAssistantText = items.some((i) => i.kind === 'assistant' && i.text)
  const hasLiveActivity = running && items[items.length - 1]?.kind === 'activity'
  const stalling = running && quietSec >= STALL_AFTER_SEC
  const signedIn = !!auth?.signedIn
  const expired = !!auth?.expired
  const canSend = signedIn && !expired && !running && (!!draft.trim() || pendingFiles.length > 0 || pendingMentions.length > 0)

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim()
      if ((!trimmed && pendingFiles.length === 0 && pendingMentions.length === 0) || running) return
      if (!auth?.signedIn || auth.expired) {
        setSendError(auth?.expired ? 'Cursor-Anmeldung abgelaufen. Bitte neu anmelden.' : 'Bitte zuerst unter Einstellungen bei Cursor anmelden.')
        return
      }
      setSendError(null)
      setDraft('')
      const attached = pendingFiles
      const mentions = pendingMentions
      setPendingFiles([])
      setPendingMentions([])
      setRunning(true)
      bumpActivity()
      const result = await window.api.agentSend(projectId, {
        text: trimmed,
        attached,
        mentions,
        mode,
        yolo: settings?.yolo,
      })
      if (!result.ok && result.error) setSendError(result.error)
      if (!result.ok) setRunning(false)
      const snap = await window.api.agentSessions(projectId)
      setSessions(snap.sessions)
    },
    [auth?.expired, auth?.signedIn, mode, pendingFiles, pendingMentions, projectId, running, settings?.yolo]
  )

  const summarize = useCallback(async () => {
    if (running || items.length === 0) return
    setSendError(null)
    setRunning(true)
    bumpActivity()
    const result = await window.api.agentSummarize(projectId)
    if (!result.ok && result.error) setSendError(result.error)
    if (!result.ok) setRunning(false)
  }, [items.length, projectId, running])

  const attach = async () => {
    const names = await window.api.agentAttach(projectId)
    if (!names.length) return
    setPendingFiles((cur) => [...new Set([...cur, ...names])].slice(0, MAX_ATTACH))
    onCorpusChange?.()
  }

  const pickMention = (hit: AgentMentionable) => {
    setDraft((d) => d.replace(/@[^\s]*$/, ''))
    setPendingMentions((cur) => (cur.some((m) => m.kind === hit.kind && m.id === hit.id) ? cur : [...cur, { kind: hit.kind, id: hit.id, label: hit.label }]))
  }

  const onComposerKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery !== null && mentionHits.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIndex((i) => (i + 1) % mentionHits.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIndex((i) => (i - 1 + mentionHits.length) % mentionHits.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const hit = mentionHits[mentionIndex] ?? mentionHits[0]
        if (hit) pickMention(hit)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setDraft((d) => d.replace(/@[^\s]*$/, ''))
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send(draft)
    }
  }

  const yoloOn = settings?.yolo === true
  const modeLabel = mode === 'plan' ? 'Plan' : yoloOn ? 'YOLO' : 'Agent'
  const starters = variant === 'notebook' ? NOTEBOOK_STARTERS : STARTERS

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex items-center gap-1.5 border-b border-line bg-sidebar/70 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">Agent</span>
        {signedIn && !expired ? (
          <Badge tone="emerald">Cursor</Badge>
        ) : (
          <Badge tone="amber">{expired ? 'abgelaufen' : 'nicht angemeldet'}</Badge>
        )}
        {yoloOn && <Badge tone="amber">YOLO</Badge>}
        <span className="ml-auto" />
        {signedIn && !expired && (
          <>
            {onFollowDoc && (
              <button
                type="button"
                onClick={() => setAutoFollow((v) => !v)}
                title={
                  autoFollow
                    ? 'Mitlesen AN — öffnet Dokumente automatisch rechts, wenn der Agent liest'
                    : 'Mitlesen AUS — Tab bleibt stabil; gelesene Dokumente erscheinen als Hinweis'
                }
                className={`inline-flex cursor-pointer items-center gap-1 rounded-[7px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                  autoFollow
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-transparent text-muted hover:border-line hover:bg-bg hover:text-fg'
                }`}
              >
                <Icon name={autoFollow ? 'visibility' : 'visibility_off'} className="!text-[13px]" />
                Mitlesen
              </button>
            )}
            <Button
              type="button"
              variant="ghost"
              icon="compress"
              title="Kontext komprimieren (agent.summarize — schafft Platz bei langen Recherchen)"
              disabled={running || items.length === 0}
              onClick={() => void summarize()}
            />
            <div className="relative" ref={historyRoot}>
              <Button
                type="button"
                variant="ghost"
                icon="history"
                title="Chat-Verlauf"
                disabled={running}
                onClick={() => {
                  setHistoryOpen((v) => !v)
                  setMenuOpen(false)
                }}
              />
              {historyOpen && (
                <div className="absolute top-full right-0 z-20 mt-1.5 max-h-72 w-64 overflow-y-auto rounded-[12px] border border-hairline bg-bg p-1.5 shadow-xl">
                  {sessions.all.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-muted">Noch keine Chats.</p>
                  ) : (
                    sessions.all.map((s) => (
                      <HistoryRow
                        key={s.id}
                        session={s}
                        active={s.id === sessions.activeId}
                        disabled={running}
                        onPick={() => {
                          setHistoryOpen(false)
                          void window.api.agentSwitchSession(projectId, s.id).then(applySession)
                        }}
                        onDelete={() => {
                          void window.api.agentDeleteSession(projectId, s.id).then(applySession)
                        }}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              icon="add"
              title="Neuer Chat"
              disabled={running}
              onClick={() => void window.api.agentNewSession(projectId).then(applySession)}
            />
          </>
        )}
      </div>

      {!signedIn || expired ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-8 text-sm text-muted">
          <p className="mb-3">
            {expired
              ? 'Die Cursor-Anmeldung ist abgelaufen. Bitte erneut anmelden, damit der Agent weiterlaufen kann.'
              : 'Melde dich mit deinem Cursor-Konto an — der Browser öffnet cursor.com. Danach läuft der Agent hier im Fenster, ohne zweite IDE.'}
          </p>
          <Button variant="primary" icon="login" onClick={() => void loginBrowser()}>
            Mit Cursor anmelden
          </Button>
          {sendError && <p className="mt-3 text-xs text-bad">{sendError}</p>}
        </div>
      ) : (
        <>
          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {items.length === 0 && (
              <div className="px-2 py-8 text-sm text-muted">
                <p className="mb-3">
                  {variant === 'notebook'
                    ? 'Frag den Agenten zu den Quellen links. Unter jeder Antwort: „Als Notiz speichern“ — dann kannst du sie in der Mitte bearbeiten. Mit @ hängst du Dateien an.'
                    : 'Chat mit dem Research-Agenten. Er schreibt nur über die Provenienz-Werkzeuge; Sign-off bleibt rechts bei dir. Mit @ hängst du Quellen, Inbox-Dateien oder Teilfragen an.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {starters.map((s) => (
                    <Button key={s.id} onClick={() => void send(s.text)}>
                      {s.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-2">
              {items.map((item, i) => (
                <ChatBubble
                  key={`${sessions.activeId ?? 'chat'}:${i}`}
                  item={item}
                  busy={running && i === items.length - 1}
                  elapsedSec={elapsedSec}
                  onSaveNote={
                    variant === 'notebook' &&
                    item.kind === 'assistant' &&
                    item.text &&
                    onSaveNote &&
                    !(running && i === lastAssistantIdx)
                      ? () => onSaveNote(item.text)
                      : undefined
                  }
                />
              ))}
              {running && !hasAssistantText && !hasLiveActivity && (
                <p className="text-xs text-muted">Arbeitet{elapsedSec > 0 ? ` · ${elapsedSec}s` : '…'}</p>
              )}
              {stalling && <p className="text-xs text-warn">Keine neue Ausgabe seit {quietSec}s — der Lauf läuft noch.</p>}
            </div>
          </div>

          {sendError && <div className="px-3 pb-1 text-xs text-bad">{sendError}</div>}

          {pendingFollow && onFollowDoc && (
            <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-[9px] border border-accent-border bg-accent-soft px-3 py-1.5 text-xs text-accent">
              <span className="truncate font-medium">Agent hat ein Dokument gelesen</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  className="cursor-pointer font-semibold underline underline-offset-2 hover:text-accent-hover"
                  onClick={() => {
                    onFollowDoc(pendingFollow)
                    setPendingFollow(null)
                  }}
                >
                  Jetzt öffnen
                </button>
                <button
                  type="button"
                  className="cursor-pointer opacity-70 hover:opacity-100"
                  aria-label="Hinweis ausblenden"
                  onClick={() => setPendingFollow(null)}
                >
                  ×
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-line p-3">
            {(pendingFiles.length > 0 || pendingMentions.length > 0) && (
              <ul className="mb-2 flex flex-wrap gap-1">
                {pendingFiles.map((f) => (
                  <li key={`file:${f}`}>
                    <Chip label={f} icon="attach_file" onRemove={() => setPendingFiles((cur) => cur.filter((x) => x !== f))} />
                  </li>
                ))}
                {pendingMentions.map((m) => (
                  <li key={`${m.kind}:${m.id}`}>
                    <Chip
                      label={`@${m.label}`}
                      icon={m.kind === 'inbox' ? 'folder' : m.kind === 'question' ? 'help' : 'link'}
                      onRemove={() => setPendingMentions((cur) => cur.filter((x) => !(x.kind === m.kind && x.id === m.id)))}
                    />
                  </li>
                ))}
              </ul>
            )}
            {mentionQuery !== null && (
              <ul className="mb-2 max-h-40 overflow-y-auto rounded-[10px] border border-hairline bg-bg p-1 shadow-lg" role="listbox">
                {mentionHits.length === 0 ? (
                  <li className="px-3 py-1.5 text-xs text-muted">Keine Treffer.</li>
                ) : (
                  mentionHits.map((hit, i) => (
                    <li key={`${hit.kind}:${hit.id}`}>
                      <button
                        type="button"
                        className={`flex w-full cursor-pointer flex-col rounded-[7px] px-3 py-1.5 text-left text-xs transition-colors ${
                          i === mentionIndex ? 'bg-accent-soft font-semibold text-accent' : 'hover:bg-wash'
                        }`}
                        onClick={() => pickMention(hit)}
                      >
                        <span>@{hit.label}</span>
                        {hit.hint && <span className="truncate opacity-70">{hit.hint}</span>}
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
            {connectionNote && <p className="mb-2 text-xs text-warn">{connectionNote}</p>}
            {pendingQuestion && (
              <div className="mb-2 rounded-[10px] border border-accent-border bg-accent-soft px-3 py-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-accent">Der Agent fragt</p>
                <p className="mt-1 text-sm">{pendingQuestion.text}</p>
                {pendingQuestion.options.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {pendingQuestion.options.map((option) => (
                      <button
                        key={option}
                        type="button"
                        className="rounded-[8px] border border-accent-border bg-bg px-2 py-1 text-xs"
                        onClick={() => {
                          const id = pendingQuestion.id
                          setPendingQuestion(null)
                          void window.api.agentAnswer(id, option)
                        }}
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex gap-2">
                  <input
                    value={answerDraft}
                    onChange={(e) => setAnswerDraft(e.target.value)}
                    placeholder="Deine Antwort"
                    className="field min-w-0 flex-1 text-sm"
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || !answerDraft.trim()) return
                      const id = pendingQuestion.id
                      const text = answerDraft.trim()
                      setPendingQuestion(null)
                      setAnswerDraft('')
                      void window.api.agentAnswer(id, text)
                    }}
                  />
                  <Button
                    onClick={() => {
                      if (!answerDraft.trim()) return
                      const id = pendingQuestion.id
                      const text = answerDraft.trim()
                      setPendingQuestion(null)
                      setAnswerDraft('')
                      void window.api.agentAnswer(id, text)
                    }}
                  >
                    Antworten
                  </Button>
                </div>
              </div>
            )}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onComposerKey}
              rows={3}
              placeholder={
                signedIn
                  ? variant === 'notebook'
                    ? 'Frage zu den Quellen…  @ für Dateien'
                    : 'Nachricht an den Research-Agenten…  @ für Quellen'
                  : 'Zuerst mit Cursor anmelden'
              }
              disabled={!signedIn || running}
              className="field min-h-[4.5rem] w-full resize-none text-sm leading-relaxed"
            />
            <div className="mt-2 flex items-end gap-2">
              <div className="relative" ref={menuRoot}>
                <Button
                  type="button"
                  variant="ghost"
                  title="Modus und Modell"
                  onClick={() => {
                    setMenuOpen((v) => !v)
                    setHistoryOpen(false)
                  }}
                >
                  {modeLabel} ▾
                </Button>
                {menuOpen && settings && (
                  <div className="absolute bottom-full left-0 z-20 mb-1.5 w-72 rounded-[12px] border border-hairline bg-bg p-3.5 shadow-xl">
                    <label className="mb-3 block text-xs text-muted">
                      Modus
                      <select
                        value={mode}
                        onChange={(e) => setMode(e.target.value === 'plan' ? 'plan' : 'agent')}
                        className="field mt-1 w-full text-sm"
                      >
                        <option value="agent">Agent — Tools ausführen</option>
                        <option value="plan">Plan — erst nachdenken</option>
                      </select>
                    </label>
                    <label className="mb-3 flex items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={yoloOn}
                        onChange={(e) => {
                          if (!settings) return
                          void saveSettings({ ...settings, yolo: e.target.checked })
                        }}
                      />
                      <span>
                        <span className="text-fg">YOLO — nach dem Briefing ohne Nachfragen</span>
                        <span className="mt-0.5 block text-muted">
                          Research: Intake bleibt, danach Suche aus dem Brief. Notebook: antworten, Speichern nur per Button.
                        </span>
                      </span>
                    </label>
                    <ModelPicker models={models} settings={settings} onChange={(next: AgentSettings) => void saveSettings(next)} />
                    {usageLine && <p className="mt-2 font-mono text-xs text-muted">{usageLine}</p>}
                  </div>
                )}
              </div>
              <Button type="button" variant="ghost" icon="attach_file" title="PDF oder Text als Quelle in den Korpus" onClick={() => void attach()} />
              {usageLine && (
                <span className="truncate font-mono text-[11px] text-muted" title="Token-Verbrauch des letzten Turns">
                  {usageLine}
                </span>
              )}
              <span className="flex-1" />
              {running ? (
                <Button type="button" variant="danger" icon="stop" onClick={() => void window.api.agentCancel(projectId)}>
                  Stopp
                </Button>
              ) : (
                <Button type="button" variant="primary" icon="send" disabled={!canSend} onClick={() => void send(draft)}>
                  Senden
                </Button>
              )}
            </div>
          </div>

          {sessions.open.length > 0 && (
            <nav className="flex shrink-0 gap-1 overflow-x-auto border-t border-line bg-sidebar px-2 py-1.5" aria-label="Offene Chats">
              {sessions.open.map((s) => (
                <div
                  key={s.id}
                  className={`flex max-w-[10rem] items-center rounded-[7px] border transition-colors ${
                    s.id === sessions.activeId
                      ? 'border-accent-border bg-accent-soft font-semibold text-accent'
                      : 'border-transparent text-secondary hover:border-line hover:bg-bg hover:text-fg'
                  }`}
                >
                  <button
                    type="button"
                    className="cursor-pointer truncate px-2 py-1 text-xs"
                    title={sessionTitle(s.title)}
                    disabled={running}
                    onClick={() => void window.api.agentSwitchSession(projectId, s.id).then(applySession)}
                  >
                    {sessionTitle(s.title)}
                  </button>
                  {sessions.open.length > 1 && (
                    <button
                      type="button"
                      className="cursor-pointer px-1 opacity-60 hover:opacity-100"
                      title="Tab schließen"
                      disabled={running && s.id === sessions.activeId}
                      onClick={() => void window.api.agentCloseTab(projectId, s.id).then(applySession)}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </nav>
          )}
        </>
      )}
    </div>
  )
}

function Chip({ label, icon, onRemove }: { label: string; icon: string; onRemove: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-accent-border bg-accent-soft py-0.5 pr-1.5 pl-2.5 text-xs font-medium text-accent">
      <Icon name={icon} className="!text-[13px]" />
      <span className="truncate">{label}</span>
      <button type="button" className="cursor-pointer px-0.5 opacity-70 hover:opacity-100" aria-label="Entfernen" onClick={onRemove}>
        ×
      </button>
    </span>
  )
}

function HistoryRow({
  session,
  active,
  disabled,
  onPick,
  onDelete,
}: {
  session: AgentSessionMeta
  active: boolean
  disabled: boolean
  onPick: () => void
  onDelete: () => void
}) {
  return (
    <div className={`flex items-center gap-1 rounded-[7px] px-1 transition-colors ${active ? 'bg-accent-soft font-semibold text-accent' : 'hover:bg-wash'}`}>
      <button type="button" className="min-w-0 flex-1 cursor-pointer truncate px-2 py-1.5 text-left text-xs" disabled={disabled} onClick={onPick}>
        {sessionTitle(session.title)}
      </button>
      <button type="button" className="cursor-pointer px-2 text-muted hover:text-bad" title="Chat löschen" disabled={disabled} onClick={onDelete}>
        ×
      </button>
    </div>
  )
}

function ChatBubble({
  item,
  busy,
  elapsedSec,
  onSaveNote,
}: {
  item: DisplayChatItem
  busy: boolean
  elapsedSec: number
  onSaveNote?: () => void
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="ml-8 rounded-[12px] border border-accent-border bg-accent-soft px-3.5 py-2.5 text-sm text-fg">
          <ChatMarkdown text={item.text} />
        </div>
      )
    case 'assistant':
      return item.text ? (
        <div
          className={`mr-4 rounded-[12px] border bg-bg px-3.5 py-2.5 text-sm shadow-[0_1px_4px_rgba(24,24,27,0.03)] ${
            item.streaming ? 'border-accent-border' : 'border-hairline'
          }`}
        >
          <ChatMarkdown text={item.text} />
          {item.streaming && <span className="mt-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
          {onSaveNote && !item.streaming && (
            <div className="mt-2">
              <Button variant="default" icon="edit_note" onClick={onSaveNote}>
                Als Notiz speichern
              </Button>
            </div>
          )}
        </div>
      ) : null
    case 'activity':
      return (
        <details className="rounded-[10px] border border-hairline bg-sidebar px-3 py-1.5 text-xs text-muted">
          <summary className="cursor-pointer select-none font-mono">
            {activitySummaryLine(item, { live: busy, elapsedSec: busy ? elapsedSec : undefined })}
          </summary>
          {item.tools.length > 0 && (
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
              {item.tools.map((t) => (
                <li key={t.callId} className="flex items-center gap-2 font-mono">
                  <span className={t.status === 'running' ? 'text-warn' : t.status === 'error' ? 'text-bad' : 'text-muted'}>
                    {t.status === 'running' ? '·' : t.status === 'error' ? '×' : '·'}
                  </span>
                  <span>{shortToolName(t.name)}</span>
                  <span className="text-muted">
                    {t.status === 'running' ? 'läuft' : t.status === 'error' ? 'Fehler' : 'fertig'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {item.thinking && (
            <p className="mt-1">
              <ChatMarkdown text={item.thinking} />
            </p>
          )}
          {item.statuses.map((s, i) => (
            <p key={i} className="mt-0.5">
              {s}
            </p>
          ))}
        </details>
      )
    case 'summary':
      return (
        <p className={`text-xs ${item.phase === 'error' ? 'text-bad' : 'text-muted'}`}>
          {item.phase === 'completed'
            ? item.fallback
              ? 'Kontext gekürzt (Fallback-Kopie)'
              : 'Kontext zusammengefasst'
            : item.phase === 'error'
              ? 'Kontext-Zusammenfassung fehlgeschlagen (Verlauf unverändert)'
              : 'Kontext wird zusammengefasst…'}
        </p>
      )
    case 'request':
      return <p className="rounded-[10px] border border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn">{item.text}</p>
    case 'run_end':
      if (item.status === 'finished') return null
      return (
        <p className={`text-xs ${item.status === 'cancelled' ? 'text-muted' : 'text-bad'}`}>
          {item.status === 'cancelled' ? 'Lauf abgebrochen.' : item.error ?? 'Lauf fehlgeschlagen.'}
        </p>
      )
    default: {
      const _never: never = item
      return _never
    }
  }
}
