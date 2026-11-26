import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { z } from 'zod'
import type { Repo } from '../repo'
import { projectWorkspace, registeredWorkspace } from '../agent/workspace'
import { ServiceError } from './research'

export const NOTES_FILE = 'NOTES.md'
export const MAX_NOTES_CHARS = 80_000
export const MAX_APPEND_CHARS = 8_000

export const NOTES_DISCLAIMER =
  'Kein Beleg und kein Bericht. Querverweise, Sackgassen, nächste Vermutung. Bericht und BibTeX ignorieren diese Datei.'

const NOTES_STARTER = `# Arbeitsnotizen\n\n${NOTES_DISCLAIMER}\n`

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, input: unknown, code: string): z.infer<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    throw new ServiceError(code, `Eingabe ungültig — ${detail}`, 'Korrigiere GENAU die oben genannten Felder und rufe dasselbe Werkzeug erneut auf.')
  }
  return parsed.data
}

function assertProject(repo: Repo, projectId: string) {
  const project = repo.getProject(projectId)
  if (!project) {
    throw new ServiceError(
      'project_not_found',
      `Projekt ${projectId} existiert nicht.`,
      'Rufe list_projects auf und verwende eine der dort genannten project_id. Erfinde keine ID.'
    )
  }
  return project
}

function assertResearchNotes(repo: Repo, projectId: string) {
  const project = assertProject(repo, projectId)
  if (project.kind !== 'research') {
    throw new ServiceError(
      'notes_not_research',
      'Arbeitsnotizen gibt es nur in Research-Projekten.',
      'Nimm die project_id eines Research-Projekts. Im Notebook: save_note für gegroundete Notizen.'
    )
  }
  return project
}

function workspaceFor(projectId: string): string {
  return registeredWorkspace(projectId) ?? projectWorkspace(projectId)
}

const SUB_QUESTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function notesFilePath(projectId: string): string {
  return join(workspaceFor(projectId), NOTES_FILE)
}

export function laneNotesFilePath(projectId: string, subQuestionId: string): string {
  return join(workspaceFor(projectId), 'notes', `${subQuestionId}.md`)
}

function readFileOrEmpty(path: string): string {
  if (!existsSync(path)) return ''
  return readFileSync(path, 'utf-8')
}

function writeNotesFile(path: string, markdown: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, markdown.endsWith('\n') ? markdown : `${markdown}\n`, 'utf-8')
}

function actorLane(actor: string): 'Mensch' | 'KI' {
  return actor.startsWith('human') ? 'Mensch' : 'KI'
}

function stamp(now = new Date()): string {
  return now.toISOString().slice(0, 16).replace('T', ' ')
}

export const readNotesSchema = z.object({
  project_id: z.string().min(1),
  sub_question_id: z.string().min(1).optional().nullable(),
})

export const appendNotesSchema = z.object({
  project_id: z.string().min(1),
  sub_question_id: z
    .string()
    .min(1)
    .optional()
    .nullable()
    .describe('Teilfrage, deren Untertab die Notiz zeigt. Weglassen = Pad ohne Teilfrage (NOTES.md).'),
  text: z
    .string()
    .min(8)
    .max(MAX_APPEND_CHARS)
    .describe('Neuer Eintrag. Kein Beleg, kein Zitat für den Bericht. Querverweise, Sackgassen, nächste Vermutung.'),
})

export const writeNotesSchema = z.object({
  project_id: z.string().min(1),
  sub_question_id: z.string().min(1).optional().nullable(),
  markdown: z.string().max(MAX_NOTES_CHARS),
})

function laneOf(repo: Repo, projectId: string, subQuestionId: string) {
  if (!SUB_QUESTION_ID.test(subQuestionId)) {
    throw new ServiceError(
      'notes_lane_unknown',
      `Teilfrage ${subQuestionId} gehört nicht zu diesem Projekt.`,
      'Nimm eine sub_question_id aus get_project_state. Ohne Teilfrage: sub_question_id weglassen.'
    )
  }
  const sq = repo.getSubQuestion(subQuestionId)
  if (!sq || sq.project_id !== projectId) {
    throw new ServiceError(
      'notes_lane_unknown',
      `Teilfrage ${subQuestionId} gehört nicht zu diesem Projekt.`,
      'Nimm eine sub_question_id aus get_project_state. Ohne Teilfrage: sub_question_id weglassen.'
    )
  }
  return sq
}

function padPath(projectId: string, subQuestionId: string | null): string {
  return subQuestionId ? laneNotesFilePath(projectId, subQuestionId) : notesFilePath(projectId)
}

function starterFor(question: string | null): string {
  if (!question) return NOTES_STARTER
  const title = question.replace(/\s+/g, ' ').trim().slice(0, 180)
  return `# ${title}\n\n${NOTES_DISCLAIMER}\n`
}

/** Für die UI und get_project_state — leere Zeichenkette, wenn nichts liegt oder Notebook. */
export function loadProjectNotesText(repo: Repo, projectId: string): string {
  const project = repo.getProject(projectId)
  if (!project || project.kind !== 'research') return ''
  try {
    return readFileOrEmpty(notesFilePath(projectId))
  } catch {
    return ''
  }
}

/** Notizen je Teilfrage. Leere Pads fehlen. Notebook liefert nichts. */
export function loadLaneNotes(repo: Repo, projectId: string): Array<{ sub_question_id: string; markdown: string }> {
  const project = repo.getProject(projectId)
  if (!project || project.kind !== 'research') return []
  const notes = []
  for (const sq of repo.listSubQuestions(projectId)) {
    let markdown = ''
    try {
      markdown = readFileOrEmpty(laneNotesFilePath(projectId, sq.id))
    } catch {
      markdown = ''
    }
    if (markdown.trim().length === 0) continue
    notes.push({ sub_question_id: sq.id, markdown })
  }
  return notes
}

export function readProjectNotes(
  repo: Repo,
  rawInput: unknown
): {
  markdown: string
  empty: boolean
  disclaimer: string
  sub_question_id: string | null
  lanes?: Array<{ sub_question_id: string; question: string; markdown: string; empty: boolean }>
} {
  const input = parseOrThrow(readNotesSchema, rawInput, 'notes_invalid')
  assertResearchNotes(repo, input.project_id)
  const laneId = input.sub_question_id?.trim() || null
  if (laneId) {
    const sq = laneOf(repo, input.project_id, laneId)
    const markdown = readFileOrEmpty(padPath(input.project_id, sq.id))
    return {
      markdown,
      empty: markdown.trim().length === 0,
      disclaimer: NOTES_DISCLAIMER,
      sub_question_id: sq.id,
    }
  }
  const markdown = readFileOrEmpty(notesFilePath(input.project_id))
  const lanes = repo.listSubQuestions(input.project_id).map((sq) => {
    const text = readFileOrEmpty(laneNotesFilePath(input.project_id, sq.id))
    return {
      sub_question_id: sq.id,
      question: sq.question,
      markdown: text,
      empty: text.trim().length === 0,
    }
  })
  return {
    markdown,
    empty: markdown.trim().length === 0,
    disclaimer: NOTES_DISCLAIMER,
    sub_question_id: null,
    lanes,
  }
}

export function appendProjectNotes(
  repo: Repo,
  rawInput: unknown,
  actor: string
): { markdown: string; appended: true; chars: number } {
  const input = parseOrThrow(appendNotesSchema, rawInput, 'notes_invalid')
  assertResearchNotes(repo, input.project_id)
  const laneId = input.sub_question_id?.trim() || null
  const lane = laneId ? laneOf(repo, input.project_id, laneId) : null
  const path = padPath(input.project_id, lane?.id ?? null)
  const current = readFileOrEmpty(path)
  const body = current.trim().length === 0 ? starterFor(lane?.question ?? null) : current.replace(/\s*$/, '\n')
  const entry = `\n## ${stamp()} · ${actorLane(actor)}\n\n${input.text.trim()}\n`
  const next = `${body}${entry}`
  if (next.length > MAX_NOTES_CHARS) {
    throw new ServiceError(
      'notes_too_long',
      `Die Arbeitsnotizen sind zu lang (${next.length} Zeichen, Limit ${MAX_NOTES_CHARS}).`,
      'Lies read_project_notes für dieselbe Teilfrage, fasse Altes zusammen, und lass den Menschen im Untertab kürzen. Danach denselben Eintrag erneut anhängen.'
    )
  }
  writeNotesFile(path, next)
  repo.logEvent(input.project_id, actor, 'project_notes.appended', {
    chars: input.text.trim().length,
    sub_question_id: lane?.id ?? null,
  })
  const markdown = readFileOrEmpty(path)
  return { markdown, appended: true, chars: markdown.length }
}

/** Voller Ersatz — nur die App (Mensch). Der Agent hängt an, er überschreibt nicht. */
export function writeProjectNotes(
  repo: Repo,
  rawInput: unknown,
  actor: string
): { markdown: string } {
  const input = parseOrThrow(writeNotesSchema, rawInput, 'notes_invalid')
  assertResearchNotes(repo, input.project_id)
  const laneId = input.sub_question_id?.trim() || null
  const lane = laneId ? laneOf(repo, input.project_id, laneId) : null
  const path = padPath(input.project_id, lane?.id ?? null)
  const markdown = input.markdown
  writeNotesFile(path, markdown)
  repo.logEvent(input.project_id, actor, 'project_notes.replaced', {
    chars: markdown.length,
    sub_question_id: lane?.id ?? null,
  })
  return { markdown: readFileOrEmpty(path) }
}
