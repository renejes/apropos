import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AgentSkillInfo, AgentSkillKind } from '../../../shared/agent'
import { agentSkillsDir } from '../paths'
import { FOCUSED_RESEARCH_SKILL } from './focused-research-skill'
import { NOTEBOOK_SKILL } from './notebook-skill'

interface SkillSpec {
  id: AgentSkillKind
  filename: string
  workspaceDirName: string
  title: string
  description: string
  defaultContent: string
}

const SPECS: Record<AgentSkillKind, SkillSpec> = {
  research: {
    id: 'research',
    filename: 'focused-research.md',
    workspaceDirName: 'focused-research',
    title: 'Research-Skill (focused-research)',
    description:
      'Steuert Intake, Research-Brief, Literatursuche, Offsets, Reflexion und Berichtserstellung im Research-Chat. Fließt direkt ins Sitzungs-Preamble ein.',
    defaultContent: FOCUSED_RESEARCH_SKILL,
  },
  notebook: {
    id: 'notebook',
    filename: 'notebook-sources.md',
    workspaceDirName: 'notebook-sources',
    title: 'Notebook-Skill (notebook-sources)',
    description:
      'Steuert den Notebook-Chat über hochgeladene PDFs, YouTube-Transkripte, Notizen und HTML-/Markdown-Artefakte. Fließt direkt ins Sitzungs-Preamble ein.',
    defaultContent: NOTEBOOK_SKILL,
  },
}

function overridePath(kind: AgentSkillKind): string {
  return join(agentSkillsDir(), SPECS[kind].filename)
}

export function skillWorkspaceDirName(kind: AgentSkillKind): string {
  return SPECS[kind].workspaceDirName
}

export function loadSkillContent(kind: AgentSkillKind): string {
  const file = overridePath(kind)
  if (!existsSync(file)) return SPECS[kind].defaultContent
  try {
    const raw = readFileSync(file, 'utf-8')
    return raw.trim() ? raw : SPECS[kind].defaultContent
  } catch {
    return SPECS[kind].defaultContent
  }
}

export function getSkillInfo(kind: AgentSkillKind): AgentSkillInfo {
  const spec = SPECS[kind]
  const file = overridePath(kind)
  const content = loadSkillContent(kind)
  const customized = existsSync(file) && content.trim() !== spec.defaultContent.trim()
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    content,
    defaultContent: spec.defaultContent,
    customized,
  }
}

export function listSkills(): AgentSkillInfo[] {
  return [getSkillInfo('research'), getSkillInfo('notebook')]
}

export function saveSkillContent(kind: AgentSkillKind, content: string): AgentSkillInfo {
  const spec = SPECS[kind]
  const file = overridePath(kind)
  const normalized = content.replace(/\r\n/g, '\n')
  if (!normalized.trim() || normalized.trim() === spec.defaultContent.trim()) {
    if (existsSync(file)) rmSync(file, { force: true })
    return getSkillInfo(kind)
  }
  mkdirSync(agentSkillsDir(), { recursive: true })
  writeFileSync(file, normalized.endsWith('\n') ? normalized : `${normalized}\n`, 'utf-8')
  return getSkillInfo(kind)
}

export function resetSkillContent(kind: AgentSkillKind): AgentSkillInfo {
  const file = overridePath(kind)
  if (existsSync(file)) rmSync(file, { force: true })
  return getSkillInfo(kind)
}

/** Entfernt YAML-Frontmatter (`--- ... ---`), damit das Preamble sauberen Anweisungstext enthält. */
export function stripSkillFrontmatter(markdown: string): string {
  return markdown.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '').trim()
}
