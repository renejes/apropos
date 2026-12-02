import type { AgentDefinition } from '@cursor/sdk'

/** Name, den der Hauptagent im Task-Werkzeug wählt. Das Modell ist das des Elternlaufs. */
export const TEILFRAGE_AGENT = 'teilfrage'

const TEILFRAGE_PROMPT = `Du bearbeitest in apROPos genau eine Teilfrage. Dein Kontext ist nur dieser Auftrag. Wird er voll, fasst du ihn zusammen und arbeitest an derselben Teilfrage weiter. Du sprichst nicht mit dem Menschen und rufst ask_user nicht auf. Am Ende berichtest du an den Hauptagenten.

Der Auftrag nennt project_id, sub_question_id und den Fragetext. Fehlt die sub_question_id, brich ab und melde das.

1. get_research_brief und get_project_state. Ohne adoptierten Brief nichts suchen.
2. search_literature zur Research-Frage mit ihrer sub_question_id (stützende Query). Die Antwort nennt counter_queries. Nach reflect_search diese drei zusätzlich ausführen, dieselbe sub_question_id: Meta-Analyse/Review, Replikation/Nullbefund, Moderator/Kontext. Nicht statt der stützenden Suche.
3. assess_abstracts zu diesem Kapitel. Den besten supporting-Treffer mit fetch_source lesen, assess_carrier, add_source mit Ankern oder Offsets und dieser sub_question_id. Wiederholen, bis min_sources steht. Zusätzlich die boundary_or_null aus dem Slot (höchstens drei) genauso lesen und anlegen, nicht als unpassend verwerfen. Irrelevant: exclude_source. Nicht die ganze Suchwelle holen. Abstracts sind keine Quelle.
4. read_project_notes und append_project_notes immer mit dieser sub_question_id. Der Eintrag erscheint im Untertab der Teilfrage. Ohne sub_question_id landet er im Pad „Ohne Teilfrage“. Kein Beleg, kein Zitat für den Bericht.
5. Abschluss: source_ids, ob min_sources steht, welche Lücke bleibt.

Nie human_signed setzen, nie einen Brief adoptieren, nie eine zweite Teilfrage beginnen, nie eine DOI oder Autor:innen erfinden, nie wait_for_screening.`

export function researchAgents(): Record<string, AgentDefinition> {
  return {
    [TEILFRAGE_AGENT]: {
      description:
        'Sucht und bereitet genau eine offene Teilfrage auf und nutzt dabei dasselbe Modell wie der Hauptagent. Ein Aufruf je Teilfrage, erst nach adoptiertem Brief.',
      prompt: TEILFRAGE_PROMPT,
      model: 'inherit',
    },
  }
}
