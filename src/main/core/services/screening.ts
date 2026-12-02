import { createHash } from 'crypto'
import { z } from 'zod'
import type { Repo } from '../repo'
import type { FetchDocumentResult } from './research'
import { fetchDocument, recordExclusion, ServiceError, FETCH_PICK_HINT } from './research'
import type { FetchedDocument, ScreeningCandidate, ScreeningStatus } from '../../../shared/types'

export const screenExcludeSchemaReasonMin = 10
export const WAIT_SCREENING_DEFAULT_MS = 90_000
export const WAIT_SCREENING_MAX_MS = 300_000
export const WAIT_SCREENING_POLL_MS = 500

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function openIdsOf(candidates: ScreeningCandidate[]): Set<string> {
  return new Set(candidates.filter((c) => c.status === 'undecided' || c.status === 'maybe').map((c) => c.id))
}

function screeningNextAction(all: ScreeningCandidate[]): string {
  const included = all.filter((c) => c.status === 'included')
  const open = all.filter((c) => c.status === 'undecided' || c.status === 'maybe').length
  if (all.length === 0) {
    return 'Noch keine Treffer. Nach search_literature liegen sie intern bereit. Abstracts sind keine Quelle. ' + FETCH_PICK_HINT
  }
  if (included.length > 0) {
    const withDoc = included.filter((c) => c.document_id).length
    const capture = included.length - withDoc
    const read =
      withDoc > 0
        ? `Lies read_document auf die ${withDoc} document_id(s), dann add_source mit Offsets.`
        : 'included ohne Dokument: Capture im Korpus oder offene Quellen zuerst dokumentieren, dann fetch_source erneut.'
    const rest = open > 0 ? ` ${open} weitere Treffer — ${FETCH_PICK_HINT}` : ''
    return `${included.length} bereits geholt.${capture > 0 ? ` ${capture} ohne Volltext.` : ''} ${read}${rest}`
  }
  if (open > 0) {
    return `${open} Treffer bereit. ${FETCH_PICK_HINT} Abstracts sind keine Quelle. Nicht wait_for_screening. Treffer, die den Plan nicht treffen: exclude_source.`
  }
  return 'Keine offenen Treffer. Eine neue Suche nach reflect_search — oder fetch_source auf URLs, die nicht schon ausgeschlossen sind.'
}

function assertCandidate(repo: Repo, id: string): ScreeningCandidate {
  const c = repo.getScreeningCandidate(id)
  if (!c) {
    throw new ServiceError(
      'screening_missing',
      'Dieser Treffer liegt nicht auf dem Sichtungstisch.',
      'Lade die Sichtung neu. search_literature legt die Karten an.'
    )
  }
  return c
}

export function listScreeningDesk(
  repo: Repo,
  projectId: string,
  status?: ScreeningStatus | 'open' | 'all'
): {
  counts: Record<ScreeningStatus, number>
  candidates: ScreeningCandidate[]
  next_action: string
} {
  const all = repo.listScreeningCandidates(projectId)
  const counts: Record<ScreeningStatus, number> = { undecided: 0, maybe: 0, included: 0, excluded: 0 }
  for (const c of all) counts[c.status] += 1
  let candidates = all
  if (status === 'open') candidates = all.filter((c) => c.status === 'undecided' || c.status === 'maybe')
  else if (status && status !== 'all') candidates = all.filter((c) => c.status === status)
  return {
    counts,
    candidates,
    next_action: screeningNextAction(all),
  }
}

export async function includeScreeningCandidate(
  repo: Repo,
  candidateId: string,
  actor: string,
  note?: string | null
): Promise<{ candidate: ScreeningCandidate; fetch: FetchDocumentResult }> {
  const c = assertCandidate(repo, candidateId)
  if (c.status === 'excluded') {
    throw new ServiceError(
      'screening_locked',
      'Diese Karte ist schon ausgeschlossen.',
      'Eine ausgeschlossene Karte kommt nicht zurück auf den Tisch.'
    )
  }
  const fetchUrl = c.oa_url || c.url
  if (!fetchUrl.startsWith('http://') && !fetchUrl.startsWith('https://')) {
    throw new ServiceError(
      'screening_no_url',
      'Dieser Treffer hat keine abrufbare URL.',
      'Verwirf die Karte oder öffne die DOI im Browser und lege die PDF auf einen Capture-Auftrag.'
    )
  }
  const reason = note?.trim() ? note.trim() : null
  if (c.status !== 'included') repo.setScreeningDecision(c.id, 'included', actor, reason)
  const parentUrl = c.parent_url || (c.oa_url && c.url !== c.oa_url ? c.url : null)
  const fetch = await fetchDocument(
    repo,
    {
      project_id: c.project_id,
      url: fetchUrl,
      purpose: 'Zur Volltext-Sichtung ausgewählt.',
      parent_url: parentUrl,
    },
    actor
  )
  repo.linkScreeningDocument(c.id, fetch.document_id, actor)
  return { candidate: repo.getScreeningCandidate(c.id)!, fetch }
}

export function excludeScreeningCandidate(
  repo: Repo,
  candidateId: string,
  reason: string,
  actor: string
): ScreeningCandidate {
  const c = assertCandidate(repo, candidateId)
  if (c.status === 'excluded') {
    throw new ServiceError(
      'screening_locked',
      'Diese Karte ist schon ausgeschlossen.',
      'Eine ausgeschlossene Karte kommt nicht zurück auf den Tisch.'
    )
  }
  const blocked = repo.boundaryExclusionForCandidate(c.id)
  if (blocked) {
    throw new ServiceError('boundary_slot', blocked.message, blocked.hint)
  }
  const trimmed = reason.trim()
  if (trimmed.length < screenExcludeSchemaReasonMin) {
    throw new ServiceError(
      'screening_reason',
      `Der Ausschlussgrund muss mindestens ${screenExcludeSchemaReasonMin} Zeichen haben.`,
      'Schreibe, warum der Treffer den Plan nicht trifft (Irrelevanz, Duplikat, Sprache, Qualität).'
    )
  }
  recordExclusion(
    repo,
    {
      project_id: c.project_id,
      url: c.url,
      title: c.title,
      reason: trimmed,
    },
    actor
  )
  return repo.getScreeningCandidate(c.id) ?? { ...c, status: 'excluded', decision_reason: trimmed }
}

export function maybeScreeningCandidate(repo: Repo, candidateId: string, actor: string): ScreeningCandidate {
  const c = assertCandidate(repo, candidateId)
  if (c.status === 'included' || c.status === 'excluded') {
    throw new ServiceError(
      'screening_locked',
      'Diese Karte ist schon entschieden.',
      'Included holst du im Korpus; Excluded bleibt ausgeschlossen.'
    )
  }
  return repo.setScreeningDecision(c.id, 'maybe', actor, null)!
}

export async function includeScreeningInProject(
  repo: Repo,
  projectId: string,
  candidateId: string,
  actor: string,
  note?: string | null
): Promise<{ candidate: ScreeningCandidate; fetch: FetchDocumentResult }> {
  const c = assertCandidate(repo, candidateId)
  if (c.project_id !== projectId) {
    throw new ServiceError(
      'screening_wrong_project',
      'Diese Karte gehört zu einem anderen Projekt.',
      'Rufe list_screening mit der project_id des aktiven Projekts auf und nimm eine id von dort.'
    )
  }
  return includeScreeningCandidate(repo, candidateId, actor, note)
}

export interface WaitScreeningResult {
  waited_ms: number
  timed_out: boolean
  counts: Record<ScreeningStatus, number>
  decided: ScreeningCandidate[]
  still_open: number
  next_action: string
}

/**
 * Blockiert, bis der Mensch mindestens eine offene Karte entscheidet — oder Timeout.
 * Liegen schon included-Karten bereit, kehrt der Aufruf sofort zurück.
 */
export async function waitForScreening(
  repo: Repo,
  input: { project_id: string; timeout_ms?: number; poll_ms?: number }
): Promise<WaitScreeningResult> {
  const timeout = Math.min(input.timeout_ms ?? WAIT_SCREENING_DEFAULT_MS, WAIT_SCREENING_MAX_MS)
  const poll = Math.max(input.poll_ms ?? WAIT_SCREENING_POLL_MS, 20)
  const started = Date.now()

  const snapshot = () => repo.listScreeningCandidates(input.project_id)

  const finish = (all: ScreeningCandidate[], timedOut: boolean, decided: ScreeningCandidate[]): WaitScreeningResult => {
    const counts: Record<ScreeningStatus, number> = { undecided: 0, maybe: 0, included: 0, excluded: 0 }
    for (const c of all) counts[c.status] += 1
    return {
      waited_ms: Date.now() - started,
      timed_out: timedOut,
      counts,
      decided,
      still_open: counts.undecided + counts.maybe,
      next_action: timedOut && counts.undecided + counts.maybe > 0
        ? `Zeit abgelaufen, ${counts.undecided + counts.maybe} Treffer noch ohne Ordner. Hole wenige passende mit fetch_source, nicht weiter warten.`
        : screeningNextAction(all),
    }
  }

  let all = snapshot()
  const alreadyIncluded = all.filter((c) => c.status === 'included')
  if (alreadyIncluded.length > 0) return finish(all, false, alreadyIncluded)
  if (openIdsOf(all).size === 0) return finish(all, false, [])

  const initialOpen = openIdsOf(all)
  while (Date.now() - started < timeout) {
    await sleep(poll)
    all = snapshot()
    const nowOpen = openIdsOf(all)
    const decided = all.filter((c) => initialOpen.has(c.id) && !nowOpen.has(c.id))
    if (decided.length > 0) return finish(all, false, decided)
  }
  return finish(snapshot(), true, [])
}

export const LIKELY_WORKS_MAX = 10

export const nominateLikelySchema = z.object({
  project_id: z.string().min(1),
  works: z
    .array(
      z.object({
        candidate_id: z.string().min(1),
        note: z.string().trim().min(12).max(400),
      })
    )
    .min(1)
    .max(LIKELY_WORKS_MAX),
})

export interface NominatedWork {
  candidate_id: string
  title: string
  doi: string | null
  cited_by_count: number | null
  document_id: string
}

function linkedDocument(repo: Repo, projectId: string, candidate: ScreeningCandidate): FetchedDocument | null {
  if (candidate.document_id) {
    const linked = repo.getDocument(candidate.document_id)
    if (linked && linked.project_id === projectId && linked.status !== 'excluded') return linked
  }
  const doiUrl = candidate.doi ? `https://doi.org/${candidate.doi.toLowerCase()}` : null
  const listed = repo.listDocuments(projectId).find((doc) => {
    if (doc.status === 'excluded') return false
    if (doc.url === candidate.url) return true
    return doiUrl != null && doc.url.toLowerCase() === doiUrl
  })
  return listed ? (repo.getDocument(listed.id) ?? null) : null
}

function ensureCapture(repo: Repo, candidate: ScreeningCandidate, note: string, actor: string): string {
  const existing = linkedDocument(repo, candidate.project_id, candidate)
  if (existing) {
    if (existing.char_len > 0) {
      throw new ServiceError(
        'shortlist_has_text',
        `„${candidate.title}“ hat schon gespeicherten Text.`,
        'Lies read_document und lege add_source an. Die kurze Liste ist nur für Werke ohne Volltext.'
      )
    }
    repo.ensureCaptureReason(existing.id, `Volltext fehlt. ${note}`)
    return existing.id
  }
  const url = candidate.url || (candidate.doi ? `https://doi.org/${candidate.doi}` : '')
  const doc = repo.addDocument({
    project_id: candidate.project_id,
    url,
    title: candidate.title,
    text: '',
    content_hash: createHash('sha256').update(`capture:${url}`).digest('hex'),
    purpose: 'Volltext fehlt — der Mensch legt die PDF auf dieses Werk.',
    actor,
    origin: 'fetched',
    capture_reason: `Volltext fehlt. ${note}`,
  })
  return doc.id
}

/**
 * Die KI setzt die kurze Liste auf dem Human Desk. Der Screening-Stapel bleibt auf dem Agent-Desk.
 * Jeder Eintrag bekommt einen Capture-Auftrag, an den die bestehende PDF-Ablage andockt.
 */
export function nominateLikelyWorks(
  repo: Repo,
  raw: unknown,
  actor: string
): { count: number; works: NominatedWork[]; hint: string } {
  const parsed = nominateLikelySchema.safeParse(raw)
  if (!parsed.success) {
    throw new ServiceError(
      'shortlist_invalid',
      'Eingabe ungültig — ' + parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; '),
      `Höchstens ${LIKELY_WORKS_MAX} Werke. Jedes braucht candidate_id und eine Notiz: wie oft zitiert, und woher die Referenz kommt.`
    )
  }
  const { project_id, works } = parsed.data
  if (new Set(works.map((work) => work.candidate_id)).size !== works.length) {
    throw new ServiceError(
      'shortlist_duplicate',
      'Dieselbe Karte steht zweimal in der Liste.',
      'Jede candidate_id nur einmal.'
    )
  }
  const sources = repo.listSources(project_id)
  const sourceDois = new Set(sources.map((source) => source.doi?.toLowerCase()).filter((doi): doi is string => Boolean(doi)))
  const sourceUrls = new Set(sources.flatMap((source) => [source.url]))
  const ready: Array<{ candidate: ScreeningCandidate; note: string }> = []
  for (const work of works) {
    const candidate = repo.getScreeningCandidate(work.candidate_id)
    if (!candidate || candidate.project_id !== project_id) {
      throw new ServiceError(
        'shortlist_missing',
        `Karte ${work.candidate_id} liegt nicht in diesem Projekt.`,
        'Nimm die id aus list_screening.'
      )
    }
    if (candidate.status === 'excluded' || candidate.is_retracted) {
      throw new ServiceError(
        'shortlist_closed',
        `„${candidate.title}“ ist ausgeschlossen oder zurückgezogen.`,
        'Wähle ein anderes Werk ohne Volltext.'
      )
    }
    const doi = candidate.doi?.toLowerCase()
    if ((doi && sourceDois.has(doi)) || sourceUrls.has(candidate.url) || (candidate.oa_url && sourceUrls.has(candidate.oa_url))) {
      throw new ServiceError(
        'shortlist_already_source',
        `„${candidate.title}“ ist schon eine Quelle.`,
        'Auf die kurze Liste kommen nur Werke, die noch keine Akte haben.'
      )
    }
    if (candidate.oa_url) {
      throw new ServiceError(
        'shortlist_has_oa',
        `„${candidate.title}“ hat einen offenen Volltext.`,
        'Den holst du mit fetch_source. Die kurze Liste ist für Werke ohne oa_url.'
      )
    }
    const existing = linkedDocument(repo, project_id, candidate)
    if (existing && existing.char_len > 0) {
      throw new ServiceError(
        'shortlist_has_text',
        `„${candidate.title}“ hat schon gespeicherten Text.`,
        'Lies read_document und lege add_source an.'
      )
    }
    ready.push({ candidate, note: work.note.trim() })
  }
  const chosen = ready.map(({ candidate, note }) => ({
    id: candidate.id,
    note,
    documentId: ensureCapture(repo, candidate, note, actor),
    title: candidate.title,
    doi: candidate.doi,
    cited_by_count: candidate.cited_by_count,
  }))
  repo.replaceHumanShortlist(
    project_id,
    chosen.map((row) => ({ id: row.id, note: row.note, documentId: row.documentId })),
    actor
  )
  return {
    count: chosen.length,
    works: chosen.map((row) => ({
      candidate_id: row.id,
      title: row.title,
      doi: row.doi,
      cited_by_count: row.cited_by_count,
      document_id: row.documentId,
    })),
    hint:
      'Diese Werke stehen unter „Vermutlich sinnvoll“ auf dem Human Desk. Der Mensch sucht den Volltext selbst und legt die PDF auf genau dieses Werk. ' +
      'Nicht zitieren und kein add_source, bevor read_document Text hat. Danach add_source mit Offsets. Übernehmen und der Penwright-Sync bleiben beim Menschen.',
  }
}
