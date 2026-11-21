import { useEffect, useState } from 'react'
import type { ContactEmailInfo, DataRootInfo, ServerInfo } from '../../../shared/types'
import type { AgentSkillInfo, AgentSkillKind } from '../../../shared/agent'
import { CURSOR_PERMISSIONS_JSON, CURSOR_RULE_MDC, cursorMcpJson } from '../../../shared/cursor-onboarding'
import { Badge, Button, Card, Icon, SectionTitle } from '../components/ui'
import CursorSettings from '../components/CursorSettings'

/** MCP-Verbindungsinfos + Demo-Seed. */
export default function SettingsView({ onSeeded }: { onSeeded: () => void }) {
  const [info, setInfo] = useState<ServerInfo | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [seedMsg, setSeedMsg] = useState<string | null>(null)

  useEffect(() => {
    void window.api.serverInfo().then(setInfo)
  }, [])

  const copy = (label: string, text: string) => {
    void navigator.clipboard.writeText(text)
    setCopied(label)
    setTimeout(() => setCopied(null), 2000)
  }

  if (!info) return null

  // Direkt aus ServerInfo — Electron-as-Node teilt die native ABI mit der App (Review-Finding)
  const claudeDesktopConfig = JSON.stringify(
    {
      mcpServers: {
        'research-overview': {
          command: info.stdio.command,
          args: info.stdio.args,
          env: info.stdio.env,
        },
      },
    },
    null,
    2
  )
  const cursorConfig = cursorMcpJson(info.httpUrl)

  return (
    <div className="h-full overflow-y-auto bg-desk">
      <div className="mx-auto max-w-3xl space-y-5 p-8">
      <div>
        <h1 className="text-[20px] font-bold tracking-[-0.015em] text-fg">Einstellungen</h1>
        <p className="mt-1 text-sm text-muted">
          Alltagsweg: Cursor-Konto und Modell hier, Research im Agent-Chat des Projekts. MCP-HTTP bleibt für Fremdclients
          (IDE, Goose, Claude Code).
        </p>
      </div>

      <CursorSettings />

      <AgentSkillsCard />

      <ContactEmailCard />

      <ZoteroCard />

      <DataRootCard />

      <Card className="p-5">
        <SectionTitle>Datenbank</SectionTitle>
        <CodeRow label="Pfad" value={info.dbPath} onCopy={copy} copied={copied} />
        <p className="mt-2 text-xs text-muted">
          SQLite mit append-only Audit-Trail (<span className="font-mono">event_log</span>) und FTS5-Volltextsuche — deine Daten bleiben
          lokal (local-first).
        </p>
      </Card>

      <McpIntegrationCard
        info={info}
        cursorConfig={cursorConfig}
        claudeDesktopConfig={claudeDesktopConfig}
        copied={copied}
        onCopy={copy}
      />

      <Card className="p-5">
        <SectionTitle>Demo</SectionTitle>
        <p className="mb-3 text-sm text-muted">
          Legt ein Demo-Projekt mit zwei Quellen, einem Claim und einer Berichtsversion an — zum Kennenlernen der Review-Oberfläche.
        </p>
        <Button
          variant="primary"
          icon="auto_awesome"
          onClick={async () => {
            await window.api.seedDemo()
            setSeedMsg('Demo-Projekt angelegt — siehe Sidebar.')
            onSeeded()
            setTimeout(() => setSeedMsg(null), 3000)
          }}
        >
          Demo-Projekt laden
        </Button>
        {seedMsg && <div className="mt-2 text-xs text-ok">{seedMsg}</div>}
      </Card>

      <div className="flex items-start gap-2 rounded-[10px] border border-warn-border bg-warn-bg p-4 text-xs leading-relaxed text-warn">
        <Icon name="info" className="icon-sm mt-0.5 shrink-0" />
        <p>
          <strong>Prinzip:</strong> Alles, was eine KI einträgt, ist eine <em>zu verifizierende Behauptung</em> — kein Fakt. Die App prüft
          Belege deterministisch (URL + wörtliches Zitat), eine geblindete Verify-Session kann semantisch prüfen, und die endgültige
          Freigabe bleibt immer bei dir.
        </p>
      </div>
      </div>
    </div>
  )
}

function ContactEmailCard() {
  const [info, setInfo] = useState<ContactEmailInfo | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    void window.api.getContactEmail().then((next) => {
      setInfo(next)
      setDraft(next.stored ?? '')
    })
  }, [])

  if (!info) return null

  const save = async () => {
    setBusy(true)
    setMsg(null)
    setErr(null)
    try {
      const res = await window.api.setContactEmail(draft)
      setInfo(res.info)
      setDraft(res.info.stored ?? '')
      if (!res.ok) {
        setErr(res.error)
        return
      }
      setMsg(res.info.stored ? 'Gespeichert.' : 'Leer — Fallback, bis du eine Adresse einträgst.')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="p-5">
      <SectionTitle>Kontakt-Mail</SectionTitle>
      <p className="mb-3 text-sm leading-relaxed text-muted">
        OpenAlex, Crossref, OpenAIRE und Unpaywall erwarten eine erreichbare Adresse (Höflichkeit, kein Konto). Sie
        geht nur an diese APIs, nicht in den Bericht.
      </p>
      <label className="mb-1 block font-mono text-[11px] uppercase tracking-[0.08em] text-muted" htmlFor="contact-email">
        E-Mail
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="contact-email"
          type="email"
          autoComplete="email"
          className="field min-w-[16rem] flex-1 font-mono text-sm"
          placeholder="name@domain.de"
          value={draft}
          disabled={busy || info.envLocked}
          onChange={(e) => {
            setDraft(e.target.value)
            setMsg(null)
            setErr(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void save()
            }
          }}
        />
        <Button disabled={busy || info.envLocked} onClick={() => void save()}>
          Speichern
        </Button>
      </div>
      {info.envLocked && (
        <p className="mt-2 text-xs text-muted">
          Wirksam ist <span className="font-mono">{info.value}</span> aus der Umgebung{' '}
          <span className="font-mono">ROP_CONTACT_EMAIL</span>. Die gespeicherte Adresse gilt, sobald die Umgebung weg ist.
        </p>
      )}
      {!info.envLocked && (
        <p className="mt-2 text-xs text-muted">
          Wirksam: <span className="font-mono">{info.value}</span>
          {info.source === 'default' ? ' (Standard, bitte ersetzen).' : '.'}
        </p>
      )}
      {err && <p className="mt-2 text-xs text-bad">{err}</p>}
      {msg && <p className="mt-2 text-xs text-ok">{msg}</p>}
    </Card>
  )
}

function DataRootCard() {
  const [root, setRoot] = useState<DataRootInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    void window.api.dataRootInfo().then(setRoot)
  }, [])

  if (!root) return null

  const pick = async () => {
    const dir = await window.api.pickDirectory('Datenordner für apROPos')
    if (!dir) return
    if (dir === root.root) return
    setBusy(true)
    setMsg(null)
    try {
      const cloud = root.cloudSynced || root.cloudPathDetected
      const existing = await window.api.setDataRoot({ toRoot: dir, mode: 'use-existing', cloudSynced: cloud })
      if (existing.ok) {
        setMsg('App startet neu …')
        return
      }
      const copied = await window.api.setDataRoot({ toRoot: dir, mode: 'copy', cloudSynced: cloud })
      if (!copied.ok) {
        setMsg(copied.error)
        return
      }
      setMsg('Daten übernommen — App startet neu …')
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="p-5">
      <SectionTitle>Datenordner und Sync</SectionTitle>
      <p className="mb-3 text-sm leading-relaxed text-muted">
        Alles, was du zum Weiterarbeiten brauchst (Datenbank, Projektordner), liegt in diesem Ordner. Du kannst einen Ordner in
        Dropbox, Google Drive for Desktop, iCloud oder lokal wählen — die App spricht kein Cloud-API, nur das Dateisystem.
        Nicht auf zwei Rechnern gleichzeitig öffnen. Erst die App beenden, Sync abwarten, dann auf dem anderen Rechner starten.
      </p>
      <p className="mb-1 font-mono text-[11px] uppercase tracking-[0.08em] text-muted">Ordner</p>
      <code className="block truncate bg-wash px-3 py-2 font-mono text-xs">{root.root}</code>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button icon="folder_open" disabled={busy || root.envOverride} onClick={() => void pick()}>
          Ordner wählen
        </Button>
        <label className="inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={root.cloudSynced}
            onChange={(e) => {
              void window.api.setDataCloudSynced(e.target.checked).then(setRoot)
            }}
          />
          Dieser Ordner wird synchronisiert
        </label>
      </div>
      {root.envOverride && (
        <p className="mt-2 text-xs text-muted">Der Ordner kommt aus der Umgebung <span className="font-mono">ROP_DATA_DIR</span>.</p>
      )}
      <p className="mt-2 text-xs text-muted">
        Journal: {root.journalMode === 'delete' ? 'DELETE (Cloud-sicher)' : 'WAL (lokal)'}.
        {root.lockHostname ? ` Geöffnet auf ${root.lockHostname}.` : ''}
      </p>
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
    </Card>
  )
}

function hooksConfig(scriptPath: string): string {
  const cmd = `node "${scriptPath}"`
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [{ matcher: 'WebFetch|WebSearch', hooks: [{ type: 'command', command: cmd }] }],
        PostToolUse: [
          { matcher: 'WebFetch|WebSearch', hooks: [{ type: 'command', command: cmd }] },
          { matcher: 'mcp__.*__(add_source|exclude_source|log_search|log_extraction)', hooks: [{ type: 'command', command: cmd }] },
        ],
        Stop: [{ hooks: [{ type: 'command', command: cmd }] }],
      },
    },
    null,
    2
  )
}

function ZoteroCard() {
  const [message, setMessage] = useState<string | null>(null)
  const [running, setRunning] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  const check = async () => {
    setBusy(true)
    try {
      const status = await window.api.zoteroStatus()
      setRunning(status.running)
      setMessage(status.message)
    } catch (err) {
      setRunning(false)
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <SectionTitle>Zotero</SectionTitle>
        {running == null ? null : running ? (
          <Badge tone="emerald" icon="check_circle">
            erreichbar
          </Badge>
        ) : (
          <Badge tone="red" icon="error">
            nicht erreichbar
          </Badge>
        )}
      </div>
      <p className="mb-3 text-sm leading-relaxed text-muted">
        Die App liest die lokale Bibliothek und legt übernommene Quellen dort ab. Zotero muss laufen, unter Erweitert die
        Verbindung für andere Programme erlauben. Better BibTeX hält die Citekeys für Penwright.
      </p>
      <Button disabled={busy} onClick={() => void check()}>
        Verbindung prüfen
      </Button>
      {message && <p className="mt-3 text-sm leading-relaxed text-muted">{message}</p>}
    </Card>
  )
}

function AgentSkillsCard() {
  const [skills, setSkills] = useState<AgentSkillInfo[]>([])
  const [activeKind, setActiveKind] = useState<AgentSkillKind>('research')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    void window.api.agentListSkills().then((list) => {
      setSkills(list)
      const first = list.find((s) => s.id === 'research') ?? list[0]
      if (first) setDraft(first.content)
    })
  }, [])

  const current = skills.find((s) => s.id === activeKind) ?? null
  const dirty = current !== null && draft !== current.content

  const selectKind = (kind: AgentSkillKind) => {
    setActiveKind(kind)
    setNotice(null)
    const found = skills.find((s) => s.id === kind)
    if (found) setDraft(found.content)
  }

  const save = async () => {
    if (!current) return
    setBusy(true)
    setNotice(null)
    try {
      const updated = await window.api.agentSaveSkill(current.id, draft)
      setSkills((cur) => cur.map((s) => (s.id === updated.id ? updated : s)))
      setDraft(updated.content)
      setNotice('Gespeichert — gilt ab dem nächsten neuen Chat und wurde in aktive Workspaces übernommen.')
    } finally {
      setBusy(false)
    }
  }

  const reset = async () => {
    if (!current) return
    setBusy(true)
    setNotice(null)
    try {
      const updated = await window.api.agentResetSkill(current.id)
      setSkills((cur) => cur.map((s) => (s.id === updated.id ? updated : s)))
      setDraft(updated.content)
      setNotice('Auf Standard zurückgesetzt.')
    } finally {
      setBusy(false)
    }
  }

  if (!current) return null

  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <SectionTitle>Agent-Skills</SectionTitle>
          <p className="text-xs leading-relaxed text-secondary">
            Diese Regeln fließen direkt ins Preamble neuer Chats ein und werden zusätzlich in jeden Projekt-Workspace geschrieben.
          </p>
        </div>
        <div className="inline-flex gap-0.5 rounded-[9px] bg-[#e9eaee] p-[3px]">
          {skills.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => selectKind(s.id)}
              className={`cursor-pointer rounded-[6px] px-3 py-1 text-xs transition-all ${
                activeKind === s.id
                  ? 'bg-bg font-semibold text-accent shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                  : 'font-medium text-secondary hover:text-fg'
              }`}
            >
              {s.id === 'research' ? 'Research-Skill' : 'Notebook-Skill'}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-xs text-muted">{current.description}</p>
        <Badge tone={current.customized ? 'sky' : 'slate'}>{current.customized ? 'Angepasst' : 'Standard'}</Badge>
      </div>

      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={14}
        spellCheck={false}
        className="field w-full resize-y font-mono text-xs leading-relaxed"
      />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" icon="save" disabled={busy || !dirty} onClick={() => void save()}>
          Speichern
        </Button>
        <Button icon="reset" disabled={busy || !current.customized} onClick={() => void reset()}>
          Auf Standard zurücksetzen
        </Button>
        {notice && <span className="text-xs font-medium text-ok">{notice}</span>}
      </div>
    </Card>
  )
}

type McpVariant = 'cursor' | 'allowlist' | 'rule' | 'claude-desktop' | 'claude-code'

function McpIntegrationCard({
  info,
  cursorConfig,
  claudeDesktopConfig,
  copied,
  onCopy,
}: {
  info: ServerInfo
  cursorConfig: string
  claudeDesktopConfig: string
  copied: string | null
  onCopy: (label: string, text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [variant, setVariant] = useState<McpVariant>('cursor')

  return (
    <Card className="overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-wash/60"
        aria-expanded={open}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-accent-soft text-accent">
            <Icon name="plug" className="!text-[16px]" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-fg">MCP-Anbindung (externe Clients)</span>
              {info.running ? (
                <Badge tone="emerald">läuft</Badge>
              ) : (
                <Badge tone="red">gestoppt</Badge>
              )}
            </div>
            <p className="text-xs text-muted">
              Optional für Cursor IDE, Claude Desktop oder Claude Code — für den eingebauten Chat nicht nötig.
            </p>
          </div>
        </div>
        <Icon name={open ? 'expand_less' : 'expand_more'} className="!text-[18px] text-muted" />
      </button>

      {open && (
        <div className="space-y-4 border-t border-hairline px-5 py-4">
          <div>
            <SectionTitle>Eingebauter MCP-Server (Streamable HTTP)</SectionTitle>
            <CodeRow label="Endpoint" value={info.httpUrl} onCopy={onCopy} copied={copied} />
            {info.running ? (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                Nur auf 127.0.0.1 erreichbar; mehrere Clients können gleichzeitig andocken. Werkzeuge greifen nur im{' '}
                <strong>Agent-Modus</strong>, nicht im Chat.
              </p>
            ) : (
              <div className="mt-3 rounded-[10px] border border-warn-border bg-warn-bg px-3.5 py-2.5 text-sm leading-relaxed text-warn">
                MCP läuft nicht. Die App muss gestartet sein (<code className="font-mono text-xs">npm start</code>).
              </div>
            )}
          </div>

          <div className="border-t border-hairline pt-4">
            <label htmlFor="mcp-variant-select" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">
              Variante auswählen
            </label>
            <select
              id="mcp-variant-select"
              value={variant}
              onChange={(e) => setVariant(e.target.value as McpVariant)}
              className="field mb-4 w-full text-sm"
            >
              <option value="cursor">Cursor IDE — mcp.json (Streamable HTTP, empfohlen)</option>
              <option value="allowlist">Cursor IDE — Allowlist (permissions.json)</option>
              <option value="rule">Cursor IDE — Rule / Arbeitsvertrag (transparent-research.mdc)</option>
              <option value="claude-desktop">Claude Desktop — stdio (claude_desktop_config.json)</option>
              {info.hookScriptPath && <option value="claude-code">Claude Code — Provenienz-Gate (Hooks)</option>}
            </select>

            {variant === 'cursor' && (
              <div>
                <p className="mb-2 text-sm text-secondary">
                  Nach <code className="font-mono text-xs">.cursor/mcp.json</code> (Projekt) oder{' '}
                  <code className="font-mono text-xs">~/.cursor/mcp.json</code> (global). Anschließend <strong>Agent-Modus</strong> öffnen und
                  mit einem <strong>benannten Modell</strong> arbeiten.
                </p>
                <pre className="codeblock">{cursorConfig}</pre>
                <div className="mt-2">
                  <Button icon="content_copy" onClick={() => onCopy('cursor', cursorConfig)}>
                    {copied === 'cursor' ? 'Kopiert ✓' : 'mcp.json kopieren'}
                  </Button>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  Kein <code className="font-mono">type</code>-Feld: Cursor erkennt Streamable HTTP am <code className="font-mono">url</code>
                  -Feld. Einstieg im Agent: <code className="font-mono">start_transparent_research</code>.
                </p>
              </div>
            )}

            {variant === 'allowlist' && (
              <div>
                <p className="mb-2 text-sm text-secondary">
                  Datei <code className="font-mono text-xs">.cursor/permissions.json</code>. Cursor Settings → Agents → Approvals:{' '}
                  <strong>Allowlist</strong> oder <strong>Auto-review</strong> — sonst fragt Cursor jeden Aufruf einzeln.
                </p>
                <pre className="codeblock">{CURSOR_PERMISSIONS_JSON}</pre>
                <div className="mt-2">
                  <Button icon="content_copy" onClick={() => onCopy('allowlist', CURSOR_PERMISSIONS_JSON)}>
                    {copied === 'allowlist' ? 'Kopiert ✓' : 'permissions.json kopieren'}
                  </Button>
                </div>
              </div>
            )}

            {variant === 'rule' && (
              <div>
                <p className="mb-2 text-sm text-secondary">
                  Arbeitsvertrag für Cursor: WebSearch darf entdecken, Berichtsquellen nur per{' '}
                  <code className="font-mono text-xs">fetch_source</code>. Datei:{' '}
                  <code className="font-mono text-xs">.cursor/rules/transparent-research.mdc</code>.
                </p>
                <pre className="codeblock max-h-64 overflow-auto">{CURSOR_RULE_MDC}</pre>
                <div className="mt-2">
                  <Button icon="content_copy" onClick={() => onCopy('rule', CURSOR_RULE_MDC)}>
                    {copied === 'rule' ? 'Kopiert ✓' : 'Rule kopieren'}
                  </Button>
                </div>
              </div>
            )}

            {variant === 'claude-desktop' && (
              <div>
                <p className="mb-2 text-sm text-secondary">
                  In <code className="font-mono text-xs">claude_desktop_config.json</code>. Der stdio-Server teilt sich die SQLite-Datenbank
                  mit dieser App (WAL).
                </p>
                <pre className="codeblock">{claudeDesktopConfig}</pre>
                <div className="mt-2">
                  <Button icon="content_copy" onClick={() => onCopy('config', claudeDesktopConfig)}>
                    {copied === 'config' ? 'Kopiert ✓' : 'Config kopieren'}
                  </Button>
                </div>
              </div>
            )}

            {variant === 'claude-code' && info.hookScriptPath && (
              <div>
                <p className="mb-2 text-sm text-secondary">
                  Nur für Claude Code. Hooks blockieren weitere Web-Recherche, bis die letzte Quelle dokumentiert ist. Snippet in{' '}
                  <code className="font-mono text-xs">.claude/settings.json</code>:
                </p>
                <pre className="codeblock">{hooksConfig(info.hookScriptPath)}</pre>
                <div className="mt-2">
                  <Button icon="content_copy" onClick={() => onCopy('hooks', hooksConfig(info.hookScriptPath!))}>
                    {copied === 'hooks' ? 'Kopiert ✓' : 'Hooks-Config kopieren'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}

function CodeRow({
  label,
  value,
  onCopy,
  copied,
}: {
  label: string
  value: string
  onCopy: (label: string, text: string) => void
  copied: string | null
}) {
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-[8px] border border-hairline bg-wash px-3 py-2 font-mono text-xs">{value}</code>
      <Button variant="ghost" icon={copied === label ? 'check' : 'content_copy'} onClick={() => onCopy(label, value)} title="Kopieren" />
    </div>
  )
}
