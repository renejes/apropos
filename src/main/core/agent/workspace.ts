import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'path'
import { defaultAgentRoot } from '../paths'
import { loadSkillContent } from './skills'

const workspaces = new Map<string, string>()

function seedSkill(dir: string, name: string, body: string): void {
  const targets = [join(dir, '.cursor', 'skills', name), join(dir, 'skills', name)]
  for (const skillDir of targets) {
    try {
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(join(skillDir, 'SKILL.md'), body, 'utf-8')
      return
    } catch {
      /* .cursor kann in Tests gesperrt sein — Fallback auf skills/ */
    }
  }
}

function seedNotebookDirs(dir: string): void {
  mkdirSync(join(dir, 'notes'), { recursive: true })
  mkdirSync(join(dir, 'artifacts'), { recursive: true })
  try {
    mkdirSync(join(dir, '.cursor', 'rules'), { recursive: true })
    writeFileSync(
      join(dir, '.cursor', 'sandbox.json'),
      JSON.stringify({ type: 'workspace', network: { default: 'deny' } }, null, 2),
      'utf-8'
    )
    writeFileSync(
      join(dir, '.cursor', 'rules', 'apropos-research.mdc'),
      `---
description: Vertrag für den Research-Agenten
alwaysApply: true
---

Du recherchierst nur über die Research-Werkzeuge.

- Zitate nie abtippen. Offsets oder Anker, keine erfundene DOI, kein \`human_signed\`.
- Du bist der Hauptagent und sprichst allein mit dem Menschen. Die Suche läuft über den Unteragenten teilfrage, einer je Teilfrage. Er erbt dein Modell. Er ruft ask_user nicht auf.
- Wenn du eine Entscheidung brauchst, ruf \`ask_user\` auf und warte. Rate nicht.
- Ohne adoptierten Brief wird nicht gesucht.
- Dateiwerkzeuge ändern nur den Arbeitsordner, und erst nach einem erfolgreichen Lauf. Die Forschungsdaten liegen in den Werkzeugen, nicht in Dateien.
`,
      'utf-8'
    )
  } catch {
    /* optional */
  }
}

export function projectWorkspace(projectId: string, root = defaultAgentRoot()): string {
  const dir = join(root, projectId)
  mkdirSync(join(dir, 'inbox'), { recursive: true })
  seedNotebookDirs(dir)
  seedSkill(dir, 'focused-research', loadSkillContent('research'))
  seedSkill(dir, 'notebook-sources', loadSkillContent('notebook'))
  workspaces.set(projectId, dir)
  return dir
}

/** Schreibt aktualisierte Skills in alle bereits bekannten Projekt-Workspaces. */
export function syncSkillsToRegisteredWorkspaces(): void {
  const research = loadSkillContent('research')
  const notebook = loadSkillContent('notebook')
  for (const dir of workspaces.values()) {
    if (!existsSync(dir)) continue
    seedSkill(dir, 'focused-research', research)
    seedSkill(dir, 'notebook-sources', notebook)
  }
}

export function registeredWorkspace(projectId: string): string | null {
  return workspaces.get(projectId) ?? null
}

export function listInboxFiles(projectId: string): string[] {
  const ws = registeredWorkspace(projectId) ?? projectWorkspace(projectId)
  const inbox = join(ws, 'inbox')
  if (!existsSync(inbox)) return []
  return readdirSync(inbox).filter((n) => !n.startsWith('.'))
}

/**
 * Löst einen Inbox-Dateinamen auf und weist Pfade außerhalb der Inbox ab.
 */
export function resolveInboxFile(workspace: string, filename: string): string {
  const inbox = resolve(join(workspace, 'inbox'))
  const cleaned = filename.replace(/\\/g, '/').split('/').filter(Boolean).pop()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Ungültiger Dateiname')
  }
  const target = resolve(join(inbox, cleaned))
  const rel = relative(inbox, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) {
    throw new Error('Pfad liegt außerhalb der Inbox')
  }
  return target
}

export function inboxDisplayName(absPath: string): string {
  return basename(absPath)
}

/** Entfernt den Agent-Workspace. Der Easy-Writing-Ordner auf der Platte bleibt. */
export function removeProjectWorkspace(projectId: string, root = defaultAgentRoot()): void {
  workspaces.delete(projectId)
  const dir = join(root, projectId)
  if (!existsSync(dir)) return
  rmSync(dir, { recursive: true, force: true })
}

/** Speicherschlüssel für add_source — muss z.string().url() erfüllen. */
export function localInboxUrl(filename: string): string {
  return `local://inbox/${encodeURIComponent(basename(filename))}`
}

/** Kollisionsfreier Dateiname in einem Inbox-Ordner. */
export function uniqueInboxName(dir: string, original: string): string {
  const name = basename(original)
  if (!existsSync(join(dir, name))) return name
  const ext = extname(name)
  const stem = basename(name, ext)
  let i = 2
  while (existsSync(join(dir, `${stem}-${i}${ext}`))) i += 1
  return `${stem}-${i}${ext}`
}
