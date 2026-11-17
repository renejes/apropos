import { extractText, getDocumentProxy } from 'unpdf'

/** Eigenes Limit, getrennt von 4 MB HTML: Papers sind oft größer, aber 20 MB reicht. */
export const MAX_PDF_BYTES = 20_000_000

export function isPdfMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
}

/** arXiv liefert `/pdf/1706.03762` ohne `.pdf`-Endung. */
export function urlLooksLikePdf(url: string): boolean {
  try {
    const path = new URL(url).pathname.toLowerCase()
    return path.endsWith('.pdf') || path.includes('/pdf/')
  } catch {
    return /\.pdf(\?|#|$)/i.test(url) || /\/pdf\//i.test(url)
  }
}

export function contentTypeIsPdf(contentType: string): boolean {
  return /application\/pdf/i.test(contentType)
}

export interface PdfPositionedItem {
  str: string
  x: number
  y: number
  width: number
  height: number
}

export interface PdfRawPage {
  width: number
  height: number
  items: PdfPositionedItem[]
}

interface TextLine {
  x: number
  endX: number
  y: number
  height: number
  text: string
}

function normalizeHeaderSignature(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
}

function joinLineItems(items: PdfPositionedItem[]): TextLine | null {
  const sorted = [...items].sort((a, b) => a.x - b.x)
  let out = ''
  let prevEnd: number | null = null
  let minX = Infinity
  let maxEnd = -Infinity
  let maxH = 10

  for (const it of sorted) {
    const clean = it.str.replace(/\u0000/g, '')
    if (!clean) continue
    const h = it.height > 0 ? it.height : 10
    if (h > maxH) maxH = h
    if (it.x < minX) minX = it.x
    const w = it.width > 0 ? it.width : clean.length * h * 0.45

    if (prevEnd !== null && out.length > 0) {
      const gap = it.x - prevEnd
      const spaceThreshold = Math.max(1.2, h * 0.16)
      if (gap > spaceThreshold && !out.endsWith(' ') && !clean.startsWith(' ')) {
        out += ' '
      }
    }
    out += clean
    prevEnd = Math.max(prevEnd ?? 0, it.x + w)
    if (prevEnd > maxEnd) maxEnd = prevEnd
  }

  const trimmed = out.replace(/[ \t]{2,}/g, ' ').trim()
  if (!trimmed) return null
  return {
    x: Number.isFinite(minX) ? minX : 0,
    endX: Number.isFinite(maxEnd) ? maxEnd : 0,
    y: sorted[0]!.y,
    height: maxH,
    text: trimmed,
  }
}

/**
 * Zerlegt eine Rohzeile an großen horizontalen Spaltenlücken (> 18 pt nahe der Seitenmitte),
 * damit zweispaltiger Satz auf derselben Y-Höhe nicht zu einer einzigen Zeile verschmilzt.
 */
function splitRowIntoColumnSegments(row: PdfPositionedItem[], pageWidth: number): TextLine[] {
  const sorted = [...row].sort((a, b) => a.x - b.x)
  if (sorted.length <= 1) {
    const single = joinLineItems(sorted)
    return single ? [single] : []
  }

  const midMin = pageWidth * 0.32
  const midMax = pageWidth * 0.68
  const groups: PdfPositionedItem[][] = [[]]

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!
    const curGroup = groups[groups.length - 1]!
    if (curGroup.length > 0) {
      const prev = curGroup[curGroup.length - 1]!
      const prevH = prev.height > 0 ? prev.height : 10
      const prevW = prev.width > 0 ? prev.width : prev.str.length * prevH * 0.45
      const prevEnd = prev.x + prevW
      const gap = cur.x - prevEnd
      const crossesCenterGutter =
        gap >= Math.max(16, prevH * 1.6) && prevEnd <= midMax && cur.x >= midMin
      if (crossesCenterGutter) {
        groups.push([cur])
        continue
      }
    }
    curGroup.push(cur)
  }

  return groups.map(joinLineItems).filter((l): l is TextLine => l !== null)
}

function buildPageLines(page: PdfRawPage): TextLine[] {
  const valid = page.items.filter((it) => it.str && it.str.replace(/\u0000/g, '').trim().length > 0)
  if (valid.length === 0) return []

  // Von oben nach unten sortieren (in PDF-Koordinaten wächst Y nach oben)
  const byY = [...valid].sort((a, b) => b.y - a.y || a.x - b.x)
  const rows: PdfPositionedItem[][] = []

  for (const item of byY) {
    const h = item.height > 0 ? item.height : 10
    const tol = Math.max(2.5, h * 0.4)
    const last = rows[rows.length - 1]
    if (last && Math.abs(last[0]!.y - item.y) <= tol) {
      last.push(item)
    } else {
      rows.push([item])
    }
  }

  const pageWidth = page.width > 0 ? page.width : 612
  const lines: TextLine[] = []
  for (const row of rows) {
    lines.push(...splitRowIntoColumnSegments(row, pageWidth))
  }
  return lines
}

/**
 * Sortiert Zeilen lesegerecht: einspaltiger Titel-/Abstract-Kopf zuerst,
 * dann bei zweispaltigem Layout erst die linke Spalte komplett von oben nach unten,
 * danach die rechte Spalte von oben nach unten.
 */
function orderLinesReadingFlow(lines: TextLine[], pageWidth: number): TextLine[] {
  if (lines.length < 6) return [...lines].sort((a, b) => b.y - a.y || a.x - b.x)

  const mid = pageWidth * 0.5
  const isLeft = (l: TextLine) => l.endX <= mid + pageWidth * 0.04 && l.x < mid * 0.85
  const isRight = (l: TextLine) => l.x >= mid - pageWidth * 0.04
  const isFullWidth = (l: TextLine) => !isLeft(l) && !isRight(l)

  const leftCount = lines.filter(isLeft).length
  const rightCount = lines.filter(isRight).length
  if (leftCount < 3 || rightCount < 3) {
    return [...lines].sort((a, b) => b.y - a.y || a.x - b.x)
  }

  // Blöcke entlang der Y-Achse bilden: Solange Zeilen eindeutig links/rechts fallen,
  // sammeln wir sie im aktuellen Zweispalt-Abschnitt; ein vollbreiter Titel/Banner flusht den Abschnitt.
  const byY = [...lines].sort((a, b) => b.y - a.y || a.x - b.x)
  const ordered: TextLine[] = []
  let colLeft: TextLine[] = []
  let colRight: TextLine[] = []

  const flushColumns = () => {
    if (colLeft.length > 0) {
      colLeft.sort((a, b) => b.y - a.y || a.x - b.x)
      ordered.push(...colLeft)
      colLeft = []
    }
    if (colRight.length > 0) {
      colRight.sort((a, b) => b.y - a.y || a.x - b.x)
      ordered.push(...colRight)
      colRight = []
    }
  }

  for (const line of byY) {
    if (isFullWidth(line)) {
      flushColumns()
      ordered.push(line)
    } else if (isLeft(line)) {
      colLeft.push(line)
    } else {
      colRight.push(line)
    }
  }
  flushColumns()
  return ordered
}

/**
 * Fügt Zeilen zu Fließtext zusammen und heilt Silbentrennungen am Zeilenende:
 * - "Selbst-" + "wirksamkeit" -> "Selbstwirksamkeit" (Kleinbuchstabe folgt -> Worttrennung)
 * - "Open-" + "Access" -> "Open-Access" (Großbuchstabe folgt -> echtes Bindestrich-Kompositum bleibt!)
 */
export function joinLinesDehyphenated(lines: TextLine[]): string {
  if (lines.length === 0) return ''
  let out = lines[0]!.text

  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1]!
    const cur = lines[i]!
    const avgH = Math.max(8, (prev.height + cur.height) / 2)
    // Großer vertikaler Sprung nach unten oder Spaltenwechsel (cur liegt wieder weit oben)
    const dy = prev.y - cur.y
    const isColumnJump = dy < -avgH * 2
    const isParagraphGap = dy > avgH * 1.75

    if (isColumnJump || isParagraphGap) {
      out += `\n\n${cur.text}`
      continue
    }

    const softHyphenMatch = out.match(/([\p{L}]{2,})[-‐\u00ad]$/u)
    if (softHyphenMatch) {
      const firstChar = cur.text[0] ?? ''
      const startsLower = /^[\p{Ll}]/u.test(firstChar)
      if (startsLower) {
        // Echte Silbentrennung am Zeilenende -> Trennstrich entfernen, Wort zusammenziehen
        out = out.slice(0, -1) + cur.text
        continue
      }
      // Großbuchstabe nach Bindestrich ("Open-" + "Access") -> Bindestrich ohne Leerzeichen behalten
      if (/^[\p{Lu}]/u.test(firstChar)) {
        out = out.replace(/\u00ad$/, '-') + cur.text
        continue
      }
    }

    out += ` ${cur.text}`
  }

  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

/**
 * Positionsbewusste Seitenaufbereitung:
 * 1. Erkennt wiederkehrende Kolumnentitel / Fußzeilen über >= 3 Seiten hinweg und entfernt sie.
 * 2. Sortiert zweispaltige Seiten spaltenweise statt zeilenweise quer über den Bund.
 * 3. Bereinigt Silbentrennungen am Zeilenende für exakte Zitate und FTS5-Treffer.
 */
export function assembleStructuredPages(rawPages: PdfRawPage[]): string[] {
  const pageLines = rawPages.map(buildPageLines)

  if (rawPages.length >= 3) {
    const topCounts = new Map<string, number>()
    const bottomCounts = new Map<string, number>()

    rawPages.forEach((pg, idx) => {
      const lines = pageLines[idx]!
      if (lines.length < 3) return
      const pageH = pg.height > 0 ? pg.height : 792
      const byY = [...lines].sort((a, b) => b.y - a.y)
      const top = byY[0]!
      const bottom = byY[byY.length - 1]!
      if (top.y >= pageH * 0.86 && top.text.length <= 120) {
        const sig = normalizeHeaderSignature(top.text)
        if (sig) topCounts.set(sig, (topCounts.get(sig) ?? 0) + 1)
      }
      if (bottom.y <= pageH * 0.14 && bottom.text.length <= 120) {
        const sig = normalizeHeaderSignature(bottom.text)
        if (sig) bottomCounts.set(sig, (bottomCounts.get(sig) ?? 0) + 1)
      }
    })

    const minRepeat = Math.max(2, Math.ceil(rawPages.length * 0.5))
    rawPages.forEach((pg, idx) => {
      const lines = pageLines[idx]!
      if (lines.length < 3) return
      const pageH = pg.height > 0 ? pg.height : 792
      const byY = [...lines].sort((a, b) => b.y - a.y)
      const top = byY[0]!
      const bottom = byY[byY.length - 1]!
      const drop = new Set<TextLine>()
      if (top.y >= pageH * 0.86 && top.text.length <= 120) {
        const sig = normalizeHeaderSignature(top.text)
        if ((topCounts.get(sig) ?? 0) >= minRepeat) drop.add(top)
      }
      if (bottom.y <= pageH * 0.14 && bottom.text.length <= 120) {
        const sig = normalizeHeaderSignature(bottom.text)
        if ((bottomCounts.get(sig) ?? 0) >= minRepeat) drop.add(bottom)
      }
      if (drop.size > 0) {
        pageLines[idx] = lines.filter((l) => !drop.has(l))
      }
    })
  }

  return rawPages.map((pg, idx) => {
    const ordered = orderLinesReadingFlow(pageLines[idx]!, pg.width > 0 ? pg.width : 612)
    return joinLinesDehyphenated(ordered)
  })
}

/**
 * Text aus PDF-Bytes mit Spaltenerkennung, Kolumnentitel-Filter und Silbentrennungs-Heilung.
 * pageStarts: Zeichenoffset des ersten Zeichens je Seite im zusammengefügten Text.
 */
export async function extractPdfText(
  bytes: Uint8Array
): Promise<{ text: string; pages: number; pageStarts: number[]; pageLabels: string[] | null }> {
  const data = new Uint8Array(bytes.byteLength)
  data.set(bytes)
  const pdf = await getDocumentProxy(data)
  try {
    const totalPages = pdf.numPages
    let pageLabels: string[] | null = null
    try {
      const rawLabels = await (pdf as { getPageLabels?: () => Promise<string[] | null> }).getPageLabels?.()
      if (
        Array.isArray(rawLabels) &&
        rawLabels.length === totalPages &&
        rawLabels.some((l) => typeof l === 'string' && l.trim())
      ) {
        pageLabels = rawLabels.map((l, idx) => (typeof l === 'string' && l.trim() ? l.trim() : String(idx + 1)))
      }
    } catch {
      pageLabels = null
    }

    let chunks: string[] | null = null
    try {
      const rawPages: PdfRawPage[] = []
      for (let n = 1; n <= totalPages; n++) {
        const page = await pdf.getPage(n)
        const view = Array.isArray(page.view) && page.view.length >= 4 ? page.view : [0, 0, 612, 792]
        const width = Math.abs((view[2] ?? 612) - (view[0] ?? 0)) || 612
        const height = Math.abs((view[3] ?? 792) - (view[1] ?? 0)) || 792
        const content = await page.getTextContent()
        const items: PdfPositionedItem[] = []
        for (const raw of content.items as Array<Record<string, unknown>>) {
          if (typeof raw.str !== 'string') continue
          const tr = Array.isArray(raw.transform) ? (raw.transform as number[]) : [1, 0, 0, 1, 0, 0]
          const x = Number(tr[4]) || 0
          const y = Number(tr[5]) || 0
          const h = Math.abs(Number(raw.height) || Number(tr[3]) || Number(tr[0]) || 10)
          const w = Math.abs(Number(raw.width) || 0)
          items.push({ str: raw.str, x, y, width: w, height: h })
        }
        rawPages.push({ width, height, items })
      }
      chunks = assembleStructuredPages(rawPages)
    } catch {
      chunks = null
    }

    if (!chunks || chunks.every((c) => !c.trim())) {
      const fallback = await extractText(pdf, { mergePages: false })
      chunks = (Array.isArray(fallback.text) ? fallback.text : [String(fallback.text)]).map((t) =>
        String(t).replace(/\u0000/g, '')
      )
    }

    const pageStarts: number[] = []
    let acc = 0
    for (let i = 0; i < chunks.length; i++) {
      pageStarts.push(acc)
      acc += chunks[i]!.length
      if (i < chunks.length - 1) acc += 2
    }
    const text = chunks.join('\n\n')
    return {
      text: text.trim() ? text : '',
      pages: totalPages,
      pageStarts: pageStarts.length ? pageStarts : [0],
      pageLabels,
    }
  } finally {
    try {
      await pdf.destroy()
    } catch {
      /* egal */
    }
  }
}
