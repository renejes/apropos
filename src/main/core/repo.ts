import { randomUUID, createHash } from 'crypto'
import type { DB } from './db'
import { nowIso } from './db'
import { buildFtsMatchQuery, extractCorpusTerms, findTextMatches } from '../../shared/corpus-search'
import {
  boundaryExclusionMessage,
  isAbstractRole,
  isBoundarySubtype,
  type BoundarySubtype,
  type LiteratureSlot,
  type ScreeningAssessmentRecord,
} from '../../shared/literature-boundary'
import type {
  ChatMessage,
  Claim,
  ExcludedSource,
  ScreeningCandidate,
  ScreeningStatus,
  SearchLogEntry,
  SearchReflection,
  SearchNextAction,
  ClaimSourceLink,
  ConfidenceLevel,
  EventLogEntry,
  Extraction,
  Project,
  ProjectMode,
  ProjectState,
  ProjectSummary,
  ReportVersion,
  Review,
  ReviewStatus,
  Source,
  SourceSynthesis,
  SynthesisQuote,
  StudyDesign,
  PeerReviewStatus,
  SupportType,
  UncertaintyFlag,
  Verdict,
  VerificationStatus,
  ReviewerType,
  SubQuestion,
  SubQuestionStatus,
  ResearchRound,
  FetchedDocument,
  DocumentStatus,
  DocumentOrigin,
  DocumentSearchHit,
  EngineRun,
  EngineRunStatus,
  Mark,
  MarkEntityType,
  VisualEdge,
  VisualLayoutKind,
  VisualNode,
  VisualNodeKind,
  VisualRelation,
  VisualScope,
  VisualVersion,
  ResearchBrief,
  ResearchFrame,
  BriefDeliverable,
  BriefDiscipline,
  BriefStatus,
  SourceKind,
  BibEntryType,
  BiblioSuggestion,
  BiblioSuggestionStatus,
  BiblioFoundVia,
  ProjectKind,
  Note,
  NoteCitation,
  NoteOrigin,
  Carrier,
  CarrierKind,
  CarrierProfile,
  CarrierEvidenceBasis,
  CarrierSignal,
  CarrierSignalKind,
  CarrierSignalOrigin,
  DocumentContext,
  DocumentRole,
  DiscoveryMethod,
  CarrierWatchlistEntry,
  WatchlistKind,
} from '../../shared/types'
import { pendingBriefDraft } from '../../shared/plan'

/**
 * Datenzugriff + Append-only-Event-Log.
 * WICHTIG (Leitprinzip aus documentation/01): KI-Einträge werden nie als
 * Wahrheit gespeichert, sondern als zu verifizierende Behauptungen mit Status.
 * `human_signed` ist AUSSCHLIESSLICH über signSourceHuman() erreichbar (UI/IPC),
 * nie über einen MCP-Tool-Pfad.
 */
export class Repo {
  constructor(private db: DB) {}

  /**
   * Mehrschritt-Mutationen atomar ausführen.
   * `immediate` erzwingt BEGIN IMMEDIATE statt BEGIN DEFERRED — sonst startet die
   * Transaktion als Leser und kann beim ersten Schreibversuch mit
   * SQLITE_BUSY_SNAPSHOT scheitern, ohne dass busy_timeout greift (mehrprozess:
   * Electron-App + stdio-Server auf derselben Datei).
   */
  private tx<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  /** Für die Service-Schicht: mehrere Repo-Aufrufe als eine Einheit (BEGIN IMMEDIATE). */
  runInTransaction<T>(fn: () => T): T {
    return this.tx(fn)
  }

  // ---------- Event-Log ----------
  logEvent(projectId: string | null, actor: string, eventType: string, payload: unknown): void {
    this.db
      .prepare(
        `INSERT INTO event_log (project_id, actor, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(projectId, actor, eventType, JSON.stringify(payload ?? {}), nowIso())
  }

  listEvents(projectId: string, limit = 500): EventLogEntry[] {
    return this.db
      .prepare(`SELECT * FROM event_log WHERE project_id = ? ORDER BY seq DESC LIMIT ?`)
      .all(projectId, limit) as EventLogEntry[]
  }

  // ---------- Projekte ----------
  createProject(input: {
    title: string
    research_question: string
    mode: ProjectMode
    policy_preset?: string | null
    kind?: ProjectKind
    linked_research_id?: string | null
    actor: string
  }): Project {
    const id = randomUUID()
    const ts = nowIso()
    const kind: ProjectKind = input.kind === 'notebook' ? 'notebook' : 'research'
    const linked = kind === 'notebook' ? (input.linked_research_id ?? null) : null
    this.db
      .prepare(
        `INSERT INTO projects (id, title, research_question, mode, policy_preset, kind, linked_research_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.title, input.research_question, input.mode, input.policy_preset ?? null, kind, linked, ts, ts)
    this.logEvent(id, input.actor, 'project.created', { title: input.title, mode: input.mode, kind, linked_research_id: linked })
    return this.getProject(id)!
  }

  getProject(id: string): Project | undefined {
    const row = this.db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
    return row ? mapProject(row) : undefined
  }

  touchProject(id: string): void {
    this.db.prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`).run(nowIso(), id)
  }

  setEasyWritingDir(projectId: string, dir: string | null, actor: string): void {
    if (!this.getProject(projectId)) return
    this.db
      .prepare(`UPDATE projects SET easy_writing_dir = ?, updated_at = ? WHERE id = ?`)
      .run(dir, nowIso(), projectId)
    this.logEvent(projectId, actor, 'project.easy_writing_dir', { dir })
  }

  setPenwrightDir(projectId: string, dir: string | null, actor: string): void {
    if (!this.getProject(projectId)) return
    this.db
      .prepare(`UPDATE projects SET penwright_dir = ?, updated_at = ? WHERE id = ?`)
      .run(dir, nowIso(), projectId)
    this.logEvent(projectId, actor, 'project.penwright_dir', { dir })
  }

  setLinkedResearchId(notebookId: string, researchId: string | null, actor: string): void {
    if (!this.getProject(notebookId)) return
    this.db
      .prepare(`UPDATE projects SET linked_research_id = ?, updated_at = ? WHERE id = ?`)
      .run(researchId, nowIso(), notebookId)
    this.logEvent(notebookId, actor, 'project.linked_research', { linked_research_id: researchId })
  }

  listNotebooksLinkedTo(researchId: string): Project[] {
    const rows = this.db
      .prepare(`SELECT * FROM projects WHERE linked_research_id = ? ORDER BY updated_at DESC`)
      .all(researchId) as ProjectRow[]
    return rows.map(mapProject)
  }

  addResearchLink(fromProjectId: string, toProjectId: string, actor: string): { id: string; created: boolean } {
    const existing = this.db
      .prepare(`SELECT id FROM research_links WHERE from_project_id = ? AND to_project_id = ?`)
      .get(fromProjectId, toProjectId) as { id: string } | undefined
    if (existing) return { id: existing.id, created: false }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO research_links (id, from_project_id, to_project_id, created_at, created_by)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, fromProjectId, toProjectId, nowIso(), actor)
    this.touchProject(fromProjectId)
    this.logEvent(fromProjectId, actor, 'research.linked', { to_project_id: toProjectId, link_id: id })
    return { id, created: true }
  }

  removeResearchLink(fromProjectId: string, toProjectId: string, actor: string): boolean {
    const row = this.db
      .prepare(`SELECT id FROM research_links WHERE from_project_id = ? AND to_project_id = ?`)
      .get(fromProjectId, toProjectId) as { id: string } | undefined
    if (!row) return false
    this.db.prepare(`DELETE FROM research_links WHERE id = ?`).run(row.id)
    this.touchProject(fromProjectId)
    this.logEvent(fromProjectId, actor, 'research.unlinked', { to_project_id: toProjectId, link_id: row.id })
    return true
  }

  hasResearchLink(fromProjectId: string, toProjectId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM research_links WHERE from_project_id = ? AND to_project_id = ?`)
      .get(fromProjectId, toProjectId)
    return Boolean(row)
  }

  listResearchLinkTargetIds(fromProjectId: string): string[] {
    const rows = this.db
      .prepare(`SELECT to_project_id FROM research_links WHERE from_project_id = ? ORDER BY created_at ASC`)
      .all(fromProjectId) as Array<{ to_project_id: string }>
    return rows.map((r) => r.to_project_id)
  }

  deleteProject(projectId: string, actor: string): boolean {
    const project = this.getProject(projectId)
    if (!project) return false
    this.tx(() => {
      // Optionale FKs ohne CASCADE würden das Löschen sonst mit SQLITE_CONSTRAINT abbrechen.
      this.db.prepare(`UPDATE sources SET sub_question_id = NULL, document_id = NULL WHERE project_id = ?`).run(projectId)
      this.db
        .prepare(`UPDATE extractions SET document_id = NULL WHERE source_id IN (SELECT id FROM sources WHERE project_id = ?)`)
        .run(projectId)
      this.db
        .prepare(`UPDATE claim_source_links SET document_id = NULL WHERE claim_id IN (SELECT id FROM claims WHERE project_id = ?)`)
        .run(projectId)
      this.db.prepare(`UPDATE report_versions SET visual_version_id = NULL WHERE project_id = ?`).run(projectId)
      this.db.prepare(`UPDATE visual_versions SET parent_version_id = NULL WHERE project_id = ?`).run(projectId)
      this.db.prepare(`UPDATE search_reflections SET sub_question_id = NULL WHERE project_id = ?`).run(projectId)
      this.db
        .prepare(
          `DELETE FROM reviews
           WHERE (entity_type = 'source' AND entity_id IN (SELECT id FROM sources WHERE project_id = @p))
              OR (entity_type = 'claim' AND entity_id IN (SELECT id FROM claims WHERE project_id = @p))
              OR (entity_type = 'claim_source_link' AND entity_id IN
                   (SELECT l.id FROM claim_source_links l JOIN claims c ON c.id = l.claim_id WHERE c.project_id = @p))
              OR (entity_type = 'report_version' AND entity_id IN (SELECT id FROM report_versions WHERE project_id = @p))`
        )
        .run({ p: projectId })
      this.db
        .prepare(
          `DELETE FROM uncertainty_flags
           WHERE (entity_type = 'source' AND entity_id IN (SELECT id FROM sources WHERE project_id = @p))
              OR (entity_type = 'claim' AND entity_id IN (SELECT id FROM claims WHERE project_id = @p))
              OR (entity_type = 'project' AND entity_id = @p)`
        )
        .run({ p: projectId })
      this.db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId)
    })
    this.logEvent(projectId, actor, 'project.deleted', { title: project.title })
    return true
  }

  listProjects(): ProjectSummary[] {
    return this.db
      .prepare(
        `SELECT p.*,
           (SELECT COUNT(*) FROM sources s WHERE s.project_id = p.id) AS source_count,
           (SELECT COUNT(*) FROM sources s WHERE s.project_id = p.id AND s.review_status = 'pending') AS pending_count,
           (SELECT COUNT(*) FROM sources s WHERE s.project_id = p.id AND s.review_status = 'human_signed') AS signed_count,
           (SELECT COUNT(*) FROM claims c WHERE c.project_id = p.id) AS claim_count,
           (SELECT COUNT(*) FROM report_versions r WHERE r.project_id = p.id) AS version_count,
           (SELECT COUNT(*) FROM notes n WHERE n.project_id = p.id) AS note_count
         FROM projects p ORDER BY p.updated_at DESC`
      )
      .all()
      .map((row) => mapProjectSummary(row as ProjectSummaryRow))
  }

  // ---------- Quellen ----------
  addSource(input: {
    project_id: string
    url: string
    title: string
    retrieval_method: string
    accessed_at: string
    reason: string
    extraction: string
    contribution: string
    verbatim_quote: string
    quote_locator?: string | null
    confidence?: ConfidenceLevel | null
    sub_question_id?: string | null
    sub_question_ids?: string[]
    document_id?: string | null
    quote_start?: number | null
    quote_end?: number | null
    doi?: string | null
    authors_json?: string | null
    year?: number | null
    venue?: string | null
    volume?: string | null
    issue?: string | null
    pages?: string | null
    publisher?: string | null
    place?: string | null
    edition?: string | null
    editors_json?: string | null
    booktitle?: string | null
    entry_type?: BibEntryType | null
    citekey?: string | null
    source_kind?: SourceKind | null
    study_design?: StudyDesign | null
    sample_size?: number | null
    sample_description?: string | null
    peer_reviewed?: PeerReviewStatus | null
    is_retracted?: 0 | 1
    retraction_note?: string | null
    context_id?: string | null
    carrier_id?: string | null
    actor: string
  }): Source {
    const id = randomUUID()
    const createdAt = nowIso()
    const sqIds = [
      ...new Set(
        [...(input.sub_question_ids ?? []), input.sub_question_id ?? '']
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    ]
    const primarySq = sqIds[0] ?? null
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO sources (id, project_id, url, title, retrieval_method, accessed_at,
             reason, extraction, contribution, verbatim_quote, quote_locator,
             confidence, sub_question_id, document_id, quote_start, quote_end,
             doi, authors_json, year, venue, volume, issue, pages, publisher, place, edition, editors_json, booktitle,
             entry_type, citekey, source_kind,
             study_design, sample_size, sample_description, peer_reviewed, is_retracted, retraction_note,
             context_id, carrier_id,
             review_status, created_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        )
        .run(
          id,
          input.project_id,
          input.url,
          input.title,
          input.retrieval_method,
          input.accessed_at,
          input.reason,
          input.extraction,
          input.contribution,
          input.verbatim_quote,
          input.quote_locator ?? null,
          input.confidence ?? null,
          primarySq,
          input.document_id ?? null,
          input.quote_start ?? null,
          input.quote_end ?? null,
          input.doi ?? null,
          input.authors_json ?? null,
          input.year ?? null,
          input.venue ?? null,
          input.volume ?? null,
          input.issue ?? null,
          input.pages ?? null,
          input.publisher ?? null,
          input.place ?? null,
          input.edition ?? null,
          input.editors_json ?? null,
          input.booktitle ?? null,
          input.entry_type ?? null,
          input.citekey ?? null,
          input.source_kind ?? null,
          input.study_design ?? null,
          input.sample_size ?? null,
          input.sample_description ?? null,
          input.peer_reviewed ?? null,
          input.is_retracted ?? 0,
          input.retraction_note ?? null,
          input.context_id ?? null,
          input.carrier_id ?? null,
          createdAt,
          input.actor
        )
      const insSq = this.db.prepare(
        `INSERT OR IGNORE INTO source_sub_questions (source_id, sub_question_id, created_at) VALUES (?, ?, ?)`
      )
      for (const sqId of sqIds) {
        insSq.run(id, sqId, createdAt)
      }
      this.touchProject(input.project_id)
      this.logEvent(input.project_id, input.actor, 'source.added', { source_id: id, url: input.url, title: input.title, sub_question_ids: sqIds })
    })
    return this.stampBoundarySlots(id)
  }

  private hydrateSources(rows: Source[]): Source[] {
    if (rows.length === 0) return []
    const bySource = new Map<string, string[]>()
    const placeholders = rows.map(() => '?').join(', ')
    const links = this.db
      .prepare(
        `SELECT source_id, sub_question_id, literature_slot, boundary_subtype, evidence_quality_score, nuance_summary
         FROM source_sub_questions
         WHERE source_id IN (${placeholders})
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(...rows.map((r) => r.id)) as Array<{
      source_id: string
      sub_question_id: string
      literature_slot: string | null
      boundary_subtype: string | null
      evidence_quality_score: number | null
      nuance_summary: string | null
    }>
    const boundaryBySource = new Map<string, NonNullable<Source['boundary_slots']>>()
    for (const link of links) {
      const list = bySource.get(link.source_id) ?? []
      if (!list.includes(link.sub_question_id)) list.push(link.sub_question_id)
      bySource.set(link.source_id, list)
      if (link.literature_slot === 'boundary' && isBoundarySubtype(link.boundary_subtype) && link.nuance_summary?.trim()) {
        const slots = boundaryBySource.get(link.source_id) ?? []
        slots.push({
          sub_question_id: link.sub_question_id,
          boundary_subtype: link.boundary_subtype,
          evidence_quality_score: link.evidence_quality_score ?? 0,
          nuance_summary: link.nuance_summary.trim(),
        })
        boundaryBySource.set(link.source_id, slots)
      }
    }
    return rows.map((row) => {
      const list = bySource.get(row.id) ?? []
      if (row.sub_question_id && !list.includes(row.sub_question_id)) {
        list.unshift(row.sub_question_id)
      }
      const boundary = boundaryBySource.get(row.id)
      return {
        ...row,
        sub_question_id: list[0] ?? row.sub_question_id ?? null,
        sub_question_ids: list,
        boundary_slots: boundary && boundary.length > 0 ? boundary : undefined,
      }
    })
  }

  getSource(id: string): Source | undefined {
    const row = this.db.prepare(`SELECT * FROM sources WHERE id = ?`).get(id) as Source | undefined
    return row ? this.hydrateSources([row])[0] : undefined
  }

  listSources(projectId: string): Source[] {
    const rows = this.db
      .prepare(`SELECT * FROM sources WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as Source[]
    return this.hydrateSources(rows)
  }

  /** Deterministische Check-Ergebnisse (Verifikations-Ebene 1) festhalten. */
  setSourceChecks(
    id: string,
    checks: { urlResolved: boolean | null; quoteVerified: boolean | null; quoteMatchScore: number | null },
    actor: string
  ): void {
    const src = this.getSource(id)
    if (!src) throw new Error(`source ${id} not found`)
    this.db
      .prepare(
        `UPDATE sources SET url_resolved = ?, quote_verified = ?, quote_match_score = ?,
           review_status = CASE WHEN review_status = 'pending' THEN 'ai_checked' ELSE review_status END
         WHERE id = ?`
      )
      .run(
        checks.urlResolved == null ? null : checks.urlResolved ? 1 : 0,
        checks.quoteVerified == null ? null : checks.quoteVerified ? 1 : 0,
        checks.quoteMatchScore,
        id
      )
    this.logEvent(src.project_id, actor, 'source.checked', { source_id: id, ...checks })
  }

  /** Menschlicher Sign-off — bewusst NUR über IPC/UI erreichbar, nie via MCP. Atomar. */
  signSourceHuman(id: string, verdict: 'human_signed' | 'rejected', note: string | null, reviewer: string): void {
    this.tx(() => {
      const src = this.getSource(id)
      if (!src) throw new Error(`source ${id} not found`)
      this.db.prepare(`UPDATE sources SET review_status = ? WHERE id = ?`).run(verdict, id)
      this.addReview({
        entity_type: 'source',
        entity_id: id,
        reviewer_type: 'human',
        reviewer_id: reviewer,
        verdict: verdict === 'human_signed' ? 'approved' : 'rejected',
        confidence: null,
        evidence_span: null,
        source_snapshot_hash: null,
        note,
        method: 'ui_signoff',
      })
      this.touchProject(src.project_id)
      this.logEvent(src.project_id, reviewer, 'source.human_signoff', { source_id: id, verdict, note })
    })
  }

  setSourceReviewStatus(id: string, status: ReviewStatus, actor: string): void {
    const src = this.getSource(id)
    if (!src) throw new Error(`source ${id} not found`)
    this.db.prepare(`UPDATE sources SET review_status = ? WHERE id = ?`).run(status, id)
    this.logEvent(src.project_id, actor, 'source.status_changed', { source_id: id, status })
  }

  // ---------- Extraktionen ----------
  addExtraction(input: {
    source_id: string
    reasoning_freetext: string
    extracted_fact: string
    verbatim_quote: string
    quote_locator?: string | null
    document_id?: string | null
    quote_start?: number | null
    quote_end?: number | null
    actor: string
  }): Extraction {
    const src = this.getSource(input.source_id)
    if (!src) throw new Error(`source ${input.source_id} not found`)
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO extractions (id, source_id, reasoning_freetext, extracted_fact, verbatim_quote, quote_locator, document_id, quote_start, quote_end, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.source_id,
        input.reasoning_freetext,
        input.extracted_fact,
        input.verbatim_quote,
        input.quote_locator ?? null,
        input.document_id ?? null,
        input.quote_start ?? null,
        input.quote_end ?? null,
        nowIso()
      )
    this.logEvent(src.project_id, input.actor, 'extraction.added', {
      extraction_id: id,
      source_id: input.source_id,
      document_id: input.document_id ?? null,
      quote_start: input.quote_start ?? null,
      quote_end: input.quote_end ?? null,
    })
    return this.db.prepare(`SELECT * FROM extractions WHERE id = ?`).get(id) as Extraction
  }

  listExtractions(projectId: string): Extraction[] {
    return this.db
      .prepare(
        `SELECT e.* FROM extractions e JOIN sources s ON s.id = e.source_id
         WHERE s.project_id = ? ORDER BY e.created_at ASC`
      )
      .all(projectId) as Extraction[]
  }

  // ---------- Claims & Links ----------
  addClaim(input: { project_id: string; claim_text: string; report_section?: string | null; actor: string }): Claim {
    const id = randomUUID()
    this.db
      .prepare(`INSERT INTO claims (id, project_id, claim_text, report_section, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, input.project_id, input.claim_text, input.report_section ?? null, nowIso())
    this.touchProject(input.project_id)
    this.logEvent(input.project_id, input.actor, 'claim.added', { claim_id: id })
    return this.db.prepare(`SELECT * FROM claims WHERE id = ?`).get(id) as Claim
  }

  getClaim(id: string): Claim | undefined {
    return this.db.prepare(`SELECT * FROM claims WHERE id = ?`).get(id) as Claim | undefined
  }

  listClaims(projectId: string): Claim[] {
    return this.db.prepare(`SELECT * FROM claims WHERE project_id = ? ORDER BY created_at ASC`).all(projectId) as Claim[]
  }

  linkClaimToSource(input: {
    claim_id: string
    source_id: string
    quote_span: string
    document_id?: string | null
    quote_start?: number | null
    quote_end?: number | null
    support_type: SupportType
    confidence?: ConfidenceLevel | null
    actor: string
  }): ClaimSourceLink {
    const claim = this.getClaim(input.claim_id)
    if (!claim) throw new Error(`claim ${input.claim_id} not found`)
    const src = this.getSource(input.source_id)
    if (!src) throw new Error(`source ${input.source_id} not found`)
    // Review-Finding: Cross-Projekt-Belegkanten verhindern
    if (claim.project_id !== src.project_id) {
      throw new Error(
        `claim ${input.claim_id} (Projekt ${claim.project_id}) und source ${input.source_id} (Projekt ${src.project_id}) gehören zu verschiedenen Projekten`
      )
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO claim_source_links (id, claim_id, source_id, quote_span, document_id, quote_start, quote_end, support_type, confidence, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.claim_id,
        input.source_id,
        input.quote_span,
        input.document_id ?? null,
        input.quote_start ?? null,
        input.quote_end ?? null,
        input.support_type,
        input.confidence ?? null,
        nowIso()
      )
    this.logEvent(claim.project_id, input.actor, 'claim.linked', {
      link_id: id,
      claim_id: input.claim_id,
      source_id: input.source_id,
      document_id: input.document_id ?? null,
      quote_start: input.quote_start ?? null,
      quote_end: input.quote_end ?? null,
    })
    return this.db.prepare(`SELECT * FROM claim_source_links WHERE id = ?`).get(id) as ClaimSourceLink
  }

  getLink(id: string): ClaimSourceLink | undefined {
    return this.db.prepare(`SELECT * FROM claim_source_links WHERE id = ?`).get(id) as ClaimSourceLink | undefined
  }

  listLinks(projectId: string): ClaimSourceLink[] {
    return this.db
      .prepare(
        `SELECT l.* FROM claim_source_links l JOIN claims c ON c.id = l.claim_id
         WHERE c.project_id = ? ORDER BY l.created_at ASC`
      )
      .all(projectId) as ClaimSourceLink[]
  }

  setLinkVerification(id: string, status: VerificationStatus, confidence: ConfidenceLevel | null, actor: string): void {
    const link = this.db.prepare(`SELECT * FROM claim_source_links WHERE id = ?`).get(id) as ClaimSourceLink | undefined
    if (!link) throw new Error(`link ${id} not found`)
    this.db
      .prepare(`UPDATE claim_source_links SET verification_status = ?, confidence = ? WHERE id = ?`)
      .run(status, confidence, id)
    const claim = this.getClaim(link.claim_id)
    this.logEvent(claim?.project_id ?? null, actor, 'link.verification_set', { link_id: id, status })
  }

  // ---------- Berichte ----------
  addReportVersion(input: {
    project_id: string
    content_markdown: string
    parent_version_id?: string | null
    change_summary?: string | null
    visual_version_id?: string | null
    mark_scope?: boolean
    actor: string
  }): ReportVersion {
    const id = randomUUID()
    const ts = nowIso()
    const hash = createHash('sha256')
      .update(`${input.project_id}\n${input.parent_version_id ?? ''}\n${ts}\n${input.content_markdown}`)
      .digest('hex')
      .slice(0, 16)
    this.db
      .prepare(
        `INSERT INTO report_versions (id, project_id, parent_version_id, content_markdown, snapshot_hash, change_summary,
           visual_version_id, mark_scope, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.parent_version_id ?? null,
        input.content_markdown,
        hash,
        input.change_summary ?? null,
        input.visual_version_id ?? null,
        input.mark_scope ? 1 : 0,
        ts,
        input.actor
      )
    this.touchProject(input.project_id)
    this.logEvent(input.project_id, input.actor, 'report.version_added', { version_id: id, snapshot_hash: hash })
    return this.db.prepare(`SELECT * FROM report_versions WHERE id = ?`).get(id) as ReportVersion
  }

  listReportVersions(projectId: string): ReportVersion[] {
    return this.db
      .prepare(`SELECT * FROM report_versions WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as ReportVersion[]
  }

  // ---------- Chat-Protokoll ----------
  addChatMessage(input: {
    project_id: string
    role: string
    content: string
    model_id?: string | null
    model_version?: string | null
    provider?: string | null
    turn_index?: number | null
    actor: string
  }): ChatMessage {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, project_id, role, content, model_id, model_version, provider, turn_index, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.role,
        input.content,
        input.model_id ?? null,
        input.model_version ?? null,
        input.provider ?? null,
        input.turn_index ?? null,
        nowIso()
      )
    this.logEvent(input.project_id, input.actor, 'chat.logged', { message_id: id, role: input.role })
    return this.db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(id) as ChatMessage
  }

  listChatMessages(projectId: string): ChatMessage[] {
    return this.db
      .prepare(`SELECT * FROM chat_messages WHERE project_id = ? ORDER BY created_at ASC, turn_index ASC`)
      .all(projectId) as ChatMessage[]
  }

  // ---------- Reviews (Verifikations-Kanten; überschreiben nie das Original) ----------
  /** Review-Finding: Reviews nur für real existierende Entitäten zulassen. */
  private assertEntityExists(entityType: Review['entity_type'], entityId: string): void {
    let table: string
    switch (entityType) {
      case 'source':
        table = 'sources'
        break
      case 'claim':
        table = 'claims'
        break
      case 'claim_source_link':
        table = 'claim_source_links'
        break
      case 'report_version':
        table = 'report_versions'
        break
      case 'carrier_profile':
        table = 'carrier_profiles'
        break
      default: {
        const _never: never = entityType
        return _never
      }
    }
    const row = this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(entityId)
    if (!row) throw new Error(`${entityType} ${entityId} not found — Review verweigert`)
  }

  addReview(input: {
    entity_type: Review['entity_type']
    entity_id: string
    reviewer_type: ReviewerType
    reviewer_id: string
    verdict: Verdict
    confidence: ConfidenceLevel | null
    evidence_span: string | null
    source_snapshot_hash: string | null
    note: string | null
    method: string | null
  }): Review {
    this.assertEntityExists(input.entity_type, input.entity_id)
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO reviews (id, entity_type, entity_id, reviewer_type, reviewer_id, verdict,
           confidence, evidence_span, source_snapshot_hash, note, method, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.entity_type,
        input.entity_id,
        input.reviewer_type,
        input.reviewer_id,
        input.verdict,
        input.confidence,
        input.evidence_span,
        input.source_snapshot_hash,
        input.note,
        input.method,
        nowIso()
      )
    return this.db.prepare(`SELECT * FROM reviews WHERE id = ?`).get(id) as Review
  }

  listReviews(projectId: string): Review[] {
    return this.db
      .prepare(
        `SELECT r.* FROM reviews r
         WHERE (r.entity_type = 'source' AND r.entity_id IN (SELECT id FROM sources WHERE project_id = @p))
            OR (r.entity_type = 'claim' AND r.entity_id IN (SELECT id FROM claims WHERE project_id = @p))
            OR (r.entity_type = 'claim_source_link' AND r.entity_id IN
                 (SELECT l.id FROM claim_source_links l JOIN claims c ON c.id = l.claim_id WHERE c.project_id = @p))
            OR (r.entity_type = 'report_version' AND r.entity_id IN (SELECT id FROM report_versions WHERE project_id = @p))
            OR (r.entity_type = 'carrier_profile' AND r.entity_id IN (SELECT id FROM carrier_profiles WHERE project_id = @p))
         ORDER BY r.created_at ASC`
      )
      .all({ p: projectId }) as Review[]
  }

  // ---------- Uncertainty-Flags ----------
  addUncertaintyFlag(input: {
    entity_type: string
    entity_id: string
    uncertainty_reason: string
    confidence_level: ConfidenceLevel
    actor: string
  }): UncertaintyFlag {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO uncertainty_flags (id, entity_type, entity_id, uncertainty_reason, confidence_level, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.entity_type, input.entity_id, input.uncertainty_reason, input.confidence_level, nowIso(), input.actor)
    return this.db.prepare(`SELECT * FROM uncertainty_flags WHERE id = ?`).get(id) as UncertaintyFlag
  }

  listUncertaintyFlags(projectId: string): UncertaintyFlag[] {
    return this.db
      .prepare(
        `SELECT f.* FROM uncertainty_flags f
         WHERE (f.entity_type = 'source' AND f.entity_id IN (SELECT id FROM sources WHERE project_id = @p))
            OR (f.entity_type = 'claim' AND f.entity_id IN (SELECT id FROM claims WHERE project_id = @p))
            OR (f.entity_type = 'project' AND f.entity_id = @p)
         ORDER BY f.created_at ASC`
      )
      .all({ p: projectId }) as UncertaintyFlag[]
  }

  // ---------- Suchprozess-Transparenz (PRISMA-S) ----------
  addSearchLog(input: {
    project_id: string
    query: string
    engine?: string | null
    results_found?: number | null
    note?: string | null
    actor: string
  }): SearchLogEntry {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO search_log (id, project_id, query, engine, results_found, note, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.project_id, input.query, input.engine ?? null, input.results_found ?? null, input.note ?? null, nowIso(), input.actor)
    this.logEvent(input.project_id, input.actor, 'search.logged', { search_id: id, query: input.query })
    return this.db.prepare(`SELECT * FROM search_log WHERE id = ?`).get(id) as SearchLogEntry
  }

  listSearchLog(projectId: string): SearchLogEntry[] {
    return this.db.prepare(`SELECT * FROM search_log WHERE project_id = ? ORDER BY created_at ASC`).all(projectId) as SearchLogEntry[]
  }

  listUnreflectedSearches(projectId: string): SearchLogEntry[] {
    return this.db
      .prepare(
        `SELECT * FROM search_log WHERE project_id = ? AND reflection_id IS NULL ORDER BY created_at ASC`
      )
      .all(projectId) as SearchLogEntry[]
  }

  addSearchReflection(input: {
    project_id: string
    covered: string
    underrepresented: string
    next_action: SearchNextAction
    next_query?: string | null
    reason: string
    sub_question_id?: string | null
    actor: string
  }): SearchReflection {
    const id = randomUUID()
    const ts = nowIso()
    return this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO search_reflections (
             id, project_id, covered, underrepresented, next_action, next_query, reason,
             sub_question_id, created_at, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.project_id,
          input.covered,
          input.underrepresented,
          input.next_action,
          input.next_query ?? null,
          input.reason,
          input.sub_question_id ?? null,
          ts,
          input.actor
        )
      this.db
        .prepare(`UPDATE search_log SET reflection_id = ? WHERE project_id = ? AND reflection_id IS NULL`)
        .run(id, input.project_id)
      this.logEvent(input.project_id, input.actor, 'search.reflected', {
        reflection_id: id,
        next_action: input.next_action,
      })
      return this.db.prepare(`SELECT * FROM search_reflections WHERE id = ?`).get(id) as SearchReflection
    })
  }

  listSearchReflections(projectId: string): SearchReflection[] {
    return this.db
      .prepare(`SELECT * FROM search_reflections WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as SearchReflection[]
  }

  getLatestSearchReflection(projectId: string): SearchReflection | undefined {
    return this.db
      .prepare(
        `SELECT * FROM search_reflections WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(projectId) as SearchReflection | undefined
  }

  addExcludedSource(input: {
    project_id: string
    url: string
    title?: string | null
    reason: string
    carrier_id?: string | null
    actor: string
  }): ExcludedSource {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO excluded_sources (id, project_id, url, title, reason, carrier_id, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.url,
        input.title ?? null,
        input.reason,
        input.carrier_id ?? null,
        nowIso(),
        input.actor
      )
    this.logEvent(input.project_id, input.actor, 'source.excluded', { exclusion_id: id, url: input.url, reason: input.reason })
    return this.db.prepare(`SELECT * FROM excluded_sources WHERE id = ?`).get(id) as ExcludedSource
  }

  listExcludedSources(projectId: string): ExcludedSource[] {
    return this.db
      .prepare(`SELECT * FROM excluded_sources WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as ExcludedSource[]
  }

  // ---------- Screening-Tisch (Titel/Abstract vor Volltext) ----------
  getScreeningCandidate(id: string): ScreeningCandidate | undefined {
    const row = this.db.prepare(`SELECT * FROM screening_candidates WHERE id = ?`).get(id) as ScreeningRow | undefined
    return row ? mapScreening(row) : undefined
  }

  listScreeningCandidates(projectId: string): ScreeningCandidate[] {
    const rows = this.db
      .prepare(`SELECT * FROM screening_candidates WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as ScreeningRow[]
    return rows.map(mapScreening)
  }

  findScreeningCandidate(
    projectId: string,
    input: { doi?: string | null; url?: string | null }
  ): ScreeningCandidate | undefined {
    const doi = input.doi?.trim() ? input.doi.trim().toLowerCase() : null
    if (doi) {
      const byDoi = this.db
        .prepare(`SELECT * FROM screening_candidates WHERE project_id = ? AND doi = ?`)
        .get(projectId, doi) as ScreeningRow | undefined
      if (byDoi) return mapScreening(byDoi)
    }
    const url = input.url ? canonicalScreeningUrl(input.url) : null
    if (url) {
      const byUrl = this.db
        .prepare(
          `SELECT * FROM screening_candidates WHERE project_id = ? AND (url = ? OR oa_url = ? OR oa_url = ?)`
        )
        .get(projectId, url, url, input.url ?? url) as ScreeningRow | undefined
      if (byUrl) return mapScreening(byUrl)
    }
    return undefined
  }

  upsertScreeningHits(
    projectId: string,
    hits: ScreeningHitInput[],
    meta: { query: string; search_log_id: string | null; actor: string }
  ): { inserted: number; merged: number } {
    let inserted = 0
    let merged = 0
    const ts = nowIso()
    for (const hit of hits) {
      const identity = screeningIdentity(hit)
      if (!identity) continue
      const existing = this.findScreeningCandidate(projectId, { doi: identity.doi, url: identity.url })
      const foundVia = uniqueStrings([...(existing?.found_via ?? []), ...hit.found_via])
      if (existing) {
        merged += 1
        this.db
          .prepare(
            `UPDATE screening_candidates SET
               doi = COALESCE(NULLIF(doi, ''), ?),
               url = ?,
               oa_url = COALESCE(oa_url, ?),
               title = CASE WHEN length(title) >= length(?) THEN title ELSE ? END,
               authors_json = CASE WHEN authors_json = '[]' THEN ? ELSE authors_json END,
               year = COALESCE(year, ?),
               venue = COALESCE(venue, ?),
               abstract = COALESCE(abstract, ?),
               cited_by_count = CASE WHEN cited_by_count IS NULL OR cited_by_count < COALESCE(?, -1) THEN COALESCE(?, cited_by_count) ELSE cited_by_count END,
               is_open_access = COALESCE(is_open_access, ?),
               is_retracted = CASE WHEN is_retracted = 1 OR ? = 1 THEN 1 ELSE 0 END,
               retraction_note = COALESCE(retraction_note, ?),
               found_via_json = ?,
               query = COALESCE(query, ?),
               search_log_id = COALESCE(search_log_id, ?),
               updated_at = ?
             WHERE id = ?`
          )
          .run(
            identity.doi,
            existing.url || identity.url,
            hit.oa_url ?? null,
            hit.title,
            hit.title,
            JSON.stringify(hit.authors),
            hit.year ?? null,
            hit.venue ?? null,
            hit.abstract ?? null,
            hit.cited_by_count ?? null,
            hit.cited_by_count ?? null,
            hit.is_open_access == null ? null : hit.is_open_access ? 1 : 0,
            hit.is_retracted ? 1 : 0,
            hit.retraction_note ?? null,
            JSON.stringify(foundVia),
            meta.query,
            meta.search_log_id,
            ts,
            existing.id
          )
        continue
      }
      const id = randomUUID()
      this.db
        .prepare(
          `INSERT INTO screening_candidates (
             id, project_id, doi, url, oa_url, title, authors_json, year, venue, abstract,
             cited_by_count, is_open_access, is_retracted, retraction_note, found_via_json, query, search_log_id, status,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'undecided', ?, ?)`
        )
        .run(
          id,
          projectId,
          identity.doi,
          identity.url,
          hit.oa_url ?? null,
          hit.title || identity.url,
          JSON.stringify(hit.authors),
          hit.year ?? null,
          hit.venue ?? null,
          hit.abstract ?? null,
          hit.cited_by_count ?? null,
          hit.is_open_access == null ? null : hit.is_open_access ? 1 : 0,
          hit.is_retracted ? 1 : 0,
          hit.retraction_note ?? null,
          JSON.stringify(foundVia),
          meta.query,
          meta.search_log_id,
          ts,
          ts
        )
      inserted += 1
    }
    if (inserted + merged > 0) {
      this.logEvent(projectId, meta.actor, 'screening.upserted', {
        query: meta.query,
        inserted,
        merged,
      })
    }
    return { inserted, merged }
  }

  setScreeningDecision(
    id: string,
    status: ScreeningStatus,
    actor: string,
    reason: string | null
  ): ScreeningCandidate | undefined {
    const existing = this.getScreeningCandidate(id)
    if (!existing) return undefined
    const ts = nowIso()
    this.db
      .prepare(
        `UPDATE screening_candidates SET status = ?, decision_reason = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?`
      )
      .run(status, reason, ts, actor, ts, id)
    this.logEvent(existing.project_id, actor, 'screening.decided', { candidate_id: id, status, reason })
    return this.getScreeningCandidate(id)
  }

  /** Ersetzt die kurze Human-Desk-Liste. Alle anderen Karten des Projekts verlieren das Kennzeichen. */
  replaceHumanShortlist(
    projectId: string,
    chosen: Array<{ id: string; note: string; documentId: string }>,
    actor: string
  ): void {
    const ts = nowIso()
    const clear = this.db.prepare(
      `UPDATE screening_candidates SET shortlisted = 0, shortlist_note = NULL, updated_at = ? WHERE project_id = ? AND shortlisted = 1`
    )
    const mark = this.db.prepare(
      `UPDATE screening_candidates SET shortlisted = 1, shortlist_note = ?, document_id = ?, updated_at = ? WHERE id = ? AND project_id = ?`
    )
    const tx = this.db.transaction(() => {
      clear.run(ts, projectId)
      for (const row of chosen) mark.run(row.note, row.documentId, ts, row.id, projectId)
    })
    tx()
    this.logEvent(projectId, actor, 'screening.shortlisted', {
      candidate_ids: chosen.map((row) => row.id),
      count: chosen.length,
    })
  }

  upsertScreeningAssessment(input: {
    project_id: string
    candidate_id: string
    sub_question_id: string
    role: ScreeningAssessmentRecord['role']
    boundary_subtype: BoundarySubtype | null
    evidence_quality_score: number
    nuance_summary: string | null
    thematic_relevance: number
    slot: LiteratureSlot | null
  }): void {
    const ts = nowIso()
    this.db
      .prepare(
        `INSERT INTO screening_assessments (
           id, project_id, candidate_id, sub_question_id, role, boundary_subtype,
           evidence_quality_score, nuance_summary, thematic_relevance, slot, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(candidate_id, sub_question_id) DO UPDATE SET
           role = excluded.role,
           boundary_subtype = excluded.boundary_subtype,
           evidence_quality_score = excluded.evidence_quality_score,
           nuance_summary = excluded.nuance_summary,
           thematic_relevance = excluded.thematic_relevance,
           slot = excluded.slot,
           updated_at = excluded.updated_at`
      )
      .run(
        randomUUID(),
        input.project_id,
        input.candidate_id,
        input.sub_question_id,
        input.role,
        input.boundary_subtype,
        input.evidence_quality_score,
        input.nuance_summary,
        input.thematic_relevance,
        input.slot,
        ts,
        ts
      )
  }

  listScreeningAssessments(projectId: string, subQuestionId?: string): ScreeningAssessmentRecord[] {
    const rows = (
      subQuestionId
        ? this.db
            .prepare(`SELECT * FROM screening_assessments WHERE project_id = ? AND sub_question_id = ? ORDER BY updated_at ASC`)
            .all(projectId, subQuestionId)
        : this.db.prepare(`SELECT * FROM screening_assessments WHERE project_id = ? ORDER BY updated_at ASC`).all(projectId)
    ) as AssessmentRow[]
    return rows.map(mapAssessment)
  }

  /** Schreibt den Slot neu. Null räumt supporting und boundary ab. */
  setAssessmentSlot(candidateId: string, subQuestionId: string, slot: LiteratureSlot | null): void {
    this.db
      .prepare(`UPDATE screening_assessments SET slot = ?, updated_at = ? WHERE candidate_id = ? AND sub_question_id = ?`)
      .run(slot, nowIso(), candidateId, subQuestionId)
  }

  setSourceBoundarySlot(
    sourceId: string,
    subQuestionId: string,
    data: { boundary_subtype: BoundarySubtype; evidence_quality_score: number; nuance_summary: string } | null
  ): void {
    if (!data) {
      this.db
        .prepare(
          `UPDATE source_sub_questions
           SET literature_slot = NULL, boundary_subtype = NULL, evidence_quality_score = NULL, nuance_summary = NULL
           WHERE source_id = ? AND sub_question_id = ?`
        )
        .run(sourceId, subQuestionId)
      return
    }
    this.db
      .prepare(
        `UPDATE source_sub_questions
         SET literature_slot = 'boundary', boundary_subtype = ?, evidence_quality_score = ?, nuance_summary = ?
         WHERE source_id = ? AND sub_question_id = ?`
      )
      .run(data.boundary_subtype, data.evidence_quality_score, data.nuance_summary, sourceId, subQuestionId)
  }

  /** Hängt einen schon gespeicherten Boundary-Slot an die Teilfragen-Links dieser Quelle. */
  stampBoundarySlots(sourceId: string): Source {
    const src = this.getSource(sourceId)
    if (!src) throw new Error(`source ${sourceId} not found`)
    const candidate = this.findScreeningCandidate(src.project_id, { doi: src.doi, url: src.url })
    if (!candidate) return src
    const assigned = new Set(src.sub_question_ids ?? [])
    const boundary = this.listScreeningAssessments(src.project_id).filter(
      (row) => row.candidate_id === candidate.id && row.slot === 'boundary' && assigned.has(row.sub_question_id)
    )
    for (const row of boundary) {
      if (!isBoundarySubtype(row.boundary_subtype) || !row.nuance_summary) continue
      this.setSourceBoundarySlot(sourceId, row.sub_question_id, {
        boundary_subtype: row.boundary_subtype,
        evidence_quality_score: row.evidence_quality_score,
        nuance_summary: row.nuance_summary,
      })
    }
    return this.getSource(sourceId)!
  }

  boundaryExclusionForCandidate(candidateId: string): { message: string; hint: string } | null {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM screening_assessments WHERE candidate_id = ? AND slot = 'boundary' LIMIT 1`)
      .get(candidateId) as { ok: number } | undefined
    if (!row) return null
    const candidate = this.getScreeningCandidate(candidateId)
    return boundaryExclusionMessage(candidate?.title ?? 'Dieser Treffer')
  }

  boundaryExclusionForUrl(projectId: string, url: string, doi: string | null): { message: string; hint: string } | null {
    const candidate = this.findScreeningCandidate(projectId, { doi, url })
    if (candidate) {
      const fromCandidate = this.boundaryExclusionForCandidate(candidate.id)
      if (fromCandidate) return fromCandidate
    }
    const doiKey = doi?.toLowerCase() ?? null
    const source = this.listSources(projectId).find(
      (item) =>
        (item.boundary_slots?.length ?? 0) > 0 &&
        (item.url === url || (doiKey != null && item.doi?.toLowerCase() === doiKey))
    )
    if (!source) return null
    return boundaryExclusionMessage(source.title)
  }

  /** Leerer Volltext wird zum Capture-Auftrag, damit die bestehende PDF-Ablage andockt. */
  ensureCaptureReason(id: string, reason: string): void {
    this.db.prepare(`UPDATE documents SET capture_reason = ? WHERE id = ? AND char_len = 0`).run(reason, id)
  }

  linkScreeningDocument(id: string, documentId: string, actor: string): void {
    const existing = this.getScreeningCandidate(id)
    if (!existing) return
    this.db
      .prepare(`UPDATE screening_candidates SET document_id = ?, status = 'included', updated_at = ? WHERE id = ?`)
      .run(documentId, nowIso(), id)
    this.logEvent(existing.project_id, actor, 'screening.fetched', { candidate_id: id, document_id: documentId })
  }

  markScreeningFetched(projectId: string, url: string, documentId: string, doi: string | null, actor: string): void {
    const found = this.findScreeningCandidate(projectId, { doi, url })
    if (!found) return
    if (found.status === 'excluded') return
    this.linkScreeningDocument(found.id, documentId, actor)
  }

  markScreeningExcluded(projectId: string, url: string, doi: string | null, actor: string, reason?: string | null): void {
    const found = this.findScreeningCandidate(projectId, { doi, url })
    if (!found || found.status === 'excluded') return
    this.setScreeningDecision(found.id, 'excluded', actor, reason ?? found.decision_reason)
  }

  // ---------- Dokumente (selbst abgerufener Quelltext) ----------
  addDocument(input: {
    project_id: string
    url: string
    title?: string | null
    text: string
    content_hash: string
    purpose?: string | null
    actor: string
    origin?: DocumentOrigin
    filename?: string | null
    external_path?: string | null
    page_starts?: number[] | null
    page_labels?: string[] | null
    status?: DocumentStatus
    capture_reason?: string | null
    document_role?: DocumentRole
  }): FetchedDocument {
    const id = randomUUID()
    const origin: DocumentOrigin = input.origin ?? 'fetched'
    const status: DocumentStatus = input.status ?? 'open'
    const role: DocumentRole = input.document_role ?? 'work'
    const pageJson = input.page_starts && input.page_starts.length > 0 ? JSON.stringify(input.page_starts) : null
    const labelsJson = input.page_labels && input.page_labels.length > 0 ? JSON.stringify(input.page_labels) : null
    const captureReason = input.capture_reason?.trim() ? input.capture_reason.trim() : null
    this.db
      .prepare(
        `INSERT INTO documents (id, project_id, url, title, text, char_len, content_hash, fetched_at, fetched_by, purpose, status, origin, filename, external_path, page_starts_json, page_labels_json, capture_reason, document_role)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.url,
        input.title ?? null,
        input.text,
        input.text.length,
        input.content_hash,
        nowIso(),
        input.actor,
        input.purpose ?? null,
        status,
        origin,
        input.filename ?? null,
        input.external_path ?? null,
        pageJson,
        labelsJson,
        captureReason,
        role
      )
    this.logEvent(
      input.project_id,
      input.actor,
      captureReason ? 'document.capture_requested' : origin === 'upload' ? 'document.uploaded' : 'document.fetched',
      {
        document_id: id,
        url: input.url,
        char_len: input.text.length,
        content_hash: input.content_hash,
        origin,
        capture_reason: captureReason,
      }
    )
    return this.getDocument(id)!
  }

  getDocument(id: string): FetchedDocument | undefined {
    const row = this.db.prepare(`SELECT * FROM documents WHERE id = ?`).get(id) as DocumentRow | undefined
    return row ? mapDocument(row) : undefined
  }

  /** Dokumente ohne Text — für Listen/UI, damit nicht megabyteweise Text durchgereicht wird. */
  listDocuments(projectId: string): Array<Omit<FetchedDocument, 'text'>> {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, url, title, char_len, content_hash, fetched_at, fetched_by, purpose, status, origin, filename, external_path, page_starts_json, page_labels_json, capture_reason, document_role
         FROM documents WHERE project_id = ? ORDER BY fetched_at ASC`
      )
      .all(projectId) as DocumentRow[]
    return rows.map(mapDocumentMeta)
  }

  /** Abgerufen, aber noch nicht dokumentiert — die Pflichten-Warteschlange des Gates. */
  listOpenDocuments(projectId: string): Array<Omit<FetchedDocument, 'text'>> {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, url, title, char_len, content_hash, fetched_at, fetched_by, purpose, status, origin, filename, external_path, page_starts_json, page_labels_json, capture_reason, document_role
         FROM documents WHERE project_id = ? AND status = 'open' AND document_role = 'work' ORDER BY fetched_at ASC`
      )
      .all(projectId) as DocumentRow[]
    return rows.map(mapDocumentMeta)
  }

  setDocumentStatus(id: string, status: DocumentStatus, actor: string): void {
    const doc = this.db.prepare(`SELECT project_id FROM documents WHERE id = ?`).get(id) as { project_id: string } | undefined
    if (!doc) return
    this.db.prepare(`UPDATE documents SET status = ? WHERE id = ?`).run(status, id)
    this.logEvent(doc.project_id, actor, 'document.status_changed', { document_id: id, status })
  }

  /**
   * Volltext an einen Capture-Stub binden. URL, origin und status bleiben —
   * der Gate-Slot ändert sich nicht, bis add_source oder exclude_source kommt.
   */
  fillDocumentContent(
    id: string,
    input: {
      text: string
      content_hash: string
      filename: string | null
      page_starts: number[] | null
      page_labels?: string[] | null
      actor: string
    }
  ): FetchedDocument | undefined {
    const existing = this.getDocument(id)
    if (!existing) return undefined
    const pageJson = input.page_starts && input.page_starts.length > 0 ? JSON.stringify(input.page_starts) : null
    const labelsJson = input.page_labels && input.page_labels.length > 0 ? JSON.stringify(input.page_labels) : null
    this.db
      .prepare(
        `UPDATE documents SET text = ?, char_len = ?, content_hash = ?, filename = ?, page_starts_json = ?, page_labels_json = ?, capture_reason = NULL WHERE id = ?`
      )
      .run(input.text, input.text.length, input.content_hash, input.filename, pageJson, labelsJson, id)
    this.logEvent(existing.project_id, input.actor, 'document.captured', {
      document_id: id,
      url: existing.url,
      char_len: input.text.length,
      content_hash: input.content_hash,
      filename: input.filename,
    })
    return this.getDocument(id)
  }

  /** Offene Dokumente zu einer URL schließen (z. B. nach exclude_source). */
  closeOpenDocumentsForUrl(projectId: string, url: string, status: DocumentStatus, actor: string): number {
    const rows = this.db
      .prepare(`SELECT id FROM documents WHERE project_id = ? AND url = ? AND status = 'open'`)
      .all(projectId, url) as Array<{ id: string }>
    for (const r of rows) this.setDocumentStatus(r.id, status, actor)
    return rows.length
  }

  // ---------- Engine-Läufe (Checkpoint/Resume) ----------

  /**
   * Beginnt einen Lauf-Datensatz. Das ist der Checkpoint, nicht das Event-Log:
   * Ein Event sagt, DASS etwas geschah; dieser Datensatz sagt, WO der Lauf steht —
   * und ist damit die einzige Grundlage, auf der ein Abbruch fortsetzbar wird.
   */
  startEngineRun(input: { project_id: string; model: string; resumed_from: string | null }): EngineRun {
    const id = randomUUID()
    const now = nowIso()
    this.db
      .prepare(
        `INSERT INTO engine_runs (id, project_id, model, status, resumed_from, started_at, updated_at)
         VALUES (?, ?, ?, 'running', ?, ?, ?)`
      )
      .run(id, input.project_id, input.model, input.resumed_from, now, now)
    this.logEvent(input.project_id, 'engine', 'engine.run_started', {
      run_id: id,
      model: input.model,
      resumed_from: input.resumed_from,
    })
    return this.getEngineRun(id)!
  }

  getEngineRun(id: string): EngineRun | undefined {
    return this.db.prepare(`SELECT * FROM engine_runs WHERE id = ?`).get(id) as EngineRun | undefined
  }

  /**
   * Fortschritt festhalten. Bewusst häufig aufgerufen und bewusst billig:
   * Ein Checkpoint, der erst am Rundenende geschrieben wird, verliert genau das,
   * was ein Abbruch mitten in einer Teilfrage hinterlässt.
   */
  checkpointEngineRun(
    id: string,
    patch: Partial<Pick<EngineRun, 'phase' | 'round_index' | 'sub_question_id' | 'prompt_tokens' | 'completion_tokens' | 'tool_calls' | 'failed_tool_calls'>>
  ): void {
    const fields = Object.keys(patch) as Array<keyof typeof patch>
    if (fields.length === 0) return
    const set = fields.map((f) => `${f} = ?`).join(', ')
    this.db
      .prepare(`UPDATE engine_runs SET ${set}, updated_at = ? WHERE id = ?`)
      .run(...fields.map((f) => patch[f] ?? null), nowIso(), id)
  }

  endEngineRun(id: string, status: Exclude<EngineRunStatus, 'running'>, stopReason: string | null): void {
    const now = nowIso()
    this.db
      .prepare(`UPDATE engine_runs SET status = ?, stop_reason = ?, ended_at = ?, updated_at = ? WHERE id = ?`)
      .run(status, stopReason, now, now, id)
    const run = this.getEngineRun(id)
    if (run) {
      this.logEvent(run.project_id, 'engine', 'engine.run_finished', {
        run_id: id,
        status,
        stop_reason: stopReason,
        rounds: run.round_index,
        prompt_tokens: run.prompt_tokens,
        completion_tokens: run.completion_tokens,
        tool_calls: run.tool_calls,
        failed_tool_calls: run.failed_tool_calls,
        model: run.model,
      })
    }
  }

  listEngineRuns(projectId: string): EngineRun[] {
    return this.db.prepare(`SELECT * FROM engine_runs WHERE project_id = ? ORDER BY started_at ASC`).all(projectId) as EngineRun[]
  }

  /**
   * Der jüngste Lauf, den fortzusetzen sich lohnt.
   * 'finished' zählt nicht — ein abgeschlossener Lauf wird neu gestartet, nicht fortgesetzt.
   */
  getResumableRun(projectId: string): EngineRun | null {
    return (
      (this.db
        .prepare(
          `SELECT * FROM engine_runs
           WHERE project_id = ? AND status IN ('aborted','interrupted','failed')
           ORDER BY started_at DESC LIMIT 1`
        )
        .get(projectId) as EngineRun | undefined) ?? null
    )
  }

  /**
   * Beim App-Start aufzurufen: Ein Lauf mit Status 'running' kann keinen lebenden
   * Prozess mehr haben — er existiert nur im Prozess, der ihn treibt. Ohne diese
   * Heilung bliebe ein abgestürzter Lauf für immer "läuft" und wäre weder
   * fortsetzbar noch als gescheitert erkennbar.
   */
  markRunningAsInterrupted(): number {
    const now = nowIso()
    const res = this.db
      .prepare(
        `UPDATE engine_runs SET status = 'interrupted', ended_at = ?, updated_at = ?,
           stop_reason = COALESCE(stop_reason, 'Prozess beendet, ohne den Lauf abzuschließen.')
         WHERE status = 'running'`
      )
      .run(now, now)
    return res.changes
  }

  // ---------- Teilfragen (Recherchetiefe) ----------
  addSubQuestion(input: {
    project_id: string
    question: string
    rationale?: string | null
    min_sources?: number
    actor: string
  }): SubQuestion {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO sub_questions (id, project_id, question, rationale, status, min_sources, created_at, created_by)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`
      )
      .run(id, input.project_id, input.question, input.rationale ?? null, input.min_sources ?? 2, nowIso(), input.actor)
    this.touchProject(input.project_id)
    this.logEvent(input.project_id, input.actor, 'subquestion.added', { sub_question_id: id, question: input.question })
    return this.getSubQuestion(id)!
  }

  getSubQuestion(id: string): SubQuestion | undefined {
    return this.db.prepare(`SELECT * FROM sub_questions WHERE id = ?`).get(id) as SubQuestion | undefined
  }

  listSubQuestions(projectId: string): SubQuestion[] {
    return this.db
      .prepare(`SELECT * FROM sub_questions WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as SubQuestion[]
  }

  setSubQuestionStatus(id: string, status: SubQuestionStatus, closedReason: string | null, actor: string): SubQuestion {
    const sq = this.getSubQuestion(id)
    if (!sq) throw new Error(`sub_question ${id} not found`)
    this.db
      .prepare(`UPDATE sub_questions SET status = ?, closed_reason = ? WHERE id = ?`)
      .run(status, closedReason, id)
    this.logEvent(sq.project_id, actor, 'subquestion.status_changed', { sub_question_id: id, status, reason: closedReason })
    return this.getSubQuestion(id)!
  }

  /** Ordnet eine bereits erfasste Quelle einer Teilfrage zu (ersetzt die Liste). */
  assignSourceToSubQuestion(sourceId: string, subQuestionId: string | null, actor: string): Source {
    return this.setSourceSubQuestions(sourceId, subQuestionId ? [subQuestionId] : [], actor)
  }

  /** Setzt alle Teilfragen einer Quelle (Many-to-Many, Schema v23) atomar. */
  setSourceSubQuestions(sourceId: string, subQuestionIds: string[], actor: string): Source {
    const src = this.getSource(sourceId)
    if (!src) throw new Error(`source ${sourceId} not found`)
    const unique = [...new Set(subQuestionIds.map((s) => s.trim()).filter(Boolean))]
    for (const sqId of unique) {
      const sq = this.getSubQuestion(sqId)
      if (!sq) throw new Error(`sub_question ${sqId} not found`)
      if (sq.project_id !== src.project_id) {
        throw new Error(`sub_question ${sqId} gehört zu Projekt ${sq.project_id}, Quelle zu ${src.project_id}`)
      }
    }
    const primary = unique[0] ?? null
    const at = nowIso()
    const previous = this.db
      .prepare(
        `SELECT sub_question_id, literature_slot, boundary_subtype, evidence_quality_score, nuance_summary
         FROM source_sub_questions WHERE source_id = ?`
      )
      .all(sourceId) as Array<{
      sub_question_id: string
      literature_slot: string | null
      boundary_subtype: string | null
      evidence_quality_score: number | null
      nuance_summary: string | null
    }>
    const prevBySq = new Map(previous.map((row) => [row.sub_question_id, row]))
    this.tx(() => {
      this.db.prepare(`UPDATE sources SET sub_question_id = ? WHERE id = ?`).run(primary, sourceId)
      this.db.prepare(`DELETE FROM source_sub_questions WHERE source_id = ?`).run(sourceId)
      const ins = this.db.prepare(
        `INSERT INTO source_sub_questions (
           source_id, sub_question_id, created_at, literature_slot, boundary_subtype, evidence_quality_score, nuance_summary
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      for (const sqId of unique) {
        const prev = prevBySq.get(sqId)
        ins.run(
          sourceId,
          sqId,
          at,
          prev?.literature_slot ?? null,
          prev?.boundary_subtype ?? null,
          prev?.evidence_quality_score ?? null,
          prev?.nuance_summary ?? null
        )
      }
      this.touchProject(src.project_id)
      this.logEvent(src.project_id, actor, 'source.assigned', {
        source_id: sourceId,
        sub_question_id: primary,
        sub_question_ids: unique,
      })
    })
    return this.stampBoundarySlots(sourceId)
  }

  /** Fügt einer Quelle eine weitere Teilfrage hinzu, ohne bestehende Zuordnungen zu löschen. */
  addSourceSubQuestion(sourceId: string, subQuestionId: string, actor: string): Source {
    const src = this.getSource(sourceId)
    if (!src) throw new Error(`source ${sourceId} not found`)
    const current = src.sub_question_ids ?? (src.sub_question_id ? [src.sub_question_id] : [])
    if (current.includes(subQuestionId)) return src
    return this.setSourceSubQuestions(sourceId, [...current, subQuestionId], actor)
  }

  /**
   * Was als BELEG zählt (eine Definition, überall gleich):
   *  - deterministisch bestätigtes Zitat (quote_verified = 1), ODER
   *  - menschlicher Sign-off (höchste Stufe der Verifikations-Leiter; greift auch
   *    bei PDFs/Paywalls, die maschinell nicht prüfbar sind)
   *  - und in keinem Fall abgelehnt.
   */
  private static readonly VERIFIED_SQL = `(quote_verified = 1 OR review_status = 'human_signed') AND review_status != 'rejected' AND COALESCE(is_retracted, 0) = 0`

  /** Primärzuordnung zählt nicht, wenn genau dieser Link im Gegenperspektive-Slot liegt. */
  private static readonly NOT_BOUNDARY_PRIMARY = `NOT EXISTS (
    SELECT 1 FROM source_sub_questions b
    WHERE b.source_id = sources.id AND b.sub_question_id = sources.sub_question_id AND b.literature_slot = 'boundary'
  )`

  /**
   * Belegte Quellen je Teilfrage — Grundlage der Abdeckungsrechnung.
   * COUNT(DISTINCT url): dieselbe Fundstelle mehrfach einzutragen darf `min_sources`
   * nicht erfüllen (Review-Finding — sonst misst die Schwelle Tippfleiß statt Beleglage).
   * Eine Quelle kann mehrere unterschiedliche Teilfragen bedienen (source_sub_questions).
   */
  countVerifiedPerSubQuestion(projectId: string): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT sq, COUNT(DISTINCT url) AS n FROM (
           SELECT ssq.sub_question_id AS sq, s.url AS url
           FROM source_sub_questions ssq
           JOIN sources s ON s.id = ssq.source_id
           WHERE s.project_id = @p AND ${Repo.VERIFIED_SQL}
             AND COALESCE(ssq.literature_slot, 'supporting') != 'boundary'
           UNION
           SELECT sub_question_id AS sq, url
           FROM sources
           WHERE project_id = @p AND sub_question_id IS NOT NULL AND ${Repo.VERIFIED_SQL}
             AND ${Repo.NOT_BOUNDARY_PRIMARY}
         )
         GROUP BY sq`
      )
      .all({ p: projectId }) as Array<{ sq: string; n: number }>
    return new Map(rows.map((r) => [r.sq, r.n]))
  }

  /** Alle zugeordneten Quellen je Teilfrage, unabhängig vom Prüfstatus. */
  countAssignedPerSubQuestion(projectId: string): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT sq, COUNT(DISTINCT url) AS n FROM (
           SELECT ssq.sub_question_id AS sq, s.url AS url
           FROM source_sub_questions ssq
           JOIN sources s ON s.id = ssq.source_id
           WHERE s.project_id = @p AND review_status != 'rejected'
             AND COALESCE(ssq.literature_slot, 'supporting') != 'boundary'
           UNION
           SELECT sub_question_id AS sq, url
           FROM sources
           WHERE project_id = @p AND sub_question_id IS NOT NULL AND review_status != 'rejected'
             AND ${Repo.NOT_BOUNDARY_PRIMARY}
         )
         GROUP BY sq`
      )
      .all({ p: projectId }) as Array<{ sq: string; n: number }>
    return new Map(rows.map((r) => [r.sq, r.n]))
  }

  countVerifiedSources(projectId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(DISTINCT url) AS n FROM sources WHERE project_id = ? AND ${Repo.VERIFIED_SQL}`)
      .get(projectId) as { n: number }
    return row.n
  }

  /**
   * Belegte Quellen, die IN dieser Runde hinzugekommen sind.
   * Bewusst nicht als Netto-Delta gegen den Rundenbeginn: sonst kippt eine einzelne
   * Ablehnung die Sättigungsmessung und beendet die Recherche vorzeitig (Review-Finding).
   */
  countVerifiedSourcesSince(projectId: string, sinceIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT url) AS n FROM sources
         WHERE project_id = ? AND created_at >= ? AND ${Repo.VERIFIED_SQL}`
      )
      .get(projectId, sinceIso) as { n: number }
    return row.n
  }

  // ---------- Runden (Sättigungsmessung) ----------
  openRound(projectId: string, actor: string): ResearchRound {
    const last = this.getLatestRound(projectId)
    if (last && last.ended_at === null) return last // bereits offen — idempotent
    const id = randomUUID()
    const index = (last?.round_index ?? 0) + 1
    this.db
      .prepare(
        `INSERT INTO research_rounds (id, project_id, round_index, started_at, verified_at_start, activity_at_start)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, projectId, index, nowIso(), this.countVerifiedSources(projectId), this.countActivity(projectId))
    this.logEvent(projectId, actor, 'round.opened', { round_id: id, round_index: index })
    return this.db.prepare(`SELECT * FROM research_rounds WHERE id = ?`).get(id) as ResearchRound
  }

  /**
   * Schließt die offene Runde. Der UPDATE ist bedingt (`ended_at IS NULL`) — bei zwei
   * gleichzeitigen next_round-Aufrufen gewinnt genau einer, der andere bekommt
   * `undefined` statt derselben Runde doppelt gemeldet (Review-Finding: Lost Update).
   */
  closeRound(projectId: string, note: string | null, actor: string): ResearchRound | undefined {
    const open = this.getLatestRound(projectId)
    if (!open || open.ended_at !== null) return undefined
    const newVerified = this.countVerifiedSourcesSince(projectId, open.started_at)
    const res = this.db
      .prepare(`UPDATE research_rounds SET ended_at = ?, new_verified = ?, note = ? WHERE id = ? AND ended_at IS NULL`)
      .run(nowIso(), newVerified, note, open.id)
    if (res.changes === 0) return undefined // ein anderer Client war schneller
    this.logEvent(projectId, actor, 'round.closed', { round_id: open.id, round_index: open.round_index, new_verified: newVerified })
    return this.db.prepare(`SELECT * FROM research_rounds WHERE id = ?`).get(open.id) as ResearchRound
  }

  /** Gesamte Recherche-Aktivität eines Projekts (Quellen, Ausschlüsse, Suchen). */
  countActivity(projectId: string): number {
    const row = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM sources WHERE project_id = @p)
              + (SELECT COUNT(*) FROM excluded_sources WHERE project_id = @p)
              + (SELECT COUNT(*) FROM search_log WHERE project_id = @p) AS n`
      )
      .get({ p: projectId }) as { n: number }
    return row.n
  }

  /** close + open atomar — sonst kann zwischen beiden eine zweite Runde entstehen. */
  advanceRoundAtomic(
    projectId: string,
    note: string | null,
    actor: string,
    shouldReopen: (closed: ResearchRound) => boolean
  ): { closed: ResearchRound | undefined; opened: ResearchRound | null } {
    return this.tx(() => {
      const closed = this.closeRound(projectId, note, actor)
      if (!closed) return { closed: undefined, opened: null }
      const opened = shouldReopen(closed) ? this.openRound(projectId, actor) : null
      return { closed, opened }
    })
  }

  getLatestRound(projectId: string): ResearchRound | undefined {
    return this.db
      .prepare(`SELECT * FROM research_rounds WHERE project_id = ? ORDER BY round_index DESC LIMIT 1`)
      .get(projectId) as ResearchRound | undefined
  }

  listRounds(projectId: string): ResearchRound[] {
    return this.db
      .prepare(`SELECT * FROM research_rounds WHERE project_id = ? ORDER BY round_index ASC`)
      .all(projectId) as ResearchRound[]
  }

  /**
   * Aussagen ohne TRAGFÄHIGEN Beleg — die häufigste stille Lücke.
   * Eine Belegkante trägt nicht, wenn die Quelle abgelehnt wurde oder die geblindete
   * Verifikation sie widerlegt hat. Sonst hätte die menschliche Ablehnung einer Quelle
   * keine Wirkung auf die Abdeckung (Review-Finding).
   */
  listUnlinkedClaims(projectId: string): Claim[] {
    return this.db
      .prepare(
        `SELECT c.* FROM claims c
         WHERE c.project_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM claim_source_links l
             JOIN sources s ON s.id = l.source_id
             WHERE l.claim_id = c.id
               AND s.review_status != 'rejected'
               AND l.verification_status NOT IN ('unsupported','source_unreachable')
           )
         ORDER BY c.created_at ASC`
      )
      .all(projectId) as Claim[]
  }

  // ---------- Evidenzkarte (v6) ----------
  insertVisualVersion(input: {
    project_id: string
    parent_version_id: string | null
    prompt: string
    layout_kind: VisualLayoutKind
    scope: VisualScope
    interpretative: boolean
    snapshot_hash: string
    nodes: Array<{
      kind: VisualNodeKind
      entity_id: string
      label: string
      cluster_key: string | null
      pos_x: number
      pos_y: number
    }>
    edges: Array<{ from_index: number; to_index: number; relation: VisualRelation }>
    actor: string
  }): { version: VisualVersion; nodes: VisualNode[]; edges: VisualEdge[] } {
    return this.tx(() => {
      const versionId = randomUUID()
      const ts = nowIso()
      this.db
        .prepare(
          `INSERT INTO visual_versions (id, project_id, parent_version_id, prompt, layout_kind, scope, interpretative, snapshot_hash, created_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          versionId,
          input.project_id,
          input.parent_version_id,
          input.prompt,
          input.layout_kind,
          input.scope,
          input.interpretative ? 1 : 0,
          input.snapshot_hash,
          ts,
          input.actor
        )
      const nodeIds: string[] = []
      const insertNode = this.db.prepare(
        `INSERT INTO visual_nodes (id, version_id, kind, entity_id, label, cluster_key, pos_x, pos_y)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const n of input.nodes) {
        const id = randomUUID()
        nodeIds.push(id)
        insertNode.run(id, versionId, n.kind, n.entity_id, n.label, n.cluster_key, n.pos_x, n.pos_y)
      }
      const insertEdge = this.db.prepare(
        `INSERT INTO visual_edges (id, version_id, from_node, to_node, relation) VALUES (?, ?, ?, ?, ?)`
      )
      for (const e of input.edges) {
        const from = nodeIds[e.from_index]
        const to = nodeIds[e.to_index]
        if (!from || !to) throw new Error('visual_edge index out of range')
        insertEdge.run(randomUUID(), versionId, from, to, e.relation)
      }
      this.touchProject(input.project_id)
      this.logEvent(input.project_id, input.actor, 'visual.prepared', {
        version_id: versionId,
        layout_kind: input.layout_kind,
        node_count: input.nodes.length,
      })
      return this.getVisualVersion(versionId)!
    })
  }

  listVisualVersions(projectId: string): VisualVersion[] {
    return this.db
      .prepare(`SELECT * FROM visual_versions WHERE project_id = ? ORDER BY created_at DESC`)
      .all(projectId) as VisualVersion[]
  }

  getVisualVersion(id: string): { version: VisualVersion; nodes: VisualNode[]; edges: VisualEdge[] } | undefined {
    const version = this.db.prepare(`SELECT * FROM visual_versions WHERE id = ?`).get(id) as VisualVersion | undefined
    if (!version) return undefined
    const nodes = this.db
      .prepare(`SELECT * FROM visual_nodes WHERE version_id = ? ORDER BY kind, entity_id`)
      .all(id) as VisualNode[]
    const edges = this.db.prepare(`SELECT * FROM visual_edges WHERE version_id = ?`).all(id) as VisualEdge[]
    return { version, nodes, edges }
  }

  listMarks(projectId: string): Mark[] {
    return this.db
      .prepare(`SELECT * FROM marks WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as Mark[]
  }

  getMark(projectId: string, entityType: MarkEntityType, entityId: string): Mark | undefined {
    return this.db
      .prepare(`SELECT * FROM marks WHERE project_id = ? AND entity_type = ? AND entity_id = ?`)
      .get(projectId, entityType, entityId) as Mark | undefined
  }

  addMark(input: { project_id: string; entity_type: MarkEntityType; entity_id: string; actor: string }): Mark {
    const existing = this.getMark(input.project_id, input.entity_type, input.entity_id)
    if (existing) return existing
    const id = randomUUID()
    this.db
      .prepare(`INSERT INTO marks (id, project_id, entity_type, entity_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, input.project_id, input.entity_type, input.entity_id, nowIso(), input.actor)
    this.logEvent(input.project_id, input.actor, 'mark.added', { entity_type: input.entity_type, entity_id: input.entity_id })
    return this.getMark(input.project_id, input.entity_type, input.entity_id)!
  }

  removeMark(projectId: string, entityType: MarkEntityType, entityId: string, actor: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM marks WHERE project_id = ? AND entity_type = ? AND entity_id = ?`)
      .run(projectId, entityType, entityId)
    if (res.changes > 0)     this.logEvent(projectId, actor, 'mark.removed', { entity_type: entityType, entity_id: entityId })
    return res.changes > 0
  }

  // ---------- Research-Brief (v7) ----------
  addResearchBrief(input: {
    project_id: string
    status: BriefStatus
    deliverable: BriefDeliverable
    audience: string
    goal: string
    frames: ResearchFrame[]
    chosen_frame_key: string
    inclusion: string
    exclusion: string
    sub_questions: string[]
    stop_rule: string
    taboos: string
    markdown: string
    year_from?: number | null
    year_to?: number | null
    min_empirical?: number | null
    discipline?: BriefDiscipline | null
    actor: string
  }): ResearchBrief {
    const id = randomUUID()
    const ts = nowIso()
    const adopted = input.status === 'adopted'
    this.db
      .prepare(
        `INSERT INTO research_briefs (
           id, project_id, status, deliverable, audience, goal, frames_json, chosen_frame_key,
           inclusion, exclusion, sub_questions_json, stop_rule, taboos, markdown,
           year_from, year_to, min_empirical, discipline,
           created_at, created_by, adopted_at, adopted_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.status,
        input.deliverable,
        input.audience,
        input.goal,
        JSON.stringify(input.frames),
        input.chosen_frame_key,
        input.inclusion,
        input.exclusion,
        JSON.stringify(input.sub_questions),
        input.stop_rule,
        input.taboos,
        input.markdown,
        input.year_from ?? null,
        input.year_to ?? null,
        input.min_empirical ?? null,
        input.discipline ?? null,
        ts,
        input.actor,
        adopted ? ts : null,
        adopted ? input.actor : null
      )
    this.touchProject(input.project_id)
    this.logEvent(input.project_id, input.actor, adopted ? 'brief.adopted' : 'brief.drafted', { brief_id: id })
    return this.getResearchBrief(id)!
  }

  getResearchBrief(id: string): ResearchBrief | undefined {
    const row = this.db.prepare(`SELECT * FROM research_briefs WHERE id = ?`).get(id) as BriefRow | undefined
    return row ? mapBrief(row) : undefined
  }

  getAdoptedBrief(projectId: string): ResearchBrief | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM research_briefs WHERE project_id = ? AND status = 'adopted'
         ORDER BY adopted_at DESC, created_at DESC LIMIT 1`
      )
      .get(projectId) as BriefRow | undefined
    return row ? mapBrief(row) : undefined
  }

  getLatestBrief(projectId: string): ResearchBrief | undefined {
    const row = this.db
      .prepare(`SELECT * FROM research_briefs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(projectId) as BriefRow | undefined
    return row ? mapBrief(row) : undefined
  }

  getLatestDraftBrief(projectId: string): ResearchBrief | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM research_briefs WHERE project_id = ? AND status = 'draft'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(projectId) as BriefRow | undefined
    return row ? mapBrief(row) : undefined
  }

  markBriefAdopted(id: string, actor: string): ResearchBrief {
    const ts = nowIso()
    const existing = this.getResearchBrief(id)
    if (!existing) throw new Error(`brief ${id} not found`)
    this.db
      .prepare(`UPDATE research_briefs SET status = 'adopted', adopted_at = ?, adopted_by = ? WHERE id = ?`)
      .run(ts, actor, id)
    this.touchProject(existing.project_id)
    this.logEvent(existing.project_id, actor, 'brief.adopted', { brief_id: id })
    return this.getResearchBrief(id)!
  }

  listCitekeys(projectId: string): string[] {
    return (
      this.db.prepare(`SELECT citekey FROM sources WHERE project_id = ? AND citekey IS NOT NULL`).all(projectId) as Array<{
        citekey: string
      }>
    ).map((r) => r.citekey)
  }

  setSourceBiblio(
    sourceId: string,
    patch: {
      doi?: string | null
      authors_json?: string | null
      year?: number | null
      venue?: string | null
      volume?: string | null
      issue?: string | null
      pages?: string | null
      publisher?: string | null
      place?: string | null
      edition?: string | null
      editors_json?: string | null
      booktitle?: string | null
      entry_type?: BibEntryType | null
      citekey?: string | null
      source_kind?: SourceKind | null
      peer_reviewed?: PeerReviewStatus | null
      is_retracted?: 0 | 1
      retraction_note?: string | null
    }
  ): Source {
    const src = this.getSource(sourceId)
    if (!src) throw new Error(`source ${sourceId} not found`)
    this.db
      .prepare(
        `UPDATE sources SET
           doi = COALESCE(?, doi),
           authors_json = COALESCE(?, authors_json),
           year = COALESCE(?, year),
           venue = COALESCE(?, venue),
           volume = COALESCE(?, volume),
           issue = COALESCE(?, issue),
           pages = COALESCE(?, pages),
           publisher = COALESCE(?, publisher),
           place = COALESCE(?, place),
           edition = COALESCE(?, edition),
           editors_json = COALESCE(?, editors_json),
           booktitle = COALESCE(?, booktitle),
           entry_type = COALESCE(?, entry_type),
           citekey = COALESCE(?, citekey),
           source_kind = COALESCE(?, source_kind),
           peer_reviewed = COALESCE(?, peer_reviewed),
           is_retracted = CASE WHEN is_retracted = 1 OR ? = 1 THEN 1 ELSE is_retracted END,
           retraction_note = COALESCE(?, retraction_note)
         WHERE id = ?`
      )
      .run(
        patch.doi ?? null,
        patch.authors_json ?? null,
        patch.year ?? null,
        patch.venue ?? null,
        patch.volume ?? null,
        patch.issue ?? null,
        patch.pages ?? null,
        patch.publisher ?? null,
        patch.place ?? null,
        patch.edition ?? null,
        patch.editors_json ?? null,
        patch.booktitle ?? null,
        patch.entry_type ?? null,
        patch.citekey ?? null,
        patch.source_kind ?? null,
        patch.peer_reviewed ?? null,
        patch.is_retracted ?? 0,
        patch.retraction_note ?? null,
        sourceId
      )
    return this.getSource(sourceId)!
  }

  /** Mensch auf dem Human Desk. Leere Felder werden geleert, der Citekey bleibt. */
  setSourceImprint(
    sourceId: string,
    patch: {
      authors_json: string | null
      year: number | null
      venue: string | null
      volume: string | null
      issue: string | null
      pages: string | null
      publisher: string | null
      place: string | null
      edition: string | null
      editors_json: string | null
      booktitle: string | null
      entry_type: BibEntryType | null
      quote_locator?: string | null
      study_design?: StudyDesign | null
      sample_size?: number | null
      sample_description?: string | null
      peer_reviewed?: PeerReviewStatus | null
    },
    actor: string
  ): Source {
    const src = this.getSource(sourceId)
    if (!src) throw new Error(`source ${sourceId} not found`)
    const hasQuoteLocator = patch.quote_locator !== undefined
    const hasMethodology =
      patch.study_design !== undefined ||
      patch.sample_size !== undefined ||
      patch.sample_description !== undefined ||
      patch.peer_reviewed !== undefined
    this.db
      .prepare(
        `UPDATE sources SET
           authors_json = ?,
           year = ?,
           venue = ?,
           volume = ?,
           issue = ?,
           pages = ?,
           publisher = ?,
           place = ?,
           edition = ?,
           editors_json = ?,
           booktitle = ?,
           entry_type = ?,
           quote_locator = CASE WHEN ? = 1 THEN ? ELSE quote_locator END,
           study_design = CASE WHEN ? = 1 THEN ? ELSE study_design END,
           sample_size = CASE WHEN ? = 1 THEN ? ELSE sample_size END,
           sample_description = CASE WHEN ? = 1 THEN ? ELSE sample_description END,
           peer_reviewed = CASE WHEN ? = 1 THEN ? ELSE peer_reviewed END
         WHERE id = ?`
      )
      .run(
        patch.authors_json,
        patch.year,
        patch.venue,
        patch.volume,
        patch.issue,
        patch.pages,
        patch.publisher,
        patch.place,
        patch.edition,
        patch.editors_json,
        patch.booktitle,
        patch.entry_type,
        hasQuoteLocator ? 1 : 0,
        patch.quote_locator ?? null,
        hasMethodology ? 1 : 0,
        patch.study_design ?? null,
        hasMethodology ? 1 : 0,
        patch.sample_size ?? null,
        hasMethodology ? 1 : 0,
        patch.sample_description ?? null,
        hasMethodology ? 1 : 0,
        patch.peer_reviewed ?? null,
        sourceId
      )
    this.logEvent(src.project_id, actor, 'source.imprint', { source_id: sourceId })
    this.touchProject(src.project_id)
    return this.getSource(sourceId)!
  }

  // ---------- Träger / Fundstelle (v18) ----------
  ensureCarrier(input: {
    project_id: string
    registrable_domain: string
    canonical_url: string
    actor: string
  }): Carrier {
    const existing = this.getCarrierByDomain(input.project_id, input.registrable_domain)
    if (existing) return existing
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO carriers (id, project_id, registrable_domain, canonical_url, display_name, carrier_kind, created_at)
         VALUES (?, ?, ?, ?, NULL, 'unknown', ?)`
      )
      .run(id, input.project_id, input.registrable_domain, input.canonical_url, nowIso())
    this.logEvent(input.project_id, input.actor, 'carrier.created', { carrier_id: id, domain: input.registrable_domain })
    return this.getCarrier(id)!
  }

  getCarrier(id: string): Carrier | undefined {
    return this.db.prepare(`SELECT * FROM carriers WHERE id = ?`).get(id) as Carrier | undefined
  }

  getCarrierByDomain(projectId: string, domain: string): Carrier | undefined {
    return this.db
      .prepare(`SELECT * FROM carriers WHERE project_id = ? AND registrable_domain = ?`)
      .get(projectId, domain) as Carrier | undefined
  }

  listCarriers(projectId: string): Carrier[] {
    return this.db.prepare(`SELECT * FROM carriers WHERE project_id = ? ORDER BY created_at ASC`).all(projectId) as Carrier[]
  }

  upsertCarrierProfile(input: {
    carrier_id: string
    project_id: string
    observed: string
    interpretation: string
    uncertainty: string
    evidence_basis: CarrierEvidenceBasis
    confidence: ConfidenceLevel | null
    self_description_document_id: string | null
    self_description_start: number | null
    self_description_end: number | null
    review_status: ReviewStatus
    actor: string
    carrier_kind?: CarrierKind
    display_name?: string | null
  }): CarrierProfile {
    const existing = this.getCarrierProfileByCarrier(input.carrier_id)
    const ts = nowIso()
    if (input.carrier_kind || input.display_name !== undefined) {
      this.db
        .prepare(`UPDATE carriers SET carrier_kind = COALESCE(?, carrier_kind), display_name = COALESCE(?, display_name) WHERE id = ?`)
        .run(input.carrier_kind ?? null, input.display_name ?? null, input.carrier_id)
    }
    if (existing) {
      this.db
        .prepare(
          `UPDATE carrier_profiles SET
             observed = ?, interpretation = ?, uncertainty = ?, evidence_basis = ?, confidence = ?,
             self_description_document_id = ?, self_description_start = ?, self_description_end = ?,
             review_status = ?, created_at = ?, created_by = ?
           WHERE id = ?`
        )
        .run(
          input.observed,
          input.interpretation,
          input.uncertainty,
          input.evidence_basis,
          input.confidence,
          input.self_description_document_id,
          input.self_description_start,
          input.self_description_end,
          input.review_status,
          ts,
          input.actor,
          existing.id
        )
      this.logEvent(input.project_id, input.actor, 'carrier.profile_updated', { profile_id: existing.id, carrier_id: input.carrier_id })
      return this.getCarrierProfile(existing.id)!
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO carrier_profiles (
           id, carrier_id, project_id, observed, interpretation, uncertainty, evidence_basis, confidence,
           self_description_document_id, self_description_start, self_description_end, review_status, created_at, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.carrier_id,
        input.project_id,
        input.observed,
        input.interpretation,
        input.uncertainty,
        input.evidence_basis,
        input.confidence,
        input.self_description_document_id,
        input.self_description_start,
        input.self_description_end,
        input.review_status,
        ts,
        input.actor
      )
    this.logEvent(input.project_id, input.actor, 'carrier.profile_created', { profile_id: id, carrier_id: input.carrier_id })
    return this.getCarrierProfile(id)!
  }

  getCarrierProfile(id: string): CarrierProfile | undefined {
    return this.db.prepare(`SELECT * FROM carrier_profiles WHERE id = ?`).get(id) as CarrierProfile | undefined
  }

  getCarrierProfileByCarrier(carrierId: string): CarrierProfile | undefined {
    return this.db.prepare(`SELECT * FROM carrier_profiles WHERE carrier_id = ?`).get(carrierId) as CarrierProfile | undefined
  }

  listCarrierProfiles(projectId: string): CarrierProfile[] {
    return this.db
      .prepare(`SELECT * FROM carrier_profiles WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as CarrierProfile[]
  }

  signCarrierProfileHuman(
    id: string,
    verdict: 'human_signed' | 'rejected',
    note: string | null,
    reviewer: string
  ): void {
    this.tx(() => {
      const profile = this.getCarrierProfile(id)
      if (!profile) throw new Error(`carrier_profile ${id} not found`)
      this.db.prepare(`UPDATE carrier_profiles SET review_status = ? WHERE id = ?`).run(verdict, id)
      this.addReview({
        entity_type: 'carrier_profile',
        entity_id: id,
        reviewer_type: 'human',
        reviewer_id: reviewer,
        verdict: verdict === 'human_signed' ? 'approved' : 'rejected',
        confidence: 'high',
        evidence_span: null,
        source_snapshot_hash: null,
        note,
        method: 'human_signoff',
      })
      this.logEvent(profile.project_id, reviewer, 'carrier.signed', { profile_id: id, verdict })
    })
  }

  replaceCarrierSignals(profileId: string): void {
    this.db.prepare(`DELETE FROM carrier_signals WHERE carrier_profile_id = ?`).run(profileId)
  }

  addCarrierSignal(input: {
    carrier_profile_id: string
    signal_kind: CarrierSignalKind
    label: string
    detail: string
    origin: CarrierSignalOrigin
    document_id?: string | null
    quote_start?: number | null
    quote_end?: number | null
    watchlist_id?: string | null
  }): CarrierSignal {
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO carrier_signals (
           id, carrier_profile_id, signal_kind, label, detail, origin, document_id, quote_start, quote_end, watchlist_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.carrier_profile_id,
        input.signal_kind,
        input.label,
        input.detail,
        input.origin,
        input.document_id ?? null,
        input.quote_start ?? null,
        input.quote_end ?? null,
        input.watchlist_id ?? null,
        nowIso()
      )
    return this.db.prepare(`SELECT * FROM carrier_signals WHERE id = ?`).get(id) as CarrierSignal
  }

  listCarrierSignals(profileId: string): CarrierSignal[] {
    return this.db
      .prepare(`SELECT * FROM carrier_signals WHERE carrier_profile_id = ? ORDER BY created_at ASC`)
      .all(profileId) as CarrierSignal[]
  }

  listAllCarrierSignals(projectId: string): CarrierSignal[] {
    return this.db
      .prepare(
        `SELECT s.* FROM carrier_signals s
         JOIN carrier_profiles p ON p.id = s.carrier_profile_id
         WHERE p.project_id = ? ORDER BY s.created_at ASC`
      )
      .all(projectId) as CarrierSignal[]
  }

  ensureDocumentContext(input: {
    project_id: string
    document_id: string
    parent_document_id: string | null
    carrier_id: string
    discovery_url: string
    discovery_method: DiscoveryMethod
    search_log_id?: string | null
    screening_candidate_id?: string | null
    actor: string
  }): DocumentContext {
    const existing = this.db
      .prepare(`SELECT * FROM document_contexts WHERE document_id = ? AND discovery_url = ?`)
      .get(input.document_id, input.discovery_url) as DocumentContext | undefined
    if (existing) {
      if (input.parent_document_id && !existing.parent_document_id) {
        this.db
          .prepare(`UPDATE document_contexts SET parent_document_id = ? WHERE id = ?`)
          .run(input.parent_document_id, existing.id)
        return this.getDocumentContext(existing.id)!
      }
      return existing
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO document_contexts (
           id, project_id, document_id, parent_document_id, carrier_id, discovery_url, discovery_method,
           search_log_id, screening_candidate_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.project_id,
        input.document_id,
        input.parent_document_id,
        input.carrier_id,
        input.discovery_url,
        input.discovery_method,
        input.search_log_id ?? null,
        input.screening_candidate_id ?? null,
        nowIso()
      )
    this.logEvent(input.project_id, input.actor, 'document.context', {
      context_id: id,
      document_id: input.document_id,
      carrier_id: input.carrier_id,
    })
    return this.getDocumentContext(id)!
  }

  getDocumentContext(id: string): DocumentContext | undefined {
    return this.db.prepare(`SELECT * FROM document_contexts WHERE id = ?`).get(id) as DocumentContext | undefined
  }

  getLatestDocumentContext(documentId: string): DocumentContext | undefined {
    return this.db
      .prepare(`SELECT * FROM document_contexts WHERE document_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(documentId) as DocumentContext | undefined
  }

  listDocumentContexts(projectId: string): DocumentContext[] {
    return this.db
      .prepare(`SELECT * FROM document_contexts WHERE project_id = ? ORDER BY created_at ASC`)
      .all(projectId) as DocumentContext[]
  }

  addWatchlistEntry(input: {
    project_id: string
    list_kind: WatchlistKind
    domain: string
    note: string
    actor: string
  }): CarrierWatchlistEntry {
    const existing = this.db
      .prepare(`SELECT * FROM carrier_watchlist WHERE project_id = ? AND domain = ?`)
      .get(input.project_id, input.domain) as CarrierWatchlistEntry | undefined
    if (existing) {
      this.db
        .prepare(`UPDATE carrier_watchlist SET list_kind = ?, note = ?, created_by = ? WHERE id = ?`)
        .run(input.list_kind, input.note, input.actor, existing.id)
      this.logEvent(input.project_id, input.actor, 'watchlist.updated', { watchlist_id: existing.id, domain: input.domain })
      return this.getWatchlistEntry(existing.id)!
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO carrier_watchlist (id, project_id, list_kind, domain, note, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.project_id, input.list_kind, input.domain, input.note, nowIso(), input.actor)
    this.logEvent(input.project_id, input.actor, 'watchlist.added', { watchlist_id: id, domain: input.domain })
    return this.getWatchlistEntry(id)!
  }

  getWatchlistEntry(id: string): CarrierWatchlistEntry | undefined {
    return this.db.prepare(`SELECT * FROM carrier_watchlist WHERE id = ?`).get(id) as CarrierWatchlistEntry | undefined
  }

  removeWatchlistEntry(id: string, actor: string): void {
    const row = this.getWatchlistEntry(id)
    if (!row) return
    this.db.prepare(`DELETE FROM carrier_watchlist WHERE id = ?`).run(id)
    this.logEvent(row.project_id, actor, 'watchlist.removed', { watchlist_id: id, domain: row.domain })
  }

  listWatchlist(projectId: string): CarrierWatchlistEntry[] {
    return this.db
      .prepare(`SELECT * FROM carrier_watchlist WHERE project_id = ? ORDER BY domain ASC`)
      .all(projectId) as CarrierWatchlistEntry[]
  }

  findWatchlistHits(projectId: string, domain: string): CarrierWatchlistEntry[] {
    const all = this.listWatchlist(projectId)
    const needle = domain.toLowerCase()
    return all.filter((row) => needle === row.domain || needle.endsWith(`.${row.domain}`) || row.domain.endsWith(`.${needle}`))
  }

  // ---------- Synthese je Quelle (v26) ----------
  upsertSourceSynthesis(input: {
    source_id: string
    project_id: string
    summary: string
    quotes: SynthesisQuote[]
    actor: string
  }): SourceSynthesis {
    const now = nowIso()
    this.db
      .prepare(
        `INSERT INTO source_syntheses (source_id, project_id, summary, quotes_json, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET
           summary = excluded.summary,
           quotes_json = excluded.quotes_json,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`
      )
      .run(input.source_id, input.project_id, input.summary, JSON.stringify(input.quotes), now, input.actor)
    this.logEvent(input.project_id, input.actor, 'source.synthesis', {
      source_id: input.source_id,
      quotes: input.quotes.length,
    })
    return this.getSourceSynthesis(input.source_id)!
  }

  getSourceSynthesis(sourceId: string): SourceSynthesis | undefined {
    const row = this.db.prepare(`SELECT * FROM source_syntheses WHERE source_id = ?`).get(sourceId) as
      | SynthesisRow
      | undefined
    return row ? mapSynthesis(row) : undefined
  }

  listSourceSyntheses(projectId: string): SourceSynthesis[] {
    const rows = this.db
      .prepare(`SELECT * FROM source_syntheses WHERE project_id = ? ORDER BY updated_at ASC`)
      .all(projectId) as SynthesisRow[]
    return rows.map(mapSynthesis)
  }

  // ---------- Aggregat ----------
  getProjectState(projectId: string): ProjectState {
    const project = this.getProject(projectId)
    if (!project) throw new Error(`project ${projectId} not found`)
    return {
      project,
      sources: this.listSources(projectId),
      extractions: this.listExtractions(projectId),
      claims: this.listClaims(projectId),
      links: this.listLinks(projectId),
      reportVersions: this.listReportVersions(projectId),
      chatMessages: this.listChatMessages(projectId),
      reviews: this.listReviews(projectId),
      uncertaintyFlags: this.listUncertaintyFlags(projectId),
      searchLog: this.listSearchLog(projectId),
      searchReflections: this.listSearchReflections(projectId),
      excludedSources: this.listExcludedSources(projectId),
      screeningCandidates: this.listScreeningCandidates(projectId),
      carriers: this.listCarriers(projectId),
      carrierProfiles: this.listCarrierProfiles(projectId),
      carrierSignals: this.listAllCarrierSignals(projectId),
      documentContexts: this.listDocumentContexts(projectId),
      carrierWatchlist: this.listWatchlist(projectId),
      subQuestions: this.listSubQuestions(projectId),
      rounds: this.listRounds(projectId),
      marks: this.listMarks(projectId),
      visualVersions: this.listVisualVersions(projectId),
      researchBrief: this.getAdoptedBrief(projectId) ?? this.getLatestBrief(projectId) ?? null,
      pendingBriefDraft: pendingBriefDraft(this.getAdoptedBrief(projectId), this.getLatestDraftBrief(projectId)),
      documents: this.listDocuments(projectId),
      notes: this.listNotes(projectId),
      linked_research: null,
      related_research: [],
      project_notes: '',
      lane_notes: [],
      biblio_suggestions: this.listBiblioSuggestions(projectId),
      syntheses: this.listSourceSyntheses(projectId),
    }
  }

  // ---------- Bibliografie-Vorschläge (v20) ----------
  addBiblioSuggestion(input: {
    source_id: string
    project_id: string
    proposed_doi: string
    proposed_title?: string | null
    proposed_authors?: string[]
    proposed_year?: number | null
    proposed_venue?: string | null
    proposed_entry_type?: BibEntryType | null
    proposed_source_kind?: SourceKind | null
    title_overlap?: number | null
    reason: string
    found_via: BiblioFoundVia
    document_id?: string | null
    quote_start?: number | null
    quote_end?: number | null
    actor: string
  }): BiblioSuggestion {
    this.db
      .prepare(
        `UPDATE biblio_suggestions SET status = 'rejected', decided_at = ?, decided_by = ? WHERE source_id = ? AND status = 'pending'`
      )
      .run(nowIso(), input.actor, input.source_id)
    const id = randomUUID()
    const ts = nowIso()
    this.db
      .prepare(
        `INSERT INTO biblio_suggestions (
           id, source_id, project_id, proposed_doi, proposed_title, proposed_authors_json,
           proposed_year, proposed_venue, proposed_entry_type, proposed_source_kind, title_overlap,
           reason, found_via, document_id, quote_start, quote_end, status, created_at, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      )
      .run(
        id,
        input.source_id,
        input.project_id,
        input.proposed_doi,
        input.proposed_title ?? null,
        JSON.stringify(input.proposed_authors ?? []),
        input.proposed_year ?? null,
        input.proposed_venue ?? null,
        input.proposed_entry_type ?? null,
        input.proposed_source_kind ?? null,
        input.title_overlap ?? null,
        input.reason,
        input.found_via,
        input.document_id ?? null,
        input.quote_start ?? null,
        input.quote_end ?? null,
        ts,
        input.actor
      )
    this.logEvent(input.project_id, input.actor, 'biblio.suggested', { suggestion_id: id, source_id: input.source_id, doi: input.proposed_doi })
    return this.getBiblioSuggestion(id)!
  }

  getBiblioSuggestion(id: string): BiblioSuggestion | undefined {
    const row = this.db.prepare(`SELECT * FROM biblio_suggestions WHERE id = ?`).get(id) as BiblioSuggestionRow | undefined
    return row ? mapBiblioSuggestion(row) : undefined
  }

  listBiblioSuggestions(projectId: string): BiblioSuggestion[] {
    const rows = this.db
      .prepare(`SELECT * FROM biblio_suggestions WHERE project_id = ? ORDER BY created_at DESC`)
      .all(projectId) as BiblioSuggestionRow[]
    return rows.map(mapBiblioSuggestion)
  }

  decideBiblioSuggestion(id: string, status: 'accepted' | 'rejected', actor: string): BiblioSuggestion | undefined {
    const existing = this.getBiblioSuggestion(id)
    if (!existing) return undefined
    this.db
      .prepare(`UPDATE biblio_suggestions SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?`)
      .run(status, nowIso(), actor, id)
    this.logEvent(existing.project_id, actor, status === 'accepted' ? 'biblio.accepted' : 'biblio.rejected', {
      suggestion_id: id,
      source_id: existing.source_id,
    })
    return this.getBiblioSuggestion(id)
  }

  // ---------- Notizen (Notebook) ----------
  addNote(input: {
    project_id: string
    title: string
    body_markdown: string
    file_name: string
    origin?: NoteOrigin
    citations?: NoteCitation[]
  }): Note {
    const id = randomUUID()
    const ts = nowIso()
    const origin: NoteOrigin = input.origin ?? 'human'
    const citations = input.citations ?? []
    this.db
      .prepare(
        `INSERT INTO notes (id, project_id, title, body_markdown, file_name, origin, citations_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.project_id, input.title, input.body_markdown, input.file_name, origin, JSON.stringify(citations), ts, ts)
    return this.getNote(id)!
  }

  getNote(id: string): Note | undefined {
    const row = this.db.prepare(`SELECT * FROM notes WHERE id = ?`).get(id) as NoteRow | undefined
    return row ? mapNote(row) : undefined
  }

  listNotes(projectId: string): Note[] {
    const rows = this.db
      .prepare(`SELECT * FROM notes WHERE project_id = ? ORDER BY updated_at DESC`)
      .all(projectId) as NoteRow[]
    return rows.map(mapNote)
  }

  updateNote(
    id: string,
    patch: { title?: string; body_markdown?: string; file_name?: string; citations?: NoteCitation[] }
  ): Note | undefined {
    const current = this.getNote(id)
    if (!current) return undefined
    const title = patch.title ?? current.title
    const body = patch.body_markdown ?? current.body_markdown
    const fileName = patch.file_name ?? current.file_name
    const citations = patch.citations ?? current.citations
    this.db
      .prepare(`UPDATE notes SET title = ?, body_markdown = ?, file_name = ?, citations_json = ?, updated_at = ? WHERE id = ?`)
      .run(title, body, fileName, JSON.stringify(citations), nowIso(), id)
    this.touchProject(current.project_id)
    return this.getNote(id)
  }

  deleteNote(id: string): boolean {
    const current = this.getNote(id)
    if (!current) return false
    this.db.prepare(`DELETE FROM notes WHERE id = ?`).run(id)
    return true
  }

  searchSources(projectId: string, query: string): Source[] {
    const fts = buildFtsMatchQuery(query, 'AND')
    if (!fts) return []
    const rows = this.db
      .prepare(
        `SELECT s.* FROM sources_fts f JOIN sources s ON s.rowid = f.rowid
         WHERE sources_fts MATCH ? AND s.project_id = ? LIMIT 50`
      )
      .all(fts, projectId) as Source[]
    return this.hydrateSources(rows)
  }

  /** Volltextsuche im Korpus. Liefert Treffer mit Zeichenpositionen, kein Zitat-Abschreiben. */
  searchDocuments(projectId: string, query: string): DocumentSearchHit[] {
    const q = query.trim()
    const andQuery = buildFtsMatchQuery(q, 'AND')
    if (!andQuery) return []
    type DocSearchRow = {
      id: string
      title: string | null
      url: string
      origin: string | null
      char_len: number
      text: string
    }
    const stmt = this.db.prepare(
      `SELECT d.id, d.title, d.url, d.origin, d.char_len, d.text
       FROM documents_fts f JOIN documents d ON d.rowid = f.rowid
       WHERE documents_fts MATCH ? AND d.project_id = ? AND d.status != 'excluded'
       LIMIT 20`
    )
    let rows: DocSearchRow[] = []
    try {
      rows = stmt.all(andQuery, projectId) as DocSearchRow[]
      // Bei >= 3 Suchbegriffen auch Dokumente mit Teil-Übereinstimmung (mind. 2 Terme) nachziehen,
      // damit ein einzelnes fehlendes Synonym nicht das gesamte Paper versteckt.
      const terms = extractCorpusTerms(q)
      if (rows.length < 5 && terms.length >= 3) {
        const seen = new Set(rows.map((r) => r.id))
        const orQuery = buildFtsMatchQuery(q, 'OR')
        const extra = (stmt.all(orQuery, projectId) as DocSearchRow[]).filter((r) => !seen.has(r.id))
        rows = [...rows, ...extra].slice(0, 20)
      }
    } catch {
      return []
    }
    const hits = rows
      .map((row) => ({
        document_id: row.id,
        title: row.title,
        url: row.url,
        origin: mapDocumentOrigin(row.origin),
        char_len: row.char_len,
        matches: findTextMatches(row.text, q),
      }))
      .filter((h) => h.matches.length > 0)
    hits.sort((a, b) => (b.matches[0]?.matched_terms ?? 0) - (a.matches[0]?.matched_terms ?? 0))
    return hits
  }
}

export interface ScreeningHitInput {
  title: string
  authors: string[]
  year: number | null
  doi: string | null
  url: string | null
  oa_url: string | null
  venue: string | null
  abstract: string | null
  cited_by_count: number | null
  is_open_access: boolean | null
  is_retracted?: boolean
  retraction_note?: string | null
  found_via: string[]
}

interface ScreeningRow {
  id: string
  project_id: string
  doi: string | null
  url: string
  oa_url: string | null
  title: string
  authors_json: string
  year: number | null
  venue: string | null
  abstract: string | null
  cited_by_count: number | null
  is_open_access: number | null
  is_retracted?: number | null
  retraction_note?: string | null
  found_via_json: string
  query: string | null
  search_log_id: string | null
  status: ScreeningStatus
  decision_reason: string | null
  decided_at: string | null
  decided_by: string | null
  document_id: string | null
  parent_url?: string | null
  shortlisted?: number | null
  shortlist_note?: string | null
  created_at: string
  updated_at: string
}

interface DocumentRow {
  id: string
  project_id: string
  url: string
  title: string | null
  text?: string
  char_len: number
  content_hash: string
  fetched_at: string
  fetched_by: string
  purpose: string | null
  status: DocumentStatus
  origin?: string | null
  filename?: string | null
  external_path?: string | null
  page_starts_json?: string | null
  page_labels_json?: string | null
  capture_reason?: string | null
  document_role?: string | null
}

interface ProjectRow {
  id: string
  title: string
  research_question: string
  mode: ProjectMode
  kind?: string | null
  linked_research_id?: string | null
  policy_preset: string | null
  easy_writing_dir: string | null
  penwright_dir?: string | null
  created_at: string
  updated_at: string
}

interface ProjectSummaryRow extends ProjectRow {
  source_count: number
  pending_count: number
  signed_count: number
  claim_count: number
  version_count: number
  note_count?: number
}

interface NoteRow {
  id: string
  project_id: string
  title: string
  body_markdown: string
  file_name: string
  origin: string
  citations_json: string
  created_at: string
  updated_at: string
}

function mapProjectKind(kind: string | null | undefined): ProjectKind {
  return kind === 'notebook' ? 'notebook' : 'research'
}

function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    title: row.title,
    research_question: row.research_question,
    mode: row.mode,
    kind: mapProjectKind(row.kind),
    policy_preset: row.policy_preset,
    easy_writing_dir: row.easy_writing_dir,
    penwright_dir: row.penwright_dir ?? null,
    linked_research_id: row.linked_research_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function mapProjectSummary(row: ProjectSummaryRow): ProjectSummary {
  return {
    ...mapProject(row),
    source_count: Number(row.source_count) || 0,
    pending_count: Number(row.pending_count) || 0,
    signed_count: Number(row.signed_count) || 0,
    claim_count: Number(row.claim_count) || 0,
    version_count: Number(row.version_count) || 0,
    note_count: Number(row.note_count) || 0,
  }
}

function mapDocumentOrigin(origin: string | null | undefined): DocumentOrigin {
  if (origin === 'upload') return 'upload'
  if (origin === 'youtube') return 'youtube'
  return 'fetched'
}

function mapNoteOrigin(origin: string): NoteOrigin {
  if (origin === 'chat') return 'chat'
  if (origin === 'agent') return 'agent'
  return 'human'
}

function mapNote(row: NoteRow): Note {
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    body_markdown: row.body_markdown,
    file_name: row.file_name,
    origin: mapNoteOrigin(row.origin),
    citations: parseNoteCitations(row.citations_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function parseNoteCitations(raw: string): NoteCitation[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((c): c is NoteCitation => {
      if (!c || typeof c !== 'object') return false
      const rec = c as Record<string, unknown>
      return (
        typeof rec.document_id === 'string' &&
        typeof rec.quote_start === 'number' &&
        typeof rec.quote_end === 'number' &&
        typeof rec.quote === 'string'
      )
    })
  } catch {
    return []
  }
}

function parsePageStarts(raw: string | null | undefined): number[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || !parsed.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
    return parsed
  } catch {
    return null
  }
}

function parsePageLabels(raw: string | null | undefined): string[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || !parsed.every((s) => typeof s === 'string')) return null
    return parsed.length > 0 ? parsed : null
  } catch {
    return null
  }
}

function mapDocument(row: DocumentRow): FetchedDocument {
  return {
    id: row.id,
    project_id: row.project_id,
    url: row.url,
    title: row.title,
    text: row.text ?? '',
    char_len: row.char_len,
    content_hash: row.content_hash,
    fetched_at: row.fetched_at,
    fetched_by: row.fetched_by,
    purpose: row.purpose,
    status: row.status,
    origin: mapDocumentOrigin(row.origin),
    filename: row.filename ?? null,
    external_path: row.external_path ?? null,
    page_starts: parsePageStarts(row.page_starts_json),
    page_labels: parsePageLabels(row.page_labels_json),
    capture_reason: row.capture_reason ?? null,
    document_role: mapDocumentRole(row.document_role),
  }
}

function mapDocumentRole(raw: string | null | undefined): DocumentRole {
  switch (raw) {
    case 'landing':
    case 'imprint':
    case 'about':
    case 'other':
    case 'work':
      return raw
    default:
      return 'work'
  }
}

function mapDocumentMeta(row: DocumentRow): Omit<FetchedDocument, 'text'> {
  const { text: _text, ...meta } = mapDocument(row)
  return meta
}

function parseJsonStrings(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
  } catch {
    return []
  }
}

interface BiblioSuggestionRow {
  id: string
  source_id: string
  project_id: string
  proposed_doi: string
  proposed_title: string | null
  proposed_authors_json: string | null
  proposed_year: number | null
  proposed_venue: string | null
  proposed_entry_type: BibEntryType | null
  proposed_source_kind: SourceKind | null
  title_overlap: number | null
  reason: string
  found_via: BiblioFoundVia
  document_id: string | null
  quote_start: number | null
  quote_end: number | null
  status: BiblioSuggestionStatus
  created_at: string
  created_by: string
  decided_at: string | null
  decided_by: string | null
}

function mapBiblioSuggestion(row: BiblioSuggestionRow): BiblioSuggestion {
  return {
    id: row.id,
    source_id: row.source_id,
    project_id: row.project_id,
    proposed_doi: row.proposed_doi,
    proposed_title: row.proposed_title,
    proposed_authors: parseJsonStrings(row.proposed_authors_json),
    proposed_year: row.proposed_year,
    proposed_venue: row.proposed_venue,
    proposed_entry_type: row.proposed_entry_type,
    proposed_source_kind: row.proposed_source_kind,
    title_overlap: row.title_overlap,
    reason: row.reason,
    found_via: row.found_via,
    document_id: row.document_id,
    quote_start: row.quote_start,
    quote_end: row.quote_end,
    status: row.status,
    created_at: row.created_at,
    created_by: row.created_by,
    decided_at: row.decided_at,
    decided_by: row.decided_by,
  }
}

function uniqueStrings(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))]
}

export function canonicalScreeningUrl(raw: string): string {
  try {
    const u = new URL(raw)
    u.hash = ''
    u.pathname = u.pathname.replace(/\/+$/, '') || '/'
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || key === 'fbclid' || key === 'ref') u.searchParams.delete(key)
    }
    u.hostname = u.hostname.toLowerCase()
    return u.toString()
  } catch {
    return raw.trim()
  }
}

function screeningIdentity(hit: ScreeningHitInput): { doi: string | null; url: string } | null {
  const doi = hit.doi?.trim() ? hit.doi.trim().toLowerCase() : null
  const rawUrl = hit.url?.trim() || (doi ? `https://doi.org/${doi}` : null)
  if (!rawUrl) return null
  return { doi, url: canonicalScreeningUrl(rawUrl) }
}

interface AssessmentRow {
  id: string
  project_id: string
  candidate_id: string
  sub_question_id: string
  role: string
  boundary_subtype: string | null
  evidence_quality_score: number
  nuance_summary: string | null
  thematic_relevance: number
  slot: string | null
}

function mapAssessment(row: AssessmentRow): ScreeningAssessmentRecord {
  const slot: LiteratureSlot | null = row.slot === 'supporting' || row.slot === 'boundary' ? row.slot : null
  return {
    id: row.id,
    project_id: row.project_id,
    candidate_id: row.candidate_id,
    sub_question_id: row.sub_question_id,
    role: isAbstractRole(row.role) ? row.role : 'irrelevant',
    boundary_subtype: isBoundarySubtype(row.boundary_subtype) ? row.boundary_subtype : null,
    evidence_quality_score: row.evidence_quality_score,
    nuance_summary: row.nuance_summary,
    thematic_relevance: row.thematic_relevance,
    slot,
  }
}

function mapScreening(row: ScreeningRow): ScreeningCandidate {
  return {
    id: row.id,
    project_id: row.project_id,
    doi: row.doi,
    url: row.url,
    oa_url: row.oa_url,
    title: row.title,
    authors: parseJsonStrings(row.authors_json),
    year: row.year,
    venue: row.venue,
    abstract: row.abstract,
    cited_by_count: row.cited_by_count,
    is_open_access: row.is_open_access == null ? null : row.is_open_access === 1,
    is_retracted: row.is_retracted === 1,
    retraction_note: row.retraction_note ?? null,
    found_via: parseJsonStrings(row.found_via_json),
    query: row.query,
    search_log_id: row.search_log_id,
    status: row.status,
    decision_reason: row.decision_reason,
    decided_at: row.decided_at,
    decided_by: row.decided_by,
    document_id: row.document_id,
    shortlisted: row.shortlisted === 1,
    shortlist_note: row.shortlist_note ?? null,
    parent_url: row.parent_url ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

interface BriefRow {
  id: string
  project_id: string
  status: BriefStatus
  deliverable: BriefDeliverable
  audience: string
  goal: string
  frames_json: string
  chosen_frame_key: string
  inclusion: string
  exclusion: string
  sub_questions_json: string
  stop_rule: string
  taboos: string
  markdown: string
  year_from: number | null
  year_to: number | null
  min_empirical: number | null
  discipline: BriefDiscipline | null
  created_at: string
  created_by: string
  adopted_at: string | null
  adopted_by: string | null
}

function mapBrief(row: BriefRow): ResearchBrief {
  let frames: ResearchFrame[] = []
  let subQuestions: string[] = []
  try {
    frames = JSON.parse(row.frames_json) as ResearchFrame[]
  } catch {
    frames = []
  }
  try {
    subQuestions = JSON.parse(row.sub_questions_json) as string[]
  } catch {
    subQuestions = []
  }
  return {
    id: row.id,
    project_id: row.project_id,
    status: row.status,
    deliverable: row.deliverable,
    audience: row.audience,
    goal: row.goal,
    frames,
    chosen_frame_key: row.chosen_frame_key,
    inclusion: row.inclusion,
    exclusion: row.exclusion,
    sub_questions: subQuestions,
    stop_rule: row.stop_rule,
    taboos: row.taboos,
    markdown: row.markdown,
    year_from: row.year_from,
    year_to: row.year_to,
    min_empirical: row.min_empirical,
    discipline: row.discipline,
    created_at: row.created_at,
    created_by: row.created_by,
    adopted_at: row.adopted_at,
    adopted_by: row.adopted_by,
  }
}

type SynthesisRow = {
  source_id: string
  project_id: string
  summary: string
  quotes_json: string
  updated_at: string
  updated_by: string
}

function mapSynthesis(row: SynthesisRow): SourceSynthesis {
  return {
    source_id: row.source_id,
    project_id: row.project_id,
    summary: row.summary,
    quotes: parseSynthesisQuotes(row.quotes_json),
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  }
}

function parseSynthesisQuotes(raw: string): SynthesisQuote[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const quotes: SynthesisQuote[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const quote = item as Partial<SynthesisQuote>
      if (typeof quote.quote !== 'string' || typeof quote.quote_start !== 'number' || typeof quote.quote_end !== 'number') {
        continue
      }
      quotes.push({
        quote: quote.quote,
        page: typeof quote.page === 'string' ? quote.page : null,
        page_hint: typeof quote.page_hint === 'string' ? quote.page_hint : null,
        locator: typeof quote.locator === 'string' ? quote.locator : null,
        quote_start: quote.quote_start,
        quote_end: quote.quote_end,
      })
    }
    return quotes
  } catch {
    return []
  }
}
