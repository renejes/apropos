import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import { z } from 'zod'
import type { Repo } from '../repo'
import { sourceSubQuestionIds, type Extraction, type FetchedDocument, type ProjectState, type Source } from '../../../shared/types'
import { formatCreatorDisplay } from '../../../shared/authors'
import { resolveCitedPage } from '../../../shared/page-offset'
import { formatSynthesisQuoteLine, synthesisForSource } from '../../../shared/source-synthesis'
import { gegenperspektiveChapters, renderGegenperspektiveMarkdown } from '../../../shared/literature-boundary'
import { formatStudyMethodology, renderSynthesisMatrixMarkdown } from '../../../shared/synthesis-matrix'
import { ServiceError } from '../services/research'
import { formatLocator, locatorStyleForLang, resolveSourcePdfPath } from '../services/biblio'
import { mergeBibliography, rewriteCitekeys } from './bib-merge'
import { renderSearchDocumentation } from './markdown'
import { renderDoNotClaim } from './pack-content'

export const APROPOS_DOSSIER_FILE = 'apropos-dossier.md'
const ROOT_CANDIDATES = ['main.typ', 'document.typ', 'index.typ'] as const

export const penwrightSyncSchema = z.object({
  project_id: z.string().min(1),
  /** Optionaler Zielordner; wenn leer, wird das am Projekt gespeicherte penwright_dir genutzt. */
  out_dir: z.string().min(1).optional(),
})

export interface PenwrightSyncResult {
  dir: string
  bib_file: string
  dossier_file: string
  root_file: string | null
  signed_count: number
  with_pdf_count: number
  remapped_citekeys: Array<{ from: string; to: string }>
  files: string[]
}

function parseOrThrow<T extends z.ZodTypeAny>(schema: T, input: unknown, code: string): z.infer<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
    throw new ServiceError(code, `Eingabe ungültig — ${detail}`, 'Korrigiere GENAU die oben genannten Felder und rufe dasselbe Werkzeug erneut auf.')
  }
  return parsed.data
}

function writeAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, content, 'utf-8')
  renameSync(tmp, filePath)
}

/** Citekey als Dateiname unter sources/. Kein Pfad, keine zweite Endung. */
function pdfFileName(citekey: string): string | null {
  const safe = citekey.trim().replace(/[^\w.-]/g, '')
  if (!safe || safe === '.' || safe === '..' || safe.includes('..')) return null
  return `${safe}.pdf`
}

/**
 * Kopiert die Volltext-PDF in `<projekt>/sources/<citekey>.pdf`.
 * Liefert den absoluten Pfad der Kopie. Liegt keine PDF, bleibt der Eintrag ohne file-Feld.
 */
export function copySignedPdf(projectDir: string, citekey: string, sourcePath: string | null): string | null {
  if (!sourcePath || !existsSync(sourcePath)) return null
  const name = pdfFileName(citekey)
  if (!name) return null
  const destDir = join(projectDir, 'sources')
  const dest = join(destDir, name)
  const srcReal = resolve(sourcePath)
  const destReal = resolve(dest)
  if (srcReal === destReal) return dest
  mkdirSync(destDir, { recursive: true })
  copyFileSync(srcReal, dest)
  return dest
}

function findPenwrightRoot(projectDir: string): string | null {
  for (const name of ROOT_CANDIDATES) {
    const candidate = join(projectDir, name)
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  try {
    const typFiles = readdirSync(projectDir)
      .filter((f) => f.endsWith('.typ') && f !== 'style.typ' && f !== 'macros.typ' && !f.startsWith('.penwright-'))
      .sort()
    if (typFiles.length > 0) return join(projectDir, typFiles[0]!)
  } catch {
    /* leerer Ordner */
  }
  return null
}

function resolvePenwrightBibPlan(projectDir: string, rootFile: string | null): {
  bibAbs: string
  bibRel: string
  callPath: string
} {
  if (rootFile && existsSync(rootFile)) {
    try {
      const rootSrc = readFileSync(rootFile, 'utf-8')
      const match = rootSrc.match(/#bibliography\s*\(\s*"([^"]+)"/)
      if (match?.[1]) {
        const bibAbs = resolve(dirname(rootFile), match[1])
        const rel = relative(projectDir, bibAbs).split(sep).join('/')
        if (!rel.startsWith('..')) {
          return { bibAbs, bibRel: rel, callPath: match[1] }
        }
      }
    } catch {
      /* Fallback */
    }
  }

  const refAtRoot = join(projectDir, 'references.bib')
  if (existsSync(refAtRoot)) {
    const callPath = rootFile ? relative(dirname(rootFile), refAtRoot).split(sep).join('/') : 'references.bib'
    return { bibAbs: refAtRoot, bibRel: 'references.bib', callPath }
  }

  const homeDir = rootFile ? dirname(rootFile) : projectDir
  const bibAbs = join(homeDir, 'references.bib')
  const bibRel = relative(projectDir, bibAbs).split(sep).join('/')
  const callPath = rootFile ? relative(dirname(rootFile), bibAbs).split(sep).join('/') : 'references.bib'
  return { bibAbs, bibRel, callPath }
}

function inferCitationStyle(rootContent: string | null): string | null {
  if (!rootContent) return null
  const langMatch = rootContent.match(/#set\s+text\s*\([^)]*lang\s*:\s*"([a-zA-Z-]+)"/)
  const lang = langMatch?.[1]?.slice(0, 2).toLowerCase()
  if (lang === 'de') return 'deutsche-gesellschaft-für-psychologie'
  return null
}

function ensureBibliographyCall(rootFile: string, callPath: string): boolean {
  let src: string
  try {
    src = readFileSync(rootFile, 'utf-8')
  } catch {
    return false
  }
  if (/#bibliography\s*\(/.test(src)) return false
  const style = inferCitationStyle(src)
  const directive = style
    ? `#bibliography("${callPath}", style: "${style}")`
    : `#bibliography("${callPath}")`
  const next = `${src.replace(/\s*$/, '')}\n\n${directive}\n`
  writeAtomic(rootFile, next)
  return true
}

type DocMeta = Omit<FetchedDocument, 'text'>

function typstCiteFor(
  source: Source,
  docMeta: DocMeta | undefined,
  overrideRange?: { quoteLocator?: string | null; quoteStart?: number | null; quoteEnd?: number | null }
): { cite: string; pageHint: string | null } {
  const key = source.citekey || `src${source.id.slice(0, 8)}`
  const resolved = resolveCitedPage({
    quoteLocator: overrideRange ? overrideRange.quoteLocator : source.quote_locator,
    quoteStart: overrideRange ? overrideRange.quoteStart : source.quote_start,
    quoteEnd: overrideRange ? overrideRange.quoteEnd : source.quote_end,
    pageStarts: docMeta?.page_starts ?? null,
    pageLabels: docMeta?.page_labels ?? null,
    workPages: source.pages,
  })
  if (resolved.citedPage) {
    const loc = formatLocator(resolved.citedPage, 'dgps')
    return { cite: loc ? `@${key}[${loc}]` : `@${key}`, pageHint: null }
  }
  return { cite: `@${key}`, pageHint: resolved.hint }
}

function authorsLabel(authorsJson: string | null): string | null {
  if (!authorsJson) return null
  try {
    const parsed = JSON.parse(authorsJson) as unknown
    if (!Array.isArray(parsed)) return null
    const list = parsed
      .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      .map((a) => formatCreatorDisplay(a))
    if (list.length === 0) return null
    return list.length > 3 ? `${list.slice(0, 3).join(', ')} u. a.` : list.join(', ')
  } catch {
    return null
  }
}

export function renderPenwrightDossier(
  state: ProjectState,
  signedSources: Source[],
  pdfBySourceId: Map<string, string | null>
): string {
  const lines: string[] = [
    `# Research-Dossier · ${state.project.title}`,
    '',
    '> Automatisch aus **apROPos** synchronisiert. Diese Datei wird von Typst **nicht** mitkompiliert — sie dient dir und dem Penwright-Chat-Agenten als geprüfte Belegbasis beim Schreiben.',
    '> Im Typst-Dokument zitierst du direkt mit `@citekey` oder `@citekey[S. 12]`. Die Quell-PDFs liegen in `sources/` dieses Projekts; die Bibliografie verweist auf diese Kopien.',
    '',
    '## Forschungsfrage',
    '',
    state.project.research_question || '_(keine hinterlegt)_',
    '',
  ]

  if (state.researchBrief?.goal) {
    lines.push('## Ziel & Blickwinkel', '', state.researchBrief.goal)
    const chosen = state.researchBrief.frames.find((f) => f.key === state.researchBrief?.chosen_frame_key || f.chosen)
    if (chosen?.label) lines.push('', `- **Gewählter Blickwinkel:** ${chosen.label}`)
    lines.push('')
  }

  const synthesisMd = renderSynthesisMatrixMarkdown({ ...state, sources: signedSources })
  if (synthesisMd.trim()) {
    lines.push(synthesisMd.trimEnd(), '')
  }

  const gegenperspektive = renderGegenperspektiveMarkdown(
    gegenperspektiveChapters({
      chapters: state.subQuestions.map((sq) => ({
        id: sq.id,
        title: sq.question,
        dropped: sq.status === 'dropped',
      })),
      sources: state.sources.map((source) => {
        const synthesis = synthesisForSource(state, source.id)
        return {
          id: source.id,
          title: source.title,
          citekey: source.citekey,
          review_status: source.review_status,
          retracted: source.is_retracted === 1,
          boundary_slots: source.boundary_slots,
          summary: synthesis?.summary ?? null,
          quoteLines: synthesis ? synthesis.quotes.map((quote) => formatSynthesisQuoteLine(source, quote)) : [],
        }
      }),
    })
  )
  if (gegenperspektive.trim()) lines.push(gegenperspektive.trimEnd(), '')

  lines.push(`## Übernommene Quellen (${signedSources.length})`, '')
  if (signedSources.length === 0) {
    lines.push('_Noch keine Quelle auf dem Human Desk übernommen._', '')
  } else {
    for (const s of signedSources) {
      const docMeta = s.document_id ? state.documents.find((d) => d.id === s.document_id) : undefined
      const { cite, pageHint } = typstCiteFor(s, docMeta)
      const authors = authorsLabel(s.authors_json)
      const hasPdf = Boolean(pdfBySourceId.get(s.id))
      lines.push(`### \`${cite}\` — ${s.title}`)
      lines.push('')
      const metaBits = [
        authors,
        s.year ? String(s.year) : null,
        s.venue,
        s.pages ? `S. ${s.pages}` : null,
        s.doi ? `DOI: ${s.doi}` : null,
        hasPdf ? 'PDF verknüpft' : 'ohne lokale PDF',
      ].filter(Boolean)
      if (metaBits.length > 0) lines.push(`- **Angaben:** ${metaBits.join(' · ')}`)
      const methodStr = formatStudyMethodology(s)
      if (methodStr !== 'keine Methodik-Angabe') {
        lines.push(`- **Methodik & Stichprobe:** ${methodStr}`)
      }
      if (pageHint) {
        lines.push(`- **Fundstelle im Dokument:** ${pageHint}`)
      }
      const sqIds = sourceSubQuestionIds(s)
      if (sqIds.length > 0) {
        const sqLabels = sqIds
          .map((id) => state.subQuestions.find((q) => q.id === id)?.question)
          .filter((q): q is string => Boolean(q))
        if (sqLabels.length === 1) lines.push(`- **Teilfrage:** ${sqLabels[0]}`)
        else if (sqLabels.length > 1) lines.push(`- **Teilfragen:** ${sqLabels.join(' · ')}`)
      }
      lines.push(`- **Kernaussage:** ${s.extraction}`)
      lines.push(`- **Beitrag zur Arbeit:** ${s.contribution}`)
      if (s.verbatim_quote) {
        lines.push(`- **Wörtlicher Beleg:** „${s.verbatim_quote.replace(/\s+/g, ' ').trim()}“`)
      }
      const synthesis = synthesisForSource(state, s.id)
      if (synthesis) {
        lines.push(`- **Zusammenfassung:** ${synthesis.summary.trim()}`)
        for (const quote of synthesis.quotes) {
          lines.push(`- **Zitat:** ${formatSynthesisQuoteLine(s, quote)}`)
        }
      }
      const extras: Extraction[] = state.extractions.filter((e) => e.source_id === s.id)
      for (const ex of extras) {
        const exDoc = (ex.document_id ? state.documents.find((d) => d.id === ex.document_id) : undefined) ?? docMeta
        const exCite = typstCiteFor(s, exDoc, {
          quoteLocator: ex.quote_locator,
          quoteStart: ex.quote_start ?? null,
          quoteEnd: ex.quote_end ?? null,
        })
        const exLabel = exCite.cite.includes('[')
          ? ` (\`${exCite.cite}\`)`
          : exCite.pageHint
            ? ` (${exCite.pageHint})`
            : ''
        lines.push(
          `- **Weiterer Beleg${exLabel}:** ${ex.extracted_fact} — „${ex.verbatim_quote.replace(/\s+/g, ' ').trim()}“`
        )
      }
      lines.push('')
    }
  }

  const signedIds = new Set(signedSources.map((s) => s.id))
  const supportedClaims = state.claims.filter((c) =>
    state.links.some((l) => l.claim_id === c.id && signedIds.has(l.source_id))
  )
  if (supportedClaims.length > 0) {
    lines.push('## Belegte Aussagen (Claims)', '')
    const style = locatorStyleForLang('de')
    for (const claim of supportedClaims) {
      const links = state.links.filter((l) => l.claim_id === claim.id && signedIds.has(l.source_id))
      const cites = links
        .map((l) => {
          const src = signedSources.find((s) => s.id === l.source_id)
          if (!src) return null
          const docMeta =
            (l.document_id ? state.documents.find((d) => d.id === l.document_id) : undefined) ??
            (src.document_id ? state.documents.find((d) => d.id === src.document_id) : undefined)
          const { cite } = typstCiteFor(
            src,
            docMeta,
            l.quote_start != null
              ? { quoteLocator: null, quoteStart: l.quote_start, quoteEnd: l.quote_end ?? null }
              : undefined
          )
          return `${cite} (${l.support_type})`
        })
        .filter(Boolean)
      lines.push(`- **${claim.claim_text}** — ${cites.join(', ')}`)
      void style
    }
    lines.push('')
  }

  const latestReport = state.reportVersions[state.reportVersions.length - 1]
  if (latestReport?.content_markdown?.trim()) {
    lines.push('## Letzter Synthese-Bericht aus apROPos', '', latestReport.content_markdown.trim(), '')
  }

  const lage = renderSearchDocumentation(state)
  if (lage.trim()) {
    lines.push(lage.trimEnd(), '')
  }

  lines.push(renderDoNotClaim(state, state.sources).trimEnd(), '')
  return lines.join('\n')
}

export function isValidPenwrightDir(dir: string | null | undefined): string | null {
  if (!dir?.trim()) return null
  try {
    return existsSync(dir) && statSync(dir).isDirectory() ? dir : null
  } catch {
    return null
  }
}

export function syncToPenwright(repo: Repo, rawInput: unknown, actor: string): PenwrightSyncResult {
  const input = parseOrThrow(penwrightSyncSchema, rawInput, 'penwright_invalid')
  const project = repo.getProject(input.project_id)
  if (!project) {
    throw new ServiceError(
      'project_not_found',
      `Projekt ${input.project_id} existiert nicht.`,
      'Rufe list_projects auf und verwende eine gültige project_id.'
    )
  }
  if (project.kind !== 'research') {
    throw new ServiceError(
      'penwright_not_research',
      'Nur Research-Projekte besitzen übernommene Quellen für Penwright.',
      'Verknüpfe das zugehörige Research-Projekt mit Penwright.'
    )
  }

  const targetDir = (input.out_dir ?? project.penwright_dir ?? '').trim()
  if (!targetDir) {
    throw new ServiceError(
      'penwright_dir_missing',
      'Kein Penwright-Projektordner hinterlegt.',
      'Übergib out_dir mit dem Pfad deines Penwright-Projekts oder verknüpfe den Ordner in der Oberfläche.'
    )
  }
  const absDir = resolve(targetDir)
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    throw new ServiceError(
      'penwright_dir_not_found',
      `Der Ordner "${absDir}" existiert nicht.`,
      'Lege das Projekt in Penwright an oder wähle einen bestehenden Penwright-Projektordner.'
    )
  }
  if (existsSync(join(absDir, 'project.yaml'))) {
    throw new ServiceError(
      'penwright_is_easy_writing',
      'Dieser Ordner enthält eine project.yaml (Easy-Writing-Projekt).',
      'Nutze für Easy-Writing-Ordner den Easy-Writing-Export, oder wähle ein natives Penwright-Typst-Projekt.'
    )
  }

  const state = repo.getProjectState(project.id)
  const signed = state.sources.filter((s) => s.review_status === 'human_signed' && s.is_retracted !== 1)
  const pdfBySourceId = new Map<string, string | null>()

  const rootFile = findPenwrightRoot(absDir)
  const bibPlan = resolvePenwrightBibPlan(absDir, rootFile)
  const existingBib = existsSync(bibPlan.bibAbs) ? readFileSync(bibPlan.bibAbs, 'utf-8') : ''

  const merged = mergeBibliography(existingBib, signed, {
    placePdf: (source, citekey) => {
      const copied = copySignedPdf(absDir, citekey, resolveSourcePdfPath(repo, source))
      pdfBySourceId.set(source.id, copied)
      return copied
    },
    refreshMatched: true,
  })

  const files: string[] = []
  writeAtomic(bibPlan.bibAbs, merged.bib)
  files.push(bibPlan.bibRel)

  if (rootFile) {
    const addedCall = ensureBibliographyCall(rootFile, bibPlan.callPath)
    if (addedCall) files.push(relative(absDir, rootFile).split(sep).join('/'))
  }

  const dossierRaw = renderPenwrightDossier(state, merged.sources, pdfBySourceId)
  const dossier = rewriteCitekeys(dossierRaw, merged.remapped)
  const dossierAbs = join(absDir, APROPOS_DOSSIER_FILE)
  writeAtomic(dossierAbs, dossier.endsWith('\n') ? dossier : `${dossier}\n`)
  files.push(APROPOS_DOSSIER_FILE)

  if (project.penwright_dir !== absDir) {
    repo.setPenwrightDir(project.id, absDir, actor)
  }
  repo.logEvent(project.id, actor, 'export.penwright', {
    dir: absDir,
    bib_file: bibPlan.bibRel,
    signed_count: merged.sources.length,
    with_pdf_count: [...pdfBySourceId.values()].filter(Boolean).length,
    remapped: merged.remapped,
  })

  return {
    dir: absDir,
    bib_file: bibPlan.bibRel,
    dossier_file: APROPOS_DOSSIER_FILE,
    root_file: rootFile ? relative(absDir, rootFile).split(sep).join('/') : null,
    signed_count: merged.sources.length,
    with_pdf_count: [...pdfBySourceId.values()].filter(Boolean).length,
    remapped_citekeys: merged.remapped,
    files,
  }
}

/**
 * Stiller Hintergrund-Sync, wenn am Projekt bereits ein gültiger Penwright-Ordner hängt.
 * Darf niemals den eigentlichen Sign-off oder das Speichern von Titelangaben abbrechen.
 */
export function autoSyncLinkedPenwright(repo: Repo, projectId: string, actor: string): PenwrightSyncResult | null {
  const project = repo.getProject(projectId)
  if (!project || project.kind !== 'research') return null
  const validDir = isValidPenwrightDir(project.penwright_dir)
  if (!validDir) return null
  try {
    return syncToPenwright(repo, { project_id: projectId, out_dir: validDir }, actor)
  } catch {
    return null
  }
}
