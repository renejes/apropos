/**
 * Deterministische Text-Anker-Auflösung für Zitate im gespeicherten Quelltext.
 *
 * Warum: Sprachmodelle machen häufig Kopfrechenfehler bei `window.offset + localIndex`,
 * treffen den Wortlaut von Satzanfang (`quote_start_anchor`) und Satzende (`quote_end_anchor`)
 * aus dem gelesenen Fenster jedoch nahezu fehlerfrei.
 *
 * Sicherheitsgarantie bleibt unverändert: Der Server schneidet AUSSCHLIESSLICH echten Text
 * aus `doc.text.slice(start, end)` aus — ein erfundenes Wort kann niemals durchrutschen.
 */

export type AnchorFailureReason =
  | 'empty_anchor'
  | 'start_not_found'
  | 'end_not_found'
  | 'too_short'
  | 'too_long'
  | 'ambiguous'

export type AnchorResolution =
  | {
      ok: true
      start: number
      end: number
      quote: string
    }
  | {
      ok: false
      reason: AnchorFailureReason
      message: string
      candidateOffsets?: number[]
    }

export interface ResolveQuoteAnchorsInput {
  startAnchor: string
  endAnchor?: string | null
  nearOffset?: number | null
  minChars?: number
  maxChars?: number
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Baut einen Regex für einen Anker, bei dem Leerzeichen beliebige Whitespace-Folgen
 * (inkl. Zeilenumbruch im PDF) und typografische Anführungszeichen/Gedankenstriche matchen,
 * während jedes Wortzeichen exakt stehen muss.
 */
function buildAnchorRegex(anchor: string): RegExp | null {
  const trimmed = anchor.trim()
  if (!trimmed) return null
  let pattern = ''
  let i = 0
  while (i < trimmed.length) {
    const ch = trimmed[i]!
    if (/\s/.test(ch)) {
      while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1
      pattern += '\\s+'
      continue
    }
    if (/['’‘‚‛]/.test(ch)) {
      pattern += "['’‘‚‛]"
    } else if (/["“”„‟«»]/.test(ch)) {
      pattern += '["“”„‟«»]'
    } else if (/[-‐‑‒–—−]/.test(ch)) {
      pattern += '[-‐‑‒–—−]'
    } else {
      pattern += escapeRegexChar(ch)
    }
    i += 1
  }
  return new RegExp(pattern, 'giu')
}

function findAnchorSpans(text: string, anchor: string, fromIndex = 0, toIndex = text.length): Array<{ start: number; end: number }> {
  const re = buildAnchorRegex(anchor)
  if (!re) return []
  const slice = text.slice(fromIndex, toIndex)
  const out: Array<{ start: number; end: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(slice)) !== null) {
    out.push({
      start: fromIndex + m.index,
      end: fromIndex + m.index + m[0].length,
    })
    if (out.length >= 40) break
    if (m[0].length === 0) re.lastIndex += 1
  }
  return out
}

export function resolveQuoteAnchors(docText: string, input: ResolveQuoteAnchorsInput): AnchorResolution {
  const minChars = input.minChars ?? 20
  const maxChars = input.maxChars ?? 2000
  const startRaw = input.startAnchor.trim()
  const endRaw = input.endAnchor?.trim() || null

  if (startRaw.length < 6) {
    return {
      ok: false,
      reason: 'empty_anchor',
      message: 'quote_start_anchor muss mindestens 6 Zeichen (ca. 2–5 Wörter vom Satzanfang) lang sein.',
    }
  }

  const startHits = findAnchorSpans(docText, startRaw)
  if (startHits.length === 0) {
    return {
      ok: false,
      reason: 'start_not_found',
      message: `quote_start_anchor „${startRaw.slice(0, 80)}“ kommt im gespeicherten Dokument nicht vor.`,
    }
  }

  const candidates: Array<{ start: number; end: number }> = []
  let sawTooShort = false
  let sawTooLong = false

  if (!endRaw || endRaw.toLowerCase() === startRaw.toLowerCase()) {
    for (const h of startHits) {
      const len = docText.slice(h.start, h.end).trim().length
      if (len < minChars) sawTooShort = true
      else if (h.end - h.start > maxChars) sawTooLong = true
      else candidates.push(h)
    }
    if (candidates.length === 0) {
      if (sawTooShort) {
        return {
          ok: false,
          reason: 'too_short',
          message: `Der Anker allein umfasst weniger als ${minChars} Zeichen — gib zusätzlich quote_end_anchor mit dem Satzende an.`,
        }
      }
      if (sawTooLong) {
        return {
          ok: false,
          reason: 'too_long',
          message: `Der Anker umfasst mehr als ${maxChars} Zeichen.`,
        }
      }
    }
  } else {
    for (const sh of startHits) {
      const windowEnd = Math.min(docText.length, sh.start + maxChars + endRaw.length + 40)
      const endHits = findAnchorSpans(docText, endRaw, sh.end, windowEnd)
      if (endHits.length === 0) {
        // Falls startAnchor und endAnchor sich leicht überlappen (kurzer Satz):
        const overlapHits = findAnchorSpans(docText, endRaw, sh.start, windowEnd).filter((eh) => eh.end >= sh.end)
        if (overlapHits.length > 0) {
          const eh = overlapHits[0]!
          const spanLen = eh.end - sh.start
          const trimmedLen = docText.slice(sh.start, eh.end).trim().length
          if (trimmedLen < minChars) sawTooShort = true
          else if (spanLen > maxChars) sawTooLong = true
          else candidates.push({ start: sh.start, end: eh.end })
        }
        continue
      }
      // Nächstgelegenes passendes Satzende wählen (nicht über drei Absätze hinweg greifen)
      const eh = endHits[0]!
      const spanLen = eh.end - sh.start
      const trimmedLen = docText.slice(sh.start, eh.end).trim().length
      if (trimmedLen < minChars) sawTooShort = true
      else if (spanLen > maxChars) sawTooLong = true
      else candidates.push({ start: sh.start, end: eh.end })
    }

    // Geschachtelte Überspannen verwerfen: Wenn [A, E] einen engeren Kandidaten [B, E] (A < B) mit demselben Ende E umschließt,
    // gehört das Satzende E eindeutig zum näheren Satzanfang B!
    if (candidates.length > 1) {
      const innerFiltered = candidates.filter(
        (outer) => !candidates.some((inner) => inner.end === outer.end && inner.start > outer.start)
      )
      candidates.splice(0, candidates.length, ...innerFiltered)
    }

    if (candidates.length === 0) {
      if (sawTooShort) {
        return {
          ok: false,
          reason: 'too_short',
          message: `Der Bereich zwischen quote_start_anchor und quote_end_anchor ist kürzer als ${minChars} Zeichen.`,
        }
      }
      if (sawTooLong) {
        return {
          ok: false,
          reason: 'too_long',
          message: `Der Bereich zwischen quote_start_anchor und quote_end_anchor überschreitet ${maxChars} Zeichen.`,
        }
      }
      return {
        ok: false,
        reason: 'end_not_found',
        message: `quote_end_anchor „${endRaw.slice(0, 80)}“ wurde innerhalb von ${maxChars} Zeichen nach quote_start_anchor nicht gefunden.`,
      }
    }
  }

  if (candidates.length === 1) {
    const c = candidates[0]!
    return { ok: true, start: c.start, end: c.end, quote: docText.slice(c.start, c.end) }
  }

  if (input.nearOffset != null && Number.isFinite(input.nearOffset)) {
    const target = input.nearOffset
    const sorted = [...candidates].sort((a, b) => Math.abs(a.start - target) - Math.abs(b.start - target))
    const best = sorted[0]!
    return { ok: true, start: best.start, end: best.end, quote: docText.slice(best.start, best.end) }
  }

  // Wenn alle Kandidaten denselben Text liefern, ist die erste Fundstelle eindeutig genug
  const firstQuote = docText.slice(candidates[0]!.start, candidates[0]!.end).replace(/\s+/g, ' ').trim()
  const allSameText = candidates.every(
    (c) => docText.slice(c.start, c.end).replace(/\s+/g, ' ').trim() === firstQuote
  )
  if (allSameText) {
    const c = candidates[0]!
    return { ok: true, start: c.start, end: c.end, quote: docText.slice(c.start, c.end) }
  }

  return {
    ok: false,
    reason: 'ambiguous',
    candidateOffsets: candidates.map((c) => c.start),
    message: `Der Anker passt auf ${candidates.length} verschiedene Stellen im Dokument (Offsets: ${candidates
      .slice(0, 5)
      .map((c) => c.start)
      .join(', ')}). Wähle einen spezifischeren quote_start_anchor (4–8 Wörter) oder übergib near_offset aus read_document.`,
  }
}
