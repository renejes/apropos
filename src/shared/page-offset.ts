/**
 * Seitenauflösung für PDF-Dokumente:
 * Trennt strikt zwischen der 1-basierten PDF-Blattnummer (für den Viewer)
 * und der wissenschaftlich zitierfähigen gedruckten Werkseite (S. X).
 *
 * Eine PDF-Blattnummer wird NIEMALS stillschweigend als gedruckte Seite ausgegeben,
 * solange weder ein expliziter Locator, echte PDF-Page-Labels noch ein exakt zur
 * PDF-Seitenanzahl passender Werk-Seitenbereich (z. B. 412–429 bei 18 PDF-Seiten) vorliegt.
 */

export type CitedPageBasis =
  | 'explicit'
  | 'page_labels'
  | 'work_pages_exact'
  | 'unverified_pdf_page'
  | 'none'

export interface ResolvedCitedPage {
  /** 1-basierte Blattnummer in der PDF-Datei (für den Sprung im PDF-Viewer). */
  pdfPage: number | null
  pdfEndPage: number | null
  /** Gesicherte gedruckte Seite bzw. Seitenbereich (z. B. "414" oder "414–415"), sonst null. */
  citedPage: string | null
  /** Wie die Angabe ermittelt wurde. */
  basis: CitedPageBasis
  /** Erklärender Hinweis für Mensch/Dossier, wenn die Druckseite nicht sicher ableitbar ist. */
  hint: string | null
}

export interface ResolveCitedPageInput {
  quoteLocator?: string | null
  quoteStart?: number | null
  quoteEnd?: number | null
  pageStarts?: number[] | null
  pageLabels?: string[] | null
  workPages?: string | null
}

/**
 * Seite (1-basiert, PDF-Blattnummer) zu einem Zeichenoffset in einem Dokument mit page_starts.
 * page_starts[i] = Offset des ersten Zeichens von Seite i+1.
 */
export function pageForOffset(starts: number[] | null | undefined, offset: number): number | null {
  if (!starts || starts.length === 0) return null
  let page = 0
  for (let i = 0; i < starts.length; i++) {
    if (starts[i]! <= offset) page = i
    else break
  }
  return page + 1
}

/** Liest einen numerischen Seitenbereich des Gesamtwerks (z. B. "412-429" oder "181–212"). */
export function parseWorkPageSpan(pages: string | null | undefined): { start: number; end: number } | null {
  if (!pages?.trim()) return null
  const cleaned = pages
    .trim()
    .replace(/^(?:pp?\.?|ss?\.?|seiten?)\s*/i, '')
    .replace(/\s+/g, '')
  const range = cleaned.match(/^(\d+)[–-](\d+)$/)
  if (range) {
    const start = Number(range[1])
    const end = Number(range[2])
    if (Number.isInteger(start) && Number.isInteger(end) && start > 0 && end >= start) {
      return { start, end }
    }
    return null
  }
  const single = cleaned.match(/^(\d+)$/)
  if (single) {
    const n = Number(single[1])
    return Number.isInteger(n) && n > 0 ? { start: n, end: n } : null
  }
  return null
}

/** Prüft, ob PDF-Page-Labels lediglich die triviale Standardzählung 1..N sind. */
export function isTrivialOneBasedLabels(labels: string[] | null | undefined): boolean {
  if (!labels || labels.length === 0) return true
  return labels.every((l, idx) => l.trim() === String(idx + 1))
}

function isCoverLikeLabel(label: string): boolean {
  const t = label.trim().toLowerCase()
  return !t || t === 'cover' || t === 'title' || t === 'deckblatt' || t === '0'
}

function labelWithinWorkSpan(label: string, span: { start: number; end: number } | null): boolean {
  if (isCoverLikeLabel(label)) return false
  if (!span) return true
  const n = Number(label.trim())
  if (Number.isInteger(n)) {
    return n >= span.start && n <= span.end
  }
  // Nicht-numerische Labels (z. B. römisch "iv" in einem Buch) sind gültige explizite Drucklabels,
  // sofern der Werk-Seitenbereich nicht auf einen reinen Zeitschriftenaufsatz > 1 verweist.
  return /^[ivxlcdm]+$/i.test(label.trim()) && span.start === 1
}

/**
 * Bestimmt die zitierfähige Druckseite zu einem Dokument-Offset.
 */
export function resolveCitedPage(input: ResolveCitedPageInput): ResolvedCitedPage {
  const starts = input.pageStarts ?? null
  const pdfPage =
    input.quoteStart != null && starts && starts.length > 0 ? pageForOffset(starts, input.quoteStart) : null
  const pdfEndPage =
    pdfPage != null && input.quoteEnd != null && starts && starts.length > 0
      ? pageForOffset(starts, Math.max(input.quoteStart!, input.quoteEnd - 1))
      : pdfPage

  const explicit = input.quoteLocator?.trim()
  if (explicit) {
    return {
      pdfPage,
      pdfEndPage,
      citedPage: explicit,
      basis: 'explicit',
      hint: null,
    }
  }

  if (pdfPage == null || !starts || starts.length === 0) {
    return { pdfPage: null, pdfEndPage: null, citedPage: null, basis: 'none', hint: null }
  }

  const totalPdfPages = starts.length
  const span = parseWorkPageSpan(input.workPages)
  const labels = input.pageLabels && input.pageLabels.length === totalPdfPages ? input.pageLabels : null

  // 1. Eingebettete PDF-Page-Labels nutzen, wenn sie echte Druckseiten abbilden
  //    (nicht bloß 1..N, es sei denn der Werkumfang bestätigt ausdrücklich 1..N).
  const labelsAreMeaningful =
    labels !== null &&
    (!isTrivialOneBasedLabels(labels) || (span !== null && span.start === 1 && span.end === totalPdfPages))

  if (labels && labelsAreMeaningful) {
    const first = labels[pdfPage - 1]?.trim() ?? ''
    const last = labels[(pdfEndPage ?? pdfPage) - 1]?.trim() ?? first
    if (first && labelWithinWorkSpan(first, span) && labelWithinWorkSpan(last, span)) {
      const cited = last && last !== first ? `${first}–${last}` : first
      return {
        pdfPage,
        pdfEndPage,
        citedPage: cited,
        basis: 'page_labels',
        hint: null,
      }
    }
  }

  // 2. Exakter Abgleich mit dem Seitenbereich des Werks (z. B. pages = "412-429" = 18 Seiten === 18 PDF-Seiten)
  if (span) {
    const expectedPages = span.end - span.start + 1
    if (totalPdfPages === expectedPages) {
      const pStart = span.start + pdfPage - 1
      const pEnd = span.start + (pdfEndPage ?? pdfPage) - 1
      const cited = pEnd > pStart ? `${pStart}–${pEnd}` : String(pStart)
      return {
        pdfPage,
        pdfEndPage,
        citedPage: cited,
        basis: 'work_pages_exact',
        hint: null,
      }
    }
    const pdfLabel = pdfEndPage && pdfEndPage > pdfPage ? `PDF-Blatt ${pdfPage}–${pdfEndPage}` : `PDF-Blatt ${pdfPage}`
    return {
      pdfPage,
      pdfEndPage,
      citedPage: null,
      basis: 'unverified_pdf_page',
      hint: `${pdfLabel} (PDF hat ${totalPdfPages} Seiten, Werkumfang ist S. ${span.start}–${span.end} — z. B. Deckblatt; bitte gedruckte Seite prüfen)`,
    }
  }

  // 3. Nur PDF-Blatt bekannt, weder Page-Labels noch Werk-Seitenbereich vorhanden → ehrlich kennzeichnen!
  const pdfLabel = pdfEndPage && pdfEndPage > pdfPage ? `PDF-Blatt ${pdfPage}–${pdfEndPage}` : `PDF-Blatt ${pdfPage}`
  return {
    pdfPage,
    pdfEndPage,
    citedPage: null,
    basis: 'unverified_pdf_page',
    hint: `${pdfLabel} (gedruckte Seitenzahl auf dem Human Desk prüfen)`,
  }
}

function buildCompactCharIndex(slice: string, baseOffset: number): { compact: string; starts: number[]; ends: number[] } {
  let compact = ''
  const starts: number[] = []
  const ends: number[] = []
  let i = 0
  while (i < slice.length) {
    const ch = slice[i]!
    // Whitespace und weiche Trennstriche überspringen (damit Silbentrennungen im PDF-Canvas und
    // bereinigter Fließtext in doc.text aufeinander mappen)
    if (/\s/.test(ch) || ch === '-' || ch === '‐' || ch === '\u00ad') {
      i += 1
      continue
    }
    compact += ch.toLowerCase()
    starts.push(baseOffset + i)
    ends.push(baseOffset + i + 1)
    i += 1
  }
  return { compact, starts, ends }
}

/**
 * Ordnet eine vom Nutzer im PDF-TextLayer markierte Passage exakt den Zeichen-Offsets
 * im gespeicherten `doc.text` zu (tolerant gegenüber Zeilenumbrüchen und geheilter Silbentrennung).
 */
export function matchSelectionToDocOffsets(
  docText: string,
  pageStarts: number[] | null | undefined,
  pageNo: number | null | undefined,
  selectedRaw: string
): { start: number; end: number; quote: string } | null {
  const cleanedSel = selectedRaw.trim()
  if (cleanedSel.length < 15 || !docText) return null

  const windows: Array<{ from: number; to: number }> = []
  if (pageNo && pageStarts && pageStarts.length > 0 && pageNo >= 1 && pageNo <= pageStarts.length) {
    const pIdx = pageNo - 1
    const from = pageStarts[Math.max(0, pIdx - 1)] ?? 0
    const to = pIdx + 2 < pageStarts.length ? pageStarts[pIdx + 2]! : docText.length
    windows.push({ from, to })
  }
  windows.push({ from: 0, to: docText.length })

  const needle = buildCompactCharIndex(cleanedSel, 0).compact
  if (needle.length < 12) return null

  for (const win of windows) {
    const sub = docText.slice(win.from, win.to)
    const exactIdx = sub.indexOf(cleanedSel)
    if (exactIdx >= 0) {
      const start = win.from + exactIdx
      const end = start + cleanedSel.length
      if (end - start >= 20) return { start, end, quote: docText.slice(start, end) }
    }

    const hay = buildCompactCharIndex(sub, win.from)
    const at = hay.compact.indexOf(needle)
    if (at >= 0) {
      const start = hay.starts[at]!
      const end = hay.ends[at + needle.length - 1]!
      if (end - start >= 20 && end - start <= 2000) {
        return { start, end, quote: docText.slice(start, end) }
      }
    }
  }
  return null
}
