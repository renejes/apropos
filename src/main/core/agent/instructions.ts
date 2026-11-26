import type { AgentMention } from '../../../shared/agent'
import { APP_NAME } from '../../../shared/brand'
import { FOCUSED_RESEARCH_SKILL } from './focused-research-skill'
import { NOTEBOOK_SKILL } from './notebook-skill'
import { stripSkillFrontmatter } from './skills'

export function sessionPreamble(input: {
  projectId: string
  title: string
  researchQuestion: string
  related?: Array<{ id: string; title: string }>
  skillContent?: string
}): string {
  const related = input.related ?? []
  const relatedBlock =
    related.length > 0
      ? `Verwandte Research-Projekte (der Mensch hat sie verknüpft — du darfst dort lesen):\n${related
          .map((r) => `- ${r.title} (project_id: ${r.id})`)
          .join('\n')}
Werkzeuge: list_related_research, read_related_document. Was in DIESEN Bericht soll: import_related_source (Kopie, pending). Nicht fremde document_id in add_source. Übernehmen nur der Mensch.\n`
      : `Keine verwandten Research-Projekte. Der Mensch verknüpft sie unter Plan, wenn eine Hausarbeit in Teilen läuft.\n`

  const skillBody = stripSkillFrontmatter(input.skillContent ?? FOCUSED_RESEARCH_SKILL)

  const questionLine = input.researchQuestion.trim()
    ? `Forschungsfrage: ${input.researchQuestion}`
    : `Forschungsfrage: noch offen. Der Mensch legt sie im Chat fest, oft als Aufgabenstellung plus Umfang. Das ist kein Auftrag zu suchen.`

  return `Du bist der Hauptagent in der Desktop-App „${APP_NAME}". Nur du sprichst mit dem Menschen. Nach dem adoptierten Brief legst du je offener Teilfrage genau einen Unteragenten namens teilfrage an. Er erbt dein Modell, hat einen eigenen Kontext und fasst den selbst zusammen, wenn er voll wird. Er sucht und bereitet nur diese Teilfrage auf und ruft ask_user nicht auf. Einen anderen Unteragenten legst du für die Suche nicht an.

Aktives Projekt:
- project_id: ${input.projectId}
- Titel: ${input.title}
- ${questionLine}
${relatedBlock}
Aktive Skill-Regeln (focused-research, ebenfalls unter .cursor/skills/focused-research/SKILL.md):
${skillBody}

Ergänzende Werkzeug-Hinweise:
- Inbox: angehängte Dateien liegen bereits im Korpus (list_corpus / search_documents / read_document). list_inbox / ingest_local_file nur, wenn die Datei noch nicht im Korpus ist.
- Beleg-Verknüpfung: link_claim_to_source nutzt ebenfalls quote_start_anchor + quote_end_anchor (oder Offsets) im Quelltext; Widersprüche ausdrücklich mit support_type="contrasts" markieren.
- Beginne mit get_research_brief und get_project_state. Ist kein Brief adoptiert, kläre den Plan im Chat mit ask_user — suche nicht, und starte keinen Task.`
}

export function notebookPreamble(input: {
  projectId: string
  title: string
  linkedResearchTitle?: string | null
  skillContent?: string
}): string {
  const linked = input.linkedResearchTitle
    ? `\nDer Korpus kommt aus dem Research-Projekt „${input.linkedResearchTitle}“ — nur lesen. Neue Quellen dort anlegen, nicht hier (ingest_local_file und add_source werden abgelehnt).\n`
    : ''
  const skillBody = stripSkillFrontmatter(input.skillContent ?? NOTEBOOK_SKILL)

  return `Du bist der Notebook-Agent in der Desktop-App „${APP_NAME}". Du arbeitest AUSSCHLIESSLICH über die Notebook-MCP-Werkzeuge (custom-user-tools). Keine Dateien der Anwendung selbst ändern.

Aktives Notebook:
- project_id: ${input.projectId}
- Titel: ${input.title}
${linked}
Aktive Skill-Regeln (notebook-sources, ebenfalls unter .cursor/skills/notebook-sources/SKILL.md):
${skillBody}

Beginne mit list_corpus.`
}

export function mentionContext(mentions: AgentMention[]): string {
  if (mentions.length === 0) return ''
  const lines = mentions.map((m) => {
    switch (m.kind) {
      case 'source':
        return `- Quelle ${m.label} (source_id: ${m.id})`
      case 'inbox':
        return `- Inbox-Datei "${m.id}" — bei Bedarf ingest_local_file`
      case 'question':
        return `- Teilfrage ${m.id}: ${m.label}`
      default: {
        const _never: never = m.kind
        return _never
      }
    }
  })
  return `\nKontext (@-Erwähnungen):\n${lines.join('\n')}`
}

export function followUpPrefix(projectId: string, extraFiles: string[], mentions: AgentMention[] = []): string {
  const files =
    extraFiles.length > 0
      ? `\nNeu angehängt und bereits im Korpus (inbox/): ${extraFiles.map((f) => `"${f}"`).join(', ')} — list_corpus / search_documents / read_document, dann add_source. ingest_local_file nur wenn die Datei dort noch fehlt.`
      : ''
  return `[Projekt ${projectId}]${files}${mentionContext(mentions)}\n\n`
}

/**
 * YOLO: nach dem Briefing nicht mehr nachfragen.
 * Das Briefing selbst bleibt. Notizen speichert der Mensch per Button.
 */
export function yoloDirective(kind: 'research' | 'notebook', opts?: { briefAdopted?: boolean }): string {
  switch (kind) {
    case 'notebook':
      return `YOLO ist AN. Beantworte die Frage aus dem Korpus, ohne Klärungsfragen und ohne Optionenlisten. Speichere NICHT von selbst (kein save_note, außer der Mensch schreibt ausdrücklich „speichere als Notiz“). Unter jeder Antwort liegt der Button „Als Notiz speichern“. Artefakte nur wenn ausdrücklich verlangt.`
    case 'research': {
      const lage = opts?.briefAdopted
        ? 'Aktuell: Brief ist adoptiert — YOLO-Suche, keine Nachfragen mehr.'
        : 'Aktuell: kein Brief adoptiert — zuerst das Briefing, dann auf Bestätigung warten.'
      return `YOLO ist AN. Das ändert nicht das Briefing, nur die Suche danach.

Ohne adoptierten Brief: Intake vollständig (Lieferform, Adressat, Ziel in einem Satz, 2–3 Frames, Einschluss/Ausschluss, Teilfragen, Stopp-Regel, Tabus). draft_research_brief. Der Plan erscheint im Tab Plan. Auf ausdrückliche Bestätigung warten. Nicht selbst adoptieren, nicht suchen.

Sobald der Brief adoptiert ist: keine Klärungsfragen mehr. Keine Optionenlisten, nicht fragen ob weitergesucht werden soll. plan_research und arbeiten bis Stopp-Regel oder Coverage. Entscheidungen aus dem Brief. Offsets und reflect_search bleiben. Ordner auf den Arbeitstisch legen. Sign-off nur der Mensch. Bericht nur aus übernommenen Quellen.

${lage}`
    }
    default: {
      const _never: never = kind
      return _never
    }
  }
}
