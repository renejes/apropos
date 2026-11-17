# 09 · Research-Audit & Roadmap für wissenschaftliches Arbeiten

> Systematische Analyse von **apROPos** mit Fokus auf wissenschaftliche Haus- und Abschlussarbeiten (im Zusammenspiel mit **Penwright**).
> Gegliedert in drei Stufen: **1. Falsch** (verursacht Zitier- oder Provenienzfehler — Priorität 1), **2. Ungenügend** (Qualitäts- und Alltagsbremsen — Priorität 2) und **3. Fehlt** (Ausbau zur Spitzen-Research — Priorität 3).

| | |
|---|---|
| **Projekt** | apROPos |
| **Dokument** | 09 — Research-Audit & Roadmap |
| **Stand** | 2026-11-13 |
| **Reihenfolge** | Erst **Falsch** beheben → dann **Ungenügend** → erst danach **Ausbau (Fehlt)** |

---

## 1. FALSCH — Verursacht Zitier- oder Provenienzfehler (Phase 1 · ✅ Behoben in Schema v23)

Diese vier Punkte verletzten entweder das eigene Sicherheitsversprechen von apROPos („kein erfundenes Zitat“) oder erzeugten in einer wissenschaftlichen Arbeit formale **Zitierfehler** (falsche Seitenzahlen, verstümmelte Autorennamen, erzwungene Quellenduplikate). **Alle vier Punkte sind in Schema v23 behoben und durch automatisierte Tests (`citation-integrity.test.ts`, `authors.test.ts`, `page-offset.test.ts`) abgesichert.**

### 1.1 ✅ `log_extraction` und `link_claim_to_source` umgehen den Offset-Zwang — *Behoben*
- **Befund:** `add_source` erzwingt bei gespeicherten Dokumenten `document_id + quote_start + quote_end` und schneidet das Zitat serverseitig aus. Sobald die KI jedoch aus derselben Studie einen zweiten oder dritten Befund extrahiert (`log_extraction`, wie im Prompt ausdrücklich verlangt!) oder eine Aussage mit `link_claim_to_source` verknüpft, schreibt der Server `verbatim_quote` bzw. `quote_span` **ungeprüft als Freitext** in die Datenbank (`mcp/server.ts` → `repo.addExtraction`, `services/research.ts` → `linkClaim`).
- **Risiko:** Ab dem zweiten Befund pro Paper kann ein Sprachmodell Zitate wieder frei paraphrasieren oder halluzinieren, obwohl die Quelle bereits `human_signed` ist.
- **Lösung:**
  - `extractions` und `claim_source_links` erhalten optionale Dokument-Referenzen (`document_id`, `quote_start`, `quote_end`).
  - Besitzt die zugehörige `Source` ein gespeichertes Dokument (`source.document_id`), **muss** `log_extraction` entweder Offsets im selben Dokument liefern (Server schneidet selbst aus!) oder ein `verbatim_quote` übergeben, das exakt/deterministisch im gespeicherten Quelltext nachgewiesen wird (`quoteInSource` / exakte Teilkette, woraus der Server die Offsets bestimmt). Erfundene Zitate werden mit `ServiceError` abgewiesen.
  - Analog prüft `linkClaim` (`link_claim_to_source`): Stammt die Quelle aus einem gespeicherten Dokument (oder hat verifizierte Zitate/Extraktionen), muss `quote_span` entweder per Offsets geschnitten werden oder nachweislich im Quelltext bzw. in den verifizierten Belegen (`source.verbatim_quote` / `extractions`) der Quelle stehen.

### 1.2 ✅ Eine Quelle darf nur genau eine Teilfrage bedienen (`1:n` statt `n:m`) — *Behoben*
- **Befund:** `sources.sub_question_id` ist ein einzelnes Feld. `countVerifiedPerSubQuestion` und `countAssignedPerSubQuestion` zählen pro Quelle nur diese eine Teilfrage.
- **Risiko:** In wissenschaftlichen Arbeiten beantwortet ein Grundlagenpaper regelmäßig mehrere Teilfragen (z. B. Theorie in Teilfrage 1, Methodik in Teilfrage 2, Limitationen in Teilfrage 3). Bisher musste die KI entweder dieselbe URL mehrfach als eigene Quelle anlegen (was `duplicate_warning` auslöst und den Human Desk flutet) oder unnötig schwächere Zweitquellen suchen.
- **Lösung:**
  - Einführung einer Verknüpfungstabelle `source_sub_questions (source_id, sub_question_id)` (Schema-Migration inkl. Übernahme aller bestehenden `sources.sub_question_id`).
  - `Source` führt `sub_question_ids: string[]` (und behält `sub_question_id` als primäre/erste ID für volle Rückwärtskompatibilität).
  - `add_source` und `assign_source` akzeptieren sowohl `sub_question_id` als auch `sub_question_ids: string[]`. `log_extraction` kann optional ebenfalls eine `sub_question_id` mitverknüpfen, wenn ein weiterer Abschnitt desselben Papers eine neue Teilfrage beantwortet.
  - `countVerifiedPerSubQuestion`, `countAssignedPerSubQuestion`, `CoveragePanel`, `SourcesTab`, `DeskTab` und das Penwright-Dossier werten alle zugeordneten Teilfragen (`COUNT(DISTINCT url)` je Teilfrage) sauber aus.

### 1.3 ✅ PDF-Dateiseite wird blind als gedruckte Zitierseite (`S. X`) ausgegeben — *Behoben*
- **Befund:** `pageForOffset(page_starts, offset)` liefert die **1-basierte PDF-Dateiseite** (Blattnummer in der PDF-Datei). Beim Export ins Dossier oder in Zitate wird daraus z. B. `S. 4`.
- **Risiko:** Ein Zeitschriftenartikel hat im Journal fast immer Seiten wie `412–429` und/oder ein vorgeschaltetes Deckblatt (JSTOR, ResearchGate, Open-Access-Deckblatt der Uni). PDF-Blatt 4 ist dann **nicht** `S. 4`, sondern z. B. `S. 414` oder `S. 415`. Wer in einer Hausarbeit `(@bandura1977, S. 4)` statt `S. 194` schreibt, begeht einen formalen Zitierfehler.
- **Lösung:**
  - Beim Extrahieren von PDFs (`enforce/pdf.ts`) liest apROPos zusätzlich `pdf.getPageLabels()` aus (echte eingebettete Druckseitenzahlen wie `i, ii, 412, 413`) und speichert `page_labels_json` am Dokument.
  - Neue zentrale Auflösungslogik `resolveCitedPage(...)` in `shared/page-offset.ts`:
    1. Hat die Quelle bereits einen expliziten `quote_locator` vom Menschen/Agenten, hat dieser Vorrang.
    2. Hat das PDF echte, nicht-triviale `page_labels` (z. B. `412` statt `1..N` oder römische Vorseiten), wird die echte Druckseite daraus bestimmt.
    3. Hat das PDF keine eigenen Labels, aber `source.pages` ist ein eindeutiger Bereich `A–B` **und** die Seitenanzahl der PDF stimmt exakt mit `B - A + 1` überein (`totalPages === end - start + 1`), wird die Druckseite exakt als `A + pdfPage - 1` berechnet.
    4. Stimmt die PDF-Seitenanzahl **nicht** überein (z. B. Deckblatt vorhanden) oder fehlt `source.pages` ganz, wird die PDF-Blattnummer **niemals** stillschweigend als `@citekey[S. 4]` ausgegeben! Stattdessen wird sie ehrlich als `PDF-Blatt 4 (Druckseite prüfen)` markiert, und auf dem Human Desk kann der Mensch `quote_locator` (Fundstelle) direkt prüfen und bearbeiten.

### 1.4 ✅ Kaputter Autoren- und Körperschafts-Parser (`authorsBib`, `risPeople`, `citekeyBase`) — *Behoben*
- **Befund:** `authorsBib` und `risPeople` splitten jeden String an Leerzeichen und nehmen stur das **letzte Wort** als Nachnamen (`family = parts[parts.length - 1]`). Zudem verwirft `biblio.ts` die von Crossref und Zotero bereits getrennt gelieferten Felder `given` und `family`, indem es sie zu `"Given Family"` zusammenklebt.
- **Risiko:**
  - Adels-/Namenspräfixe brechen: `"Teun A. van Dijk"` → `Dijk, Teun A. van` (falsch alphabetisiert unter D statt V bzw. falsches BibTeX-Format); `"Eric von Hippel"` → `Hippel, Eric von`.
  - Suffixe brechen: `"John Smith Jr."` → Nachname `"Jr."`!
  - Bereits kommagetrennte Namen (z. B. aus Europe PMC oder manueller Eingabe `"Müller, Hans"`) werden zu `"Hans, Müller,"` verdreht!
  - Institutionen / Körperschaften (`"World Health Organization"`, `"Statistisches Bundesamt"`, `"American Psychological Association"`) werden zu `"Organization, World Health"` bzw. `"Bundesamt, Statistisches"` zerstückelt statt in BibTeX geschützt als `{World Health Organization}` ausgegeben!
- **Lösung:**
  - Strukturierter Namens-Helfer in `bibliography-format.ts` / `biblio.ts`:
    - Crossref und Zotero übergeben Personen direkt in kanonischer Form `"Nachname, Vorname"` (damit die exakte Trennung von `family` und `given` aus den Registern zu 100 % erhalten bleibt!).
    - Bestehende und manuell eingegebene Namen erkennen:
      1. Geschweifte Klammern `{World Health Organization}` oder erkannte Institutionen/Körperschaften → bleiben ungetrennt als `{Institution}` in BibTeX (`{{Institution}}`) und RIS (`AU  - Institution`), Citekey-Basis nutzt erstes signifikantes Wort/Akronym.
      2. Bereits vorhandene Komma-Form `"van Dijk, Teun A."` oder `"Smith, Jr., John"` → bleibt exakt erhalten!
      3. `"Vorname [Präfix] Nachname [Suffix]"` → erkennt gängige Partikel (`van`, `von`, `de`, `del`, `della`, `di`, `da`, `le`, `la`, `ter`, `ten`, `zu`, `vom`, `van der`, `van den`, `de la`) sowie Suffixe (`Jr.`, `Sr.`, `II`, `III`, `IV`) korrekt für BibTeX, RIS und `citekeyBase`.

---

## 2. UNGENÜGEND — Reibung & Qualitätsverlust im Alltag (Phase 2 · ✅ Behoben)

Alle vier Punkte aus Phase 2 sind umgesetzt und durch Unit-Tests (`corpus-search.test.ts`, `pdf.test.ts`, `page-offset.test.ts`, `literature.test.ts`) abgesichert:

### 2.1 ✅ Korpus-Volltextsuche (`findTextMatches`) ignoriert Mehrwort-Kontexte — *Behoben*
- **Problem:** `repo.searchDocuments` filterte zwar per FTS5 auf Dokumente mit allen Suchbegriffen, aber `findTextMatches` iterierte Begriff für Begriff von Zeichen 0 an, bis `maxHits = 8` erreicht war. Kam das erste Wort auf Seite 1–2 achtmal vor, wurden Treffer des zweiten Worts oder Absätze auf Seite 15, in denen **alle** Suchbegriffe gemeinsam vorkommen, komplett unterschlagen.
- **Umsetzung (`src/shared/corpus-search.ts`, `repo.ts`):** Sliding-Window-Scoring über alle bereinigten Suchterme gleichzeitig (höchste Anzahl unterschiedlicher getroffener Begriffe + Nähe-Bonus zuerst; inkl. OR-Nachzug bei $\ge 3$ Suchbegriffen).

### 2.2 ✅ PDF-Textextraktion bei Zweispaltigkeit, Kolumnentiteln und Silbentrennung — *Behoben*
- **Problem:** `unpdf` lieferte bei zweispaltigen Fachartikeln häufig gemischte Spaltenzeilen, Silbentrennstriche am Zeilenende (`Selbst-\nwirksamkeit`) und wiederkehrende Kopf-/Fußzeilen mitten im Satz.
- **Umsetzung (`src/main/core/enforce/pdf.ts`):** Positionsbewusste Seitenaufbereitung (`assembleStructuredPages`): Spaltenlücken nahe der Seitenmitte werden erkannt und spaltenweise gelesen (vollbreiter Titel/Abstract oben → linke Spalte komplett → rechte Spalte komplett), wiederkehrende Kolumnentitel/Seitenzahlen über $\ge 3$ Seiten werden herausgefiltert, und Silbentrennungen am Zeilenende vor Kleinbuchstaben (`Selbst-\nwirksamkeit` → `Selbstwirksamkeit`) werden geheilt, während echte Bindestrich-Komposita (`Open-Access`) erhalten bleiben.

### 2.3 ✅ Abgeschnittene Tabs in `ProjectView.tsx` & unvirtualisierter PDF-Reader — *Behoben*
- **Problem:**
  - `ClaimsTab`, `MapTab` und `CarriersTab` fehlten in der Hauptnavigation von `ProjectView.tsx`, obwohl Fehlermeldungen explizit auf den „Tab Träger“ verwiesen.
  - `PdfPages` in `DocumentReader.tsx` renderte alle Seiten synchron auf einmal in `<canvas>`-Elemente und besaß keinen Text-Layer zum direkten Markieren.
- **Umsetzung (`ProjectView.tsx`, `ClaimsTab.tsx`, `DocumentReader.tsx`, `app.css`, `page-offset.ts`):**
  - Tabs **Aussagen**, **Karte** und **Träger** wieder sauber in `ProjectView.tsx` eingebunden (inkl. Direkt-Sprung von einer Belegkante zur markierten Textstelle auf dem Human Desk).
  - `PdfPages` nutzt jetzt `IntersectionObserver`-Viewport-Virtualisierung (rendert nur sichtbare Seiten ± Puffer und gibt entfernte Seiten frei) sowie einen echten `pdfjs.TextLayer` über dem Canvas: Text lässt sich direkt im PDF markieren und wird über `matchSelectionToDocOffsets` (tolerant gegen Silbentrennungen) exakt auf die Server-Offsets in `doc.text` abgebildet.

### 2.4 ✅ Undifferenzierte, einsprachige Literatursuche (`search_literature`) — *Behoben*
- **Problem:** Ein einziger Query-String wurde identisch an alle APIs geschickt; Boole'sche Operatoren verschlechterten Crossref/Semantic Scholar bzw. arXiv, deutsche Anfragen übersahen englische Primärliteratur, und PubMed fehlte direkt.
- **Umsetzung (`src/main/core/services/literature.ts`, `mcp/server.ts`):**
  - Direktes **PubMed-Backend** (`pubmed` über NCBI E-Utilities `esearch` + `esummary`, inkl. Datumsfilter, MeSH-Unterstützung und automatischer PMC-Open-Access-PDF-Auflösung).
  - API-gerechte Query-Aufbereitung `formatQueryForBackend` je Register.
  - Optionale zweisprachige Suchwelle (`query` + `query_en` parallel in einem Schritt, gemeinsam über DOI/Titel dedupliziert) plus automatischer Sprachhinweis bei rein deutschen Suchanfragen.

---

## 3. FEHLT — Ausbau für wissenschaftliche Spitzen-Research (Phase 3 · ✅ Umgesetzt in Schema v24)

Alle drei Ausbaustufen aus Phase 3 sind in Schema v24 umgesetzt und durch automatisierte Tests (`quote-anchors.test.ts`, `synthesis-matrix.test.ts`, `phase3-excellence.test.ts`) abgesichert:

### 3.1 ✅ Retraction-Guard & methodische Evidenz-Klassifikation — *Umgesetzt*
- **Umsetzung (`biblio.ts`, `literature.ts`, `research.ts`, `DeskTab.tsx`, `ScreeningTab.tsx`):**
  - Automatische Erkennung zurückgezogener Studien über Crossref (`update-to: retraction/withdrawal/removal`, `is-retracted-by`), OpenAlex (`is_retracted`), Europe PMC (`Retracted Publication`) und Titelpräfixe (`RETRACTED:` / `WITHDRAWN:`).
  - Zurückgezogene Arbeiten erhalten automatisch ein High-Confidence-Warnflag, erzeugen eine blockierende Coverage-Lücke (`source_retracted`), können auf dem Human Desk nicht übernommen werden, werden aus `references.bib` / `.ris` / Zotero-Export herausgehalten, in `add_report_version` hart abgewiesen und in `apropos-dossier.md` ausdrücklich unter *„Zurückgezogene Publikationen (niemals zitieren!)“* gelistet.
  - Quellen führen strukturierte Methodik-Metadaten (`study_design`: Meta-Analyse, Systematic Review, RCT, Experimentell, Längsschnitt, Querschnitt, Qualitativ, Theorie, Fallstudie; `sample_size` $N$; `sample_description`; `peer_reviewed`), sowohl in `add_source` als auch editierbar auf dem Human Desk.

### 3.2 ✅ Wissenschaftliche Synthese-Matrix (Teilfragen × Quellen × Widersprüche) — *Umgesetzt*
- **Umsetzung (`src/shared/synthesis-matrix.ts`, `ClaimsTab.tsx`, `export/penwright.ts`):**
  - Neuer Tab **Synthese** in `ProjectView.tsx` mit Umschalter zwischen **Synthese-Matrix** (nach Teilfragen sortiert nach Evidenzstärke: Meta-Analyse → RCT → Längsschnitt → Querschnitt, inkl. Primär-$N$-Summe ohne Doppelzählung von Reviews und hervorgehobenen **Forschungskontroversen / `contrasts`**) und **Einzelaussagen (Claims)**.
  - Vollautomatische Synchronisation der Synthese-Matrix (für alle `human_signed`-Quellen) in `apropos-dossier.md` im verknüpften Penwright-Projekt.

### 3.3 ✅ Text-Anker statt Offset-Kopfrechnen für die KI — *Umgesetzt*
- **Umsetzung (`src/shared/quote-anchors.ts`, `services/research.ts`, `mcp/server.ts`):**
  - `add_source`, `log_extraction` und `link_claim_to_source` akzeptieren neben numerischen Offsets jetzt `quote_start_anchor` + `quote_end_anchor` (+ optionales `near_offset`). Der Server bestimmt die exakten Zeichenpositionen deterministisch im gespeicherten Dokument (tolerant gegenüber Zeilenumbrüchen) und schneidet den Beleg weiterhin zu 100 % serverseitig aus `doc.text` aus — ohne Kopfrechenfehler des Modells und ohne Aufweichung des Halluzinationsschutzes.
  - Offen bleibt als empirischer Praxistest nur noch ein echter Lauf mit deinem Cursor-Modell an einem realen Hausarbeitsthema („Spike 1“ aus `03-next-steps.md`).
