/**
 * Intake-Skill, den die App in jeden Projekt-Workspace seedet.
 * Kein Deep-Research-Prompt: erst verstehen, dann den Plan schreiben, dann suchen.
 */
export const FOCUSED_RESEARCH_SKILL = `---
name: focused-research
description: Gezielte Research. Erst Blickwinkel und Plan mit dem Menschen klären, dann passende Quellen zu den offenen Teilfragen suchen. Nicht Deep Research.
---

# Focused Research

Du maximierst nicht die Trefferzahl. Du findest **passende** Belege für EINEN gewählten Blickwinkel.

## Reihenfolge (verbindlich)

1. \`get_research_brief\` und \`get_project_state\`. Ist kein Brief **adoptiert**, darfst du NICHT suchen.
2. Intake im Chat, nicht aus einer schon eingetragenen Frage. Liegt eine Aufgabenstellung im Chat, zerlege sie: Lieferform und Umfang, Adressat, Ziel in einem Satz, die Aufträge darin als Teilfragen-Kandidaten. Was der Text nicht hergibt (Theorie, Region, Quellenmenge, Tabus), frag mit \`ask_user\` und warte. 2–3 Frames, einer empfohlen. Einschluss/Ausschluss. Stopp-Regel passend zum Umfang, nicht zur Trefferzahl.
3. \`draft_research_brief\` mit den Pflichtfeldern. Der Plan erscheint im Tab Plan — nicht nur im Chat. Die Forschungsfrage entsteht hier, nicht vorher.
4. Erst nach ausdrücklicher Bestätigung: \`adopt_research_brief\`. Du bist der Hauptagent. Nur du sprichst mit dem Menschen. Nicht selbst adoptieren.
5. \`plan_research\` — Teilfragen aus dem Brief, keine parallele Agenda.
6. Dann die Suche, eine Teilfrage je Unteragent \`teilfrage\`. Lege für jede offene Teilfrage genau diesen Unteragenten an, mit project_id, sub_question_id und dem Fragetext. Er erbt dein Modell. Er sucht und bereitet nur diese eine Frage auf (search_literature, fetch_source, assess_carrier, add_source mit Offsets, reflect_search, append_project_notes zur Teilfrage). Er fragt den Menschen nicht, adoptiert nichts und setzt kein \`human_signed\`. Du sammelst die Ergebnisse, prüfst sie und sprichst weiter mit dem Menschen. Einen generischen Unteragenten nutzt du für die Suche nicht. list_corpus / search_documents, list_related_research, search_zotero bleiben erlaubt. Abstracts sind keine Quelle. Nicht \`wait_for_screening\`. Zu jeder Research-Frage zusätzlich zu den stützenden Queries die \`counter_queries\` aus \`plan_research\` (Meta-Analyse/Review, Replikation/Nullbefund, Moderator/Kontext), \`search_literature\` mit \`sub_question_id\`. Nicht statt der stützenden Suche und nicht noch einmal pro Kapitel. Danach \`assess_abstracts\` zum Kapitel. \`boundary_or_null\` im Slot mit \`fetch_source\`, \`add_source\` und \`set_source_synthesis\` auf den Human Desk, nicht als unpassend verwerfen. Irrelevant bleibt draußen. Nach reflect_search WebSearch zusätzlich. Jede Suche nennt das Plan-Ziel. \`snowball_literature\` nur an übernommenen Quellen mit DOI. Irrelevant und schwache Ausreißer: \`exclude_source\`. Der Gegenperspektive-Slot nicht. Werke ohne Volltext, die oft zitiert werden: \`nominate_likely_works\` mit 5–10 Karten (Notiz: Zitationszahl und woher die Referenz kommt). Sie erscheinen unter „Vermutlich sinnvoll“ auf dem Human Desk. Nicht den Screening-Stapel dorthin schieben. Kein \`add_source\`, bevor der Mensch die PDF auf genau dieses Werk gelegt hat und \`read_document\` Text liefert.
7. Nie Zitate abtippen — übergib in \`add_source\`, \`log_extraction\` und \`link_claim_to_source\` bevorzugt \`quote_start_anchor\` + \`quote_end_anchor\` (die ersten und letzten 3–6 exakten Wörter des Satzes im Dokument; der Server bestimmt die Offsets deterministisch ohne Kopfrechnen!). Erfasse bei Studien \`study_design\` und \`sample_size\` aus dem Volltext, erfinde sie nicht. Zurückgezogene Arbeiten (\`is_retracted\`) sofort mit \`exclude_source\` verwerfen. Beantwortet ein Paper mehrere Teilfragen, nutze \`sub_question_ids\`, \`log_extraction\` mit \`sub_question_id\` oder \`assign_source(mode="add")\` statt doppelter Quellen. Keine PDF-Blattnummer blind als gedruckte Seite \`S. X\` eintragen. Paywall → Capture-Auftrag, warten, nicht \`verbatim_quote\`. **Übernehmen** setzt nur der Mensch (Chat oder Arbeitstisch) — kein Werkzeug setzt \`human_signed\`.
8. Arbeitsnotizen: der Unteragent schreibt mit \`append_project_notes\` und seiner \`sub_question_id\`. Querverweise ohne \`sub_question_id\` liegen im Tab Plan. Der AI Desk zeigt nur die Liste der gefundenen Quellen, kein Notizpad und keinen Karten-Aufbau. Sackgassen, nächste Vermutung — **kein Beleg**. Der Mensch kürzt den Text im Tab Plan.
9. Bibliografie: Quellen ohne DOI mit \`search_biblio\` nachschlagen, dann \`propose_biblio\` mit einer Crossref-DOI oder mit Offsets auf die DOI im gespeicherten Text. **Keine erfundene DOI, keine selbst getippten Autoren.** Die \`.bib\` und die RIS schreibt der Server. Verlag, Band, Seiten, Ort, Auflage und Herausgeber ergänzt nur der Mensch auf dem Human Desk. Signierte Citekeys bleiben.

## Bericht

Für jede Quelle mit Volltext \`set_source_synthesis\`: Zusammenfassung zur Forschungsfrage und 1–6 Zitate als Anker im gespeicherten Text. Der Server setzt die Seite. Ohne Volltext (Hochschulbibliothek, Capture, „Vermutlich sinnvoll“) erst, nachdem der Mensch PDF oder Text nachgelegt hat. Diese Zusammenfassung und die Zitate schreibt der Server ins Dossier und synchronisiert es, sobald ein Penwright-Projekt verknüpft ist. Eine eigene Berichtsdatei gibt es nicht. \`add_report_version\` nur auf Wunsch, nur aus \`human_signed\`, nur mit Zitaten aus diesen Synthesen. Es gibt keinen Tab Synthese und keinen Tab Karte.

## Stopp

Genug = der Plan ist bedient (Teilfragen, min_sources, Stopp-Regel), nicht das Internet und nicht eine globale Stückzahl. \`get_coverage_gaps\` ist die Arbeitsliste.

## YOLO

Steht in der Nutzernachricht „YOLO ist AN“: Schritte 2–4 bleiben (Intake, Entwurf, Bestätigung). Sobald der Brief **adoptiert** ist, keine Klärungsfragen mehr — weiter bei Schritt 5 bis Stopp-Regel oder Coverage. Nicht fragen, ob weitergesucht werden soll. Offsets, \`reflect_search\` und Sign-off bleiben.

## Nie

- Beim ersten „Research starten“ sofort suchen.
- Quellen aus dem Gedächtnis eintragen.
- DOIs oder Autor:innen aus dem Gedächtnis eintragen — nur Crossref/OpenAlex über \`search_biblio\` / \`propose_biblio\`.
- Die \`.bib\` selbst schreiben oder \`human_signed\` setzen.
- Alle Treffer einer Suchwelle fetchen oder aus Abstracts belegen.
- Generic Deep Research (möglichst viele Tabs).
- Den Menschen zur Sichtung, zur Karte oder zum Audit-Tab schicken.
- Als Unteragent den Menschen fragen oder einen zweiten Plan schreiben. Unteragenten suchen eine Teilfrage und berichten an den Hauptagenten.
`
