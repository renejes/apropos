import type { ProjectState, ReviewStatus, ScreeningCandidate, ScreeningStatus, Source } from './types'
import { isWorkDocument } from './types'

export type DeskSurface = 'agent' | 'human'
export type DeskPile = 'open' | 'accepted' | 'rejected'

export type DeskFolder = {
  id: string
  surface: DeskSurface
  pile: DeskPile
  /** record = normale Akte. likely = kurze Liste „Vermutlich sinnvoll“ auf dem Human Desk. */
  section: 'record' | 'likely'
  title: string
  origin: string
  year: number | null
  source: Source | null
  candidate: ScreeningCandidate | null
  documentId: string | null
}

function pileFromReview(status: ReviewStatus): DeskPile {
  switch (status) {
    case 'human_signed':
      return 'accepted'
    case 'rejected':
      return 'rejected'
    case 'pending':
    case 'ai_checked':
      return 'open'
    default: {
      const _never: never = status
      return _never
    }
  }
}

function pileFromScreening(status: ScreeningStatus): DeskPile {
  switch (status) {
    case 'excluded':
      return 'rejected'
    case 'undecided':
    case 'maybe':
    case 'included':
      return 'open'
    default: {
      const _never: never = status
      return _never
    }
  }
}

function claimSource(source: Source, docs: Set<string>, urls: Set<string>, dois: Set<string>): void {
  if (source.document_id) docs.add(source.document_id)
  urls.add(source.url)
  if (source.doi) dois.add(source.doi.toLowerCase())
}

function claimedBySources(sources: Source[]): { docs: Set<string>; urls: Set<string>; dois: Set<string> } {
  const docs = new Set<string>()
  const urls = new Set<string>()
  const dois = new Set<string>()
  for (const source of sources) claimSource(source, docs, urls, dois)
  return { docs, urls, dois }
}

function screeningClaimed(candidate: ScreeningCandidate, docs: Set<string>, urls: Set<string>, dois: Set<string>): boolean {
  if (candidate.document_id && docs.has(candidate.document_id)) return true
  if (urls.has(candidate.url)) return true
  if (candidate.oa_url && urls.has(candidate.oa_url)) return true
  if (candidate.doi && dois.has(candidate.doi.toLowerCase())) return true
  return false
}

function sortFolders(folders: DeskFolder[]): DeskFolder[] {
  const order: Record<DeskPile, number> = { open: 0, accepted: 1, rejected: 2 }
  return folders.sort((a, b) => {
    const pile = order[a.pile] - order[b.pile]
    if (pile !== 0) return pile
    const ta = a.source?.created_at ?? a.candidate?.updated_at ?? a.candidate?.created_at ?? ''
    const tb = b.source?.created_at ?? b.candidate?.updated_at ?? b.candidate?.created_at ?? ''
    return tb.localeCompare(ta)
  })
}

/** Desk: angelegte Quellen, plus die kurze Liste der KI. Der Screening-Stapel bleibt draußen. */
export function buildHumanDeskFolders(
  state: Pick<ProjectState, 'sources'> & Partial<Pick<ProjectState, 'screeningCandidates'>>
): DeskFolder[] {
  const claimed = claimedBySources(state.sources)
  const folders: DeskFolder[] = state.sources.map((source) => ({
    id: `source:${source.id}`,
    surface: 'human',
    pile: pileFromReview(source.review_status),
    section: 'record',
    title: source.title,
    origin: source.url,
    year: source.year,
    source,
    candidate: null,
    documentId: source.document_id,
  }))
  const likely = (state.screeningCandidates ?? [])
    .filter((candidate) => candidate.shortlisted && !screeningClaimed(candidate, claimed.docs, claimed.urls, claimed.dois))
    .sort((a, b) => (b.cited_by_count ?? -1) - (a.cited_by_count ?? -1))
    .map((candidate): DeskFolder => ({
      id: `likely:${candidate.id}`,
      surface: 'human',
      pile: 'open',
      section: 'likely',
      title: candidate.title,
      origin: candidate.venue || candidate.url,
      year: candidate.year,
      source: null,
      candidate,
      documentId: candidate.document_id,
    }))
  return [...sortFolders(folders), ...likely]
}

/** Agent-Desk: Suchtreffer und gelesene Texte, noch ohne Quelle — nur zuschauen. */
export function buildAgentDeskFolders(
  state: Pick<ProjectState, 'sources' | 'screeningCandidates' | 'documents'>
): DeskFolder[] {
  const claimed = claimedBySources(state.sources)
  const folders: DeskFolder[] = []

  for (const candidate of state.screeningCandidates) {
    if (screeningClaimed(candidate, claimed.docs, claimed.urls, claimed.dois)) continue
    folders.push({
      id: `screening:${candidate.id}`,
      surface: 'agent',
      pile: pileFromScreening(candidate.status),
      section: 'record',
      title: candidate.title,
      origin: candidate.venue || candidate.url,
      year: candidate.year,
      source: null,
      candidate,
      documentId: candidate.document_id,
    })
    if (candidate.document_id) claimed.docs.add(candidate.document_id)
    claimed.urls.add(candidate.url)
    if (candidate.oa_url) claimed.urls.add(candidate.oa_url)
    if (candidate.doi) claimed.dois.add(candidate.doi.toLowerCase())
  }

  for (const doc of state.documents) {
    if (!isWorkDocument(doc) || doc.status === 'excluded') continue
    if (claimed.docs.has(doc.id) || claimed.urls.has(doc.url)) continue
    folders.push({
      id: `document:${doc.id}`,
      surface: 'agent',
      pile: 'open',
      section: 'record',
      title: doc.title || doc.filename || doc.url,
      origin: doc.url,
      year: null,
      source: null,
      candidate: null,
      documentId: doc.id,
    })
    claimed.docs.add(doc.id)
    claimed.urls.add(doc.url)
  }

  return sortFolders(folders)
}

/** Teilfrage eines Agent-Desk-Ordners, sobald die Suche einer Lage zugeordnet ist. */
export function agentDeskLaneId(
  folder: DeskFolder,
  state: Pick<ProjectState, 'searchLog' | 'searchReflections'>
): string | null {
  const logId = folder.candidate?.search_log_id
  if (!logId) return null
  const log = state.searchLog.find((entry) => entry.id === logId)
  if (!log?.reflection_id) return null
  return state.searchReflections.find((reflection) => reflection.id === log.reflection_id)?.sub_question_id ?? null
}

export function findDeskFolder(
  folders: DeskFolder[],
  focus: { sourceId?: string | null; documentId?: string | null }
): DeskFolder | undefined {
  if (focus.sourceId) {
    const bySource = folders.find((f) => f.source?.id === focus.sourceId)
    if (bySource) return bySource
  }
  if (focus.documentId) return folders.find((f) => f.documentId === focus.documentId)
  return undefined
}

export function deskSurfaceForFocus(
  state: Pick<ProjectState, 'sources' | 'screeningCandidates' | 'documents'>,
  focus: { sourceId?: string | null; documentId?: string | null }
): DeskSurface {
  if (focus.sourceId && state.sources.some((s) => s.id === focus.sourceId)) return 'human'
  if (focus.documentId && state.sources.some((s) => s.document_id === focus.documentId)) return 'human'
  if (
    focus.documentId &&
    state.screeningCandidates.some((candidate) => candidate.shortlisted && candidate.document_id === focus.documentId)
  ) {
    return 'human'
  }
  return 'agent'
}
