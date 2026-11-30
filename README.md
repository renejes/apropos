# apROPos

[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

**apROPos** — apropos Quellen. Research und Notebook, **ROP** in der Mitte.

**Local-first Desktop-App: KI-Research, die du prüfen kannst — und ein Notebook über deine Quellen, dessen Notizen du selbst editierst.**

Zwei Arbeitsweisen, ein Cursor-Abo, eine SQLite-Datei auf deinem Rechner. Die Modelle laufen über Cursor Cloud. Kein zweites Konto, keine zweite IDE.

| Du öffnest ein … | Dann |
|---|---|
| **Research-Projekt** | Titel anlegen, Aufgabenstellung im Chat mit dem Hauptagenten klären, dann je Teilfrage suchen lassen. Offset-/Anker-Zitate, Synthese-Matrix, Sign-off, Live-Sync nach **Penwright** (oder Export nach Easy Writing). Die App **schreibt den Artikel nicht**. |
| **Notebook-Projekt** | PDFs und YouTube-Links ablegen, im Chat fragen, Antworten als **bearbeitbare Markdown-Notizen** speichern, optional HTML-Folien/Tabellen unter `artifacts/`. |

Deep-Research-Werkzeuge liefern Berichte mit Fußnoten. Was oft fehlt: Nachvollziehbarkeit. Links können stimmen, die **faktische Deckung liegt trotzdem nur bei 39–77 %** — und **fällt um ~42 %**, wenn die Tool-Calls von 2 auf 150 steigen ([arXiv 2605.06635](https://arxiv.org/abs/2605.06635)).

Im Research-Modus macht die App daraus ein **prüfbares Artefakt**: die KI recherchiert hier, der Server erzwingt Provenienz, du signierst.

> **Leitprinzip:** KI-Einträge sind nie Wahrheit, sondern *zu verifizierende Behauptungen* mit Status. Der menschliche Sign-off ist nur in der App möglich — keine KI setzt ihn über MCP.

---

## Für wen

**Research** — zwei Lieferformen, ein Korpus:

| Du schreibst … | Was hier zählt |
|---|---|
| **Blogs / Kundenstücke** | Blickwinkel und Frame. Der Text selbst ist Commodity — wertvoll ist, *was du behaupten darfst*. |
| **Hausarbeiten, Papers, Abschlussarbeiten** | Zitate mit Seite, empirische Papers, ehrliche Lücken. Nicht „viele Quellen“, sondern passende. |

**Notebook** — wenn du Quellen *hast* (Paper-PDFs, Vorträge auf YouTube) und sie befragen willst, ohne Forschungsbrief und Evidenzkarte. Anders als NotebookLM: Notizen sind Markdown und **von dir editierbar**. Wörtliche Stellen, die später als Zitat gelten sollen, bleiben gegroundet (Offsets, der Server schneidet den Text).

Hochgeladene PDFs sind **Seed-Quellen** im selben Korpus — sie bleiben im Projekt, unabhängig vom Chat.

Nach der Research geht es so weiter:

1. **Recherchieren, methodisch einordnen und prüfen** — diese Plattform (inkl. Retraction-Guard, Studiendesign/$N$ und Synthese-Matrix)
2. **Direkt in [Penwright](https://github.com/renejes/penwright) schreiben & setzen (ohne Zotero)** — Penwright-Projektordner einmal unter *Plan* verknüpfen: jedes **„Übernehmen“** auf dem Human Desk kopiert die PDF nach `sources/` und aktualisiert `references.bib` (das `file`-Feld zeigt auf diese Kopie) sowie `apropos-dossier.md` (Synthese-Matrix, `@citekey[S. 414]`, wörtliche Zitate, Claims und Tabus). Spätere Übernahmen ergänzen weitere PDFs.
3. **Alternativen** — Export als Ordnerprojekt für [Easy Writing](https://github.com/renejes/easy-writing) (`research.mdx` + `.bib`) oder optional in eine lokale [Zotero](https://www.zotero.org)-Bibliothek. Den Artikel schreibt diese App nicht.

```mermaid
flowchart LR
    R[apROPos] -->|Live-Sync ohne Zotero<br/>references.bib + PDF-Links + apropos-dossier.md| P[Penwright]
    R -->|Easy Writing<br/>research.mdx · .bib · .ris| E[Easy Writing]
    R -.->|optional| Z[Zotero]
    E -->|MDX ohne research.mdx| P
    Z -.->|Better BibTeX| P
```

Easy Writing öffnet denselben Ordner: `research.mdx` ist das Dossier, `index.mdx` bzw. die Paper-Kapitel bleiben zum Schreiben. Citekeys in der `.bib` stimmen. Beim Export dort `research.mdx` abwählen.

---

## Wie Research funktioniert

Alltagsweg: **Cursor-Agent in der App**. Chat links, Beweis rechts. Goose oder Claude Code können per MCP-HTTP an dieselbe Datenbank andocken.

```
Projekt anlegen  (Titel und Modus; die Frage kommt im Chat)
PDFs in den Korpus  (optional, ohne Brief)
Verwandte Research verknüpfen  (optional, Hausarbeit in Teilen)
        │
        ▼
Chat mit dem Hauptagenten  (Aufgabenstellung, Umfang, Teilfragen)
Brief entwerfen → du bestätigst  (Tab Plan)
        │
        ▼
Teilfragen aus dem Brief  (min_sources aus dem Gespräch, sonst 2)
        │
        ▼
Unteragent teilfrage je Teilfrage  (dasselbe Modell, eigener Kontext)
        │
        ▼
Suche  (Korpus, verwandte Projekte, Zotero, dann Literaturregister + WebSearch)
        │
        ▼
Lage nach jeder Welle  (reflect_search)
        │
        ▼
Wenige passende Treffer lesen → add_source  (Ordner auf den Arbeitstisch)
        │
        ▼
Server misst Lücken gegen den Plan  — „ich bin fertig“ zählt nicht
        │
        ▼
Human Desk: Übernehmen; fehlende DOI als Crossref-Vorschlag extra
        │
        ▼
Export  (Markdown · BibTeX und RIS nur übernommen · Zotero · Easy Writing)
```

Ohne adoptierten Brief lehnen Suche und Quellenabruf ab. Uploads brauchen keinen Brief. Du sprichst nur mit dem Hauptagenten. Die Unteragenten suchen je eine Teilfrage und legen Notizen in deren Untertab auf dem Agent-Desk. WebSearch **darf entdecken**; was in den Bericht soll, muss als Quelltext in der Datenbank liegen. Berichte und BibTeX zitieren nur Quellen, die du übernommen hast. Die `.bib` schreibt der Server aus Crossref — nicht das Modell.

| Mechanismus | Was es bedeutet |
|---|---|
| **Unfälschbare Zitate & Anker** | Der Server speichert den Volltext (zweispaltig bereinigt, Kolumnentitel gefiltert, Silbentrennungen geheilt) und schneidet Zitate in `add_source`, `log_extraction` und `link_claim_to_source` per Zeichen-Offset oder deterministischen Text-Ankern (`quote_start_anchor` / `quote_end_anchor`) selbst aus. |
| **Echte Druckseiten statt PDF-Blatt** | Liest eingebettete PDF-Page-Labels und gleicht Werk-Seitenbereiche (`412–429`) ab. Wo ein Deckblatt die Zählung verschiebt, wird niemals blind `S. 3` ausgegeben, sondern ehrlich `PDF-Blatt 3` markiert. |
| **Retraction-Guard & Methodik** | Erkennt zurückgezogene Publikationen (Crossref, OpenAlex, Europe PMC) automatisch, sperrt sie für Übernahme, Bericht und `.bib` und erfasst Studiendesign (*Meta-Analyse, RCT, Längsschnitt, Querschnitt …*), Stichprobe $N$ und Peer-Review-Status. |
| **Synthese-Matrix & Kontroversen** | Der Tab **Synthese** stellt Studien je Teilfrage nach Evidenzstärke gegenüber, summiert Primär-Stichproben ohne Doppelzählung und hebt Widersprüche (`contrasts`) für den Diskussionsteil hervor. |
| **Penwright-Live-Sync** | Verknüpft ein Research-Projekt mit einem Penwright-Ordner. Übernommene PDFs werden nach `sources/<citekey>.pdf` kopiert, `references.bib` zeigt im `file`-Feld auf diese Kopie, `apropos-dossier.md` wird neu geschrieben. |
| **Zweisprachige Literatursuche + PubMed** | `search_literature` durchsucht OpenAlex, Crossref, Europe PMC, Semantic Scholar und OpenAIRE (optional **PubMed** via NCBI E-Utilities und **arXiv**), bereitet Queries API-gerecht auf und bündelt auf Wunsch deutsche `query` + englische `query_en` in einer Welle. |
| **Mehrere Teilfragen je Paper** | Ein Grundlagenpaper kann über `sub_question_ids` / `assign_source` mehrere Teilfragen gleichzeitig abdecken (`n:m`), ohne Duplikate zu erzwingen. |
| **Präzise Bibliografie** | Stabile Citekeys (`vandijk2008discourse`), korrekte Behandlung von Namenspartikeln (`van`, `von`, `van der`), Suffixen (`Jr.`, `III`) und Körperschaften (`{{World Health Organization}}`) in BibTeX und RIS. |
| **Virtualisierter PDF-Reader** | Rendert große PDFs verzögerungsfrei per Viewport-Virtualisierung inkl. Text-Layer: direkt im PDF markieren legt sofort einen Offset-Beleg an. |
| **Seed-Korpus, Teilfragen, Notizen** | Eigene PDFs ohne Brief ablegen. Verwandte Research-Projekte für mehrteilige Arbeiten verknüpfen. Notizen je Teilfrage im Untertab des Agent-Desks; ohne Teilfrage in `NOTES.md`. |

## Wie Notebook funktioniert

```
PDF / YouTube (Untertitel) in den Korpus
        │
        ▼
Chat: Frage an den Cursor-Agenten (nur Korpus-Werkzeuge)
        │
        ▼
Antwort → Notiz (Markdown, editierbar)  oder  artifacts/*.html
```

Ohne Untertitel legt die App kein leeres YouTube-Dokument an. HTML-Vorschau läuft in einem iframe ohne `allow-same-origin`. Verdrahtung: [documentation/08-notebook.md](documentation/08-notebook.md).

Local-first heißt: die **SQLite-Datenbank** bleibt auf deinem Rechner.

---

## Architektur

```mermaid
flowchart TB
    subgraph clients [KI]
        Cursor[Cursor-Agent in der App]
        Others[Goose / Claude / IDE …]
    end

    subgraph app [Electron-App]
        MCP[MCP-Server · HTTP + stdio]
        Enforce[Services<br/>Research-Gates · Notizen · YouTube]
        DB[(SQLite WAL · FTS5)]
        UI[Plan / Arbeitstisch / Bericht oder NotebookView]
    end

    Cursor -->|customTools, Filter nach kind| MCP
    Others -->|127.0.0.1:8790/mcp| MCP
    MCP --> Enforce --> DB
    UI --> DB
```

**Stack:** Electron 39 · React 18 · Tailwind CSS v4 · better-sqlite3 (WAL, FTS5) · `@cursor/sdk` 1.5.2 · `@modelcontextprotocol/sdk` 1.30 · Zod · Vitest

Die Oberfläche ist Familie zu Easy Writing: weiße Fläche, schwarze Linie, Invert für Auswahl. Farbe nur, wo sie Bedeutung trägt.

---

## Schnellstart

Voraussetzungen: Node.js 22+, npm, ein [Cursor](https://cursor.com)-Konto (für den Agent-Chat). Electron 39 nutzt dieselbe Node-22-ABI für `better-sqlite3`.

```bash
git clone https://github.com/renejes/apropos.git
cd apropos
npm install

npm test          # Unit-Tests (Node-ABI)
npm run smoke     # E2E gegen den MCP-HTTP-Server
npm start         # App (Electron-ABI + Dev-Server)
```

`better-sqlite3` ist ein natives Addon. `npm run abi:node` / `npm run abi:electron` schalten zwischen Tests und App um. `npm start` macht den Electron-Rebuild selbst.

In der App: Einstellungen → bei Cursor anmelden → benanntes Modell (nicht Auto) → **Neues Projekt** → Research oder Notebook.

### MCP für die IDE (optional)

Dieselbe App muss laufen, sonst ist Port 8790 tot. Config: `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "research-overview": {
      "url": "http://127.0.0.1:8790/mcp"
    }
  }
}
```

Kein `"type"`-Feld. **Agent-Modus**, nicht Chat. Allowlist: `.cursor/permissions.json`. Arbeitsvertrag Research: [`.cursor/rules/transparent-research.mdc`](.cursor/rules/transparent-research.mdc). Der WebSearch-Hook fragt `GET /ingest/search-gate`; ist die App tot, darf die Suche durch (Fail-open).

Die MCP-Server-ID bleibt `research-overview`, damit bestehende Cursor-Configs weiterlaufen. Datenbank und Agent-Workspaces liegen unter Application Support / APPDATA `apropos`.

stdio (Claude Desktop) als Fallback in den Einstellungen. Alle Clients teilen dieselbe SQLite (WAL).

---

## MCP-Tools (Auszug)

| Tool | Zweck |
|---|---|
| `draft_research_brief` / `adopt_research_brief` | Blickwinkel, bevor gesucht wird (Research) |
| `list_corpus` / `search_documents` / `read_document` | Seed-PDFs, YouTube-Transkripte, abgerufene Texte |
| `list_related_research` / `read_related_document` / `import_related_source` | In verknüpfte Research-Projekte schauen; Kopie landet pending |
| `read_project_notes` / `append_project_notes` | Notizen einer Teilfrage (`sub_question_id`, Untertab auf dem Agent-Desk). Ohne id: Pad ohne Teilfrage (`NOTES.md` unter Plan). Kein Beleg |
| `search_biblio` / `propose_biblio` | DOI bei Crossref nachschlagen; Vorschlag auf den Human Desk. Übernehmen nur du |
| `fetch_source` / `add_source` / `log_extraction` / `exclude_source` | Quellen & Zweitzitate mit erzwungener Provenienz (Text-Anker oder Offsets), Methodik/$N$ & Retraction-Check |
| `link_claim_to_source` | Aussagen (Claims) mit Quelle + verifizierter Belegstelle verknüpfen (`supports` / `contrasts`) |
| `save_note` / `list_notes` / `update_note` | Notebook-Notizen (Offsets schneidet der Server) |
| `list_artifacts` | Dateien unter `artifacts/` |
| `plan_research` / `assign_source` / `get_coverage_gaps` / `next_round` | Teilfragen (`n:m`-Zuordnung), Lücken, Sättigung |
| `search_zotero` / `ingest_zotero_pdf` | Optional: Lokale Zotero-Bibliothek; PDF in den Korpus, Citekey bleibt |
| `search_literature` | OpenAlex, Crossref, Europe PMC, Semantic Scholar, OpenAIRE (+ optional `pubmed`, `arxiv`, zweisprachig `query` + `query_en`) |
| `snowball_literature` | Rückwärts und vorwärts an einer übernommenen DOI |
| `reflect_search` | Lage nach einer Suchwelle |
| `sync_to_penwright` | Kopiert übernommene PDFs nach `sources/` und schreibt `references.bib` plus `apropos-dossier.md` |
| `export_bibliography` | BibTeX oder RIS nur aus `human_signed` (ohne zurückgezogene Arbeiten) |
| `export_to_zotero` | Übernommene Quellen in die lokale Bibliothek |
| `export_easy_writing` / `export_writing_pack` | Easy-Writing-Ordner bzw. Markdown-Schreibpaket |

Prompts sind zusätzlich als Werkzeuge gespiegelt (`start_transparent_research` …), weil die meisten Clients Prompts nicht ausführen.

---

## Verifikations-Leiter (Research)

1. **Deterministisch** — Quote-in-Source am gespeicherten Text.
2. **Geblindete KI-Prüfung** — neue Session sieht nur Aussage + Quelltext.
3. **Cross-Client** (optional).
4. **Mensch-Sign-off** — nur in der App, append-only `event_log`.

---

## Projektstruktur

```
src/main/core/        DB, Repo, Enforcement, Cursor-Agent, Notizen, YouTube
src/main/mcp/         MCP-Server, HTTP, stdio, Such-Gate
src/preload/          Typisierte IPC-Brücke
src/renderer/         React-UI: Chat, Plan, Arbeitstisch, Bericht, NotebookView
.cursor/              mcp.json, permissions.json, hooks.json, Rule
skills/               Claude-Code-Skill + Such-Ingest-Hook
documentation/        Plan, Status, Next Steps, Notebook-Verdrahtung · Archiv in done/
HANDOVER.md           Einstieg für einen neuen Chat / Contributor
```

---

## Dokumentation

| Dokument | Inhalt |
|---|---|
| [HANDOVER.md](HANDOVER.md) | Kurz: Produkt, Regeln, Fallstricke — für den nächsten Chat |
| [01 Implementation-Plan](documentation/01-implementationplan.md) | Architektur und Phasen (A/B/E–I gebaut) |
| [02 Projekt-Status](documentation/02-project-status.md) | Aktueller Stand der Anwendung |
| [03 Next Steps](documentation/03-next-steps.md) | Echter Modell-Lauf (Research) |
| [08 Notebook](documentation/08-notebook.md) | Unterschiede Research/Notebook, Dateien, Gates |
| [09 Research-Audit & Roadmap](documentation/09-research-audit-und-roadmap.md) | Systematisches Audit & Umsetzung der Phasen 1–3 (Zitier-Integrität, PDF/Suche, Retraction-Guard, Synthese-Matrix, Text-Anker) |
| Archiv | [04](documentation/done/04-feasability.md) · [05](documentation/done/05-market-research.md) · [06](documentation/done/06-eigene-research-engine.md) · [07](documentation/done/07-clients.md) |

```bash
npm run typecheck
npm run abi:node && npm test
npm run smoke
```

---

## Im selben Schreibtisch

| App | Rolle | Lizenz |
|---|---|---|
| **[apROPos](https://github.com/renejes/apropos)** (diese) | Research + Notebook, Provenienz, Sign-off, Schreibpaket | GPL-3.0-or-later |
| **[Easy Writing](https://github.com/renejes/easy-writing)** | Schreiben in Markdown/MDX, Zitate, Fußnoten, Export | MIT |
| **[Penwright](https://github.com/renejes/penwright)** | Setzen und Design in Typst, Live-Preview, Print-PDF | [PolyForm Strict](https://github.com/renejes/penwright#license) |

---

## Lizenz

[GNU GPL v3 oder später](LICENSE) — Copyright (c) 2026 René Jesser.

Die Prüflogik bleibt nachlesbar. GPL verhindert, dass jemand den Code nimmt, die App schließt und als proprietäres Produkt weiterverkauft, ohne den Quelltext offenzulegen.

**Verkaufen:** GPL verbietet Verkauf nicht. Wer die App unter GPL bekommt, darf sie weitergeben — inklusive Quelltext. Ein klassisches Produktgeschäft (Lizenz kaufen, Binary behalten, niemandem den Code geben) ist GPL allein **nicht**. Der übliche Weg als alleiniger Copyright-Inhaber: **Dual-Lizenz** — diese GPL-Fassung bleibt öffentlich; eine kommerzielle Lizenz für Kunden, die kein Copyleft wollen. Dafür keine fremden Beiträge ohne Contributor License Agreement annehmen.

`@cursor/sdk` unterliegt den [Cursor-Nutzungsbedingungen](https://cursor.com/terms-of-service) (proprietär). Dafür gibt es in der LICENSE eine zusätzliche Erlaubnis nach GPL §7, damit das Linken mit dem SDK die GPL-Fassung dieses Repos nicht bricht.

Fragen, Issues und Pull Requests willkommen. PRs ohne CLA können die Dual-Lizenz später erschweren.
