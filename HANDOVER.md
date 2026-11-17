# Handover — apROPos

> Kontext für einen neuen Chat. Stand: **2026-09-18**.
> Danach ohne die Git-History lesen zu müssen weiterarbeiten können.

**Zuerst lesen:** [02 Status](documentation/02-project-status.md) · [08 Notebook](documentation/08-notebook.md) · [09 Research-Audit & Roadmap](documentation/09-research-audit-und-roadmap.md) · bei Research-Läufen [03](documentation/03-next-steps.md).

---

## 1. Was das Produkt ist

Local-first **Electron-App**. Die KI (Cursor-Abo, `@cursor/sdk`) arbeitet **in der App**. SQLite auf der Platte ist die Wahrheit; Modelle laufen in der Cursor-Cloud.

**Problem:** Deep-Research-Berichte haben oft valide Links, aber schwache faktische Deckung (39–77 %, fällt mit der Tool-Call-Zahl; arXiv 2605.06635).

**Leitprinzip:** KI-Einträge sind *zu verifizierende Behauptungen*. Sign-off nur in der UI — **kein Werkzeug setzt `human_signed`**.

**Zwei Projektarten** (`projects.kind`):

- **Research** — Brief, Offset-Zitate, Lücken, Arbeitstisch, Sign-off, Easy-Writing-Export. Vertrag unverändert. Besitzt den Korpus. Darf in verknüpfte Research-Projekte schauen (`research_links`). Arbeitsnotizen: `NOTES.md` unter Plan, kein Beleg. Bibliografie: Citekey/Typ auf dem Human Desk; DOI-Vorschläge der KI, Übernehmen nur UI.
- **Notebook** — Chat, bearbeitbare Markdown-Notizen, HTML unter `artifacts/`. Kein Brief. Kann den Korpus eines Research **lesen** (`linked_research_id`), ohne ihn zu besitzen.

Zielgruppe Research: akademisch *und* Business. Notebook: Quellenarbeit ohne Forschungs-Gate.

**Lizenz:** GPL-3.0-or-later. Copyright René Jesser. Ein späterer Verkauf geht über **Dual-Lizenz** (GPL bleibt, kommerzielle Lizenz daneben), solange keine fremden Beiträge ohne CLA angenommen werden — nicht über „GPL statt MIT, dann ist Verkaufen einfacher“. Siehe README.

---

## 2. Die drei Erzwingungen (Research) — das ist der Kern

Alles andere ist Infrastruktur. In `services/research.ts`, unter MCP und Agent.

### (a) Zitat unfälschbar

`fetch_source` / `read_document` speichert Text. `add_source` bekommt Offsets — **der Server schneidet**. Scan/Paywall: `verbatim_quote` ohne `document_id`.

### (b) Vollständigkeit

Weitere `fetch_source`, solange zu viele Volltexte ungelesen sind (Arbeitsbuffer aus Plan-Lücke, Floor 2, Ceiling `ROP_MAX_PENDING` Default 8). Uploads zählen nicht. Hooks in Subagenten feuern nicht verlässlich — deshalb der Server.

### (c) Tiefe

Teilfragen, `get_coverage_gaps` (Zählung), `next_round` (Sättigung), Bericht erst ohne blockierende Lücken.

**Notebook:** Brief- und Lage-Gates sind no-op. Offset-Notizen (`services/notes.ts`) gelten weiter. Research-Gates nicht „aufweichen“. Verknüpftes Notebook: Korpus nur lesen (`corpus_owned_by_research`).

---

## 3. Alltagsweg und MCP

| | **In-App-Agent** | **Fremdclient** |
|---|---|---|
| Wer | Cursor-SDK, Preamble + Tools nach `kind` | IDE / Goose / Claude Code → `127.0.0.1:8790/mcp` |
| Modell | Cursor-Katalog (Abo, WebSearch) | das des Clients |

Eine Werkzeugdefinition (`mcp/server.ts`). Filter nur beim Spawn (`notebook-tools.ts`). Ollama-Engine in der App entfernt. `ResearchEngine` + `FakeProvider` = Testharness.

`create_project` akzeptiert optionales `linked_research_id` (nur `kind=notebook`). Bestehendes leeres Notebook: `link_notebook_to_research`.

---

## 4. Stack und Landkarte

**Electron · React 18 · Tailwind v4 · better-sqlite3 (WAL lokal / DELETE im Sync-Ordner, FTS5) · `@cursor/sdk` 1.0.28 · MCP SDK 1.30 · Zod · Vitest · pdfjs-dist (Leser)**

Schema **v24**. Tests **420**.

```
src/main/core/
  db.ts, repo.ts, paths.ts, data-root.ts, data-lock.ts
  services/research.ts          Research-Enforcement + Korpus-Auflösung
  services/related-research.ts  Gerichtete Links, Lesen, Import als pending
  services/project-notes.ts     NOTES.md — Arbeitsnotizen, kein Beleg
  services/biblio.ts            Citekey, BibTeX, DOI-Vorschlag (Crossref)
  services/projects.ts          Anlegen, Link, Löschen mit Notebook-Guard
  services/notes.ts             Notizen + Offset-Schnitt
  services/reader.ts            Datei am Dokument (PDF ja/nein, fehlt)
  services/youtube.ts           Captions → Korpus
  services/artifacts.ts         artifacts/ lesen
  agent/host.ts                 Spawn, Preamble, Tool-Filter
  agent/workspace.ts            inbox/ notes/ artifacts/ unter defaultAgentRoot
src/renderer/.../ProjectView.tsx, PlanTab.tsx, DeskTab.tsx, NotebookView.tsx, DocumentReader.tsx
```

**Regel 1:** Neue Schreibpfade rufen Services, nie `repo.*` für Enforcement-Dinge.

**Regel 2:** Fehlerantworten tragen sich selbst (`FEHLER` + `next_action` Imperativ). `ServiceError` erzwingt den Hinweis.

---

## 5. Fallstricke

| Problem | Abhilfe |
|---|---|
| `whenReady` undefined | `ELECTRON_RUN_AS_NODE` in der Shell → `env -u ELECTRON_RUN_AS_NODE npm run dev` |
| `NODE_MODULE_VERSION` | `npm run abi:node` Tests, `npm run abi:electron` App; `npm start` rebuilded Electron |
| Notebook-Agent sieht Research-Tools | Filter in `spawnAgent`, nicht den Bridge-Cache nach kind splitten |
| YouTube leer | Keine Captions → Fehler, nicht speichern |
| HTML-Preview unsicher | iframe ohne `allow-same-origin` |
| YOLO zu locker | Briefing bleibt; YOLO erst nach Adoption. Notizen nur per Button |
| SQLite + Dropbox | Journal DELETE + `lock.json`; nicht zwei Rechner gleichzeitig |

```bash
npm run typecheck
npm run abi:node && npm test
npm run smoke
```

---

## 6. Nicht neu aufrollen

Gestrichen: generischer Ollama-Chat, Auth/Tunnel, Abo-Modelle fremder Anbieter in der eigenen App, MCP Sampling/Roots, Zotero als Source of Truth, Open-Notebook-Fork, Podcasts in v1, PDF-Annotationen, zweiter Katalog, Cloud-API/OAuth, gleichzeitiges Arbeiten.

Bewusst: WebSearch darf **entdecken**, Bericht nur aus `documents`. Suche über akademische APIs (DOI). Ein Extraktor, lokal. Easy Writing = `.bib` + `[@citekey]` aus dieser Plattform.

---

## 7. Nächste Arbeit

1. **Spike 1** — echter Research-Lauf, benanntes Modell: [03](documentation/03-next-steps.md).
2. Notebook-Modell-Lauf **danach** (ob `save_note` mit Offsets kommt).
3. Phase C (`disallowedTools`) blockiert Spike 1 nicht.

PDF-Leser, Notebook↔Research-Kopplung, verwandte Research-Projekte, Seed-PDFs, Arbeitstisch und Datenordner/Sync sind **gebaut**, nicht der nächste Spike.

---

## 8. Datenordner und Sync

Einstellungen: **Datenordner wählen** (nativer Dialog). Der Ordner darf in Dropbox, Google Drive for Desktop, iCloud oder lokal liegen. Kein Cloud-API.

- Pointer: `~/Library/Application Support/apropos/data-root.json` (OS-Default bleibt der Anker pro Rechner).
- Inhalt des Roots: `research.db`, `agent-workspaces/`, `agent-settings.json`, `settings.json` (`cloudSynced`), `lock.json`.
- Cloud-Pfad oder Häkchen „wird synchronisiert“ → `journal_mode=DELETE` (kein WAL auf Sync-Ordnern).
- `lock.json` `{ hostname, pid, startedAt, appVersion }`. Anderer Host → App startet nicht schreibend; „Lock ignorieren“ nur nach Crash. Gleicher Host + toter PID: übernehmen. Beenden: Checkpoint, Close, Lock löschen.
- Nicht zwei geöffnete Apps auf denselben Dateien. Erst Sync abwarten, dann den anderen Rechner starten.
- `ROP_DATA_DIR` / `defaultAgentRoot` ehren den gewählten Root. `easy_writing_dir` bleibt ein Pfad pro Research, nicht zwingend unter dem Root.

---

## 9. Zusammenarbeit mit René

Deutsch in UI und Kommentaren. Autonomie, dann gemeinsames Review. Belegte Aussagen. UI: hell, Tailwind, Material Symbols, keine Schatten, Farbe nur für Status.

Bauen → typecheck + tests + smoke → bei UI die App starten.
