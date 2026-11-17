import { describe, expect, it } from 'vitest'
import { resolveQuoteAnchors } from './quote-anchors'

describe('Deterministische Text-Anker für KI-Zitate (Audit 3.3)', () => {
  const doc =
    'Vorwort auf Seite 1.\n\n' +
    'Mastery experiences are the most influential source of efficacy information because they provide authentic evidence.\n\n' +
    'Späterer Abschnitt: Vicarious experiences rely on social comparison\nand observation of models.'

  it('schneidet den exakten Satz anhand von Start- und End-Anker ohne Offset-Kopfrechnen aus', () => {
    const res = resolveQuoteAnchors(doc, {
      startAnchor: 'Mastery experiences are the',
      endAnchor: 'provide authentic evidence.',
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.quote).toBe(
        'Mastery experiences are the most influential source of efficacy information because they provide authentic evidence.'
      )
      expect(doc.slice(res.start, res.end)).toBe(res.quote)
    }
  })

  it('matched Anker auch über PDF-Zeilenumbrüche hinweg und liefert echte Dokument-Offsets', () => {
    const res = resolveQuoteAnchors(doc, {
      startAnchor: 'Vicarious experiences rely',
      endAnchor: 'comparison and observation of models.',
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.quote).toBe('Vicarious experiences rely on social comparison\nand observation of models.')
    }
  })

  it('weist erfundene Anker strikt ab (Halluzinations-Schutz bleibt 100 % intakt)', () => {
    const badStart = resolveQuoteAnchors(doc, {
      startAnchor: 'Invented sentence start',
      endAnchor: 'authentic evidence.',
    })
    expect(badStart.ok).toBe(false)
    if (!badStart.ok) expect(badStart.reason).toBe('start_not_found')

    const badEnd = resolveQuoteAnchors(doc, {
      startAnchor: 'Mastery experiences are',
      endAnchor: 'fabricated ending.',
    })
    expect(badEnd.ok).toBe(false)
    if (!badEnd.ok) expect(badEnd.reason).toBe('end_not_found')
  })

  it('löst mehrdeutige Start-Anker über nearOffset auf oder meldet Mehrdeutigkeit mit Kandidaten-Offsets', () => {
    const repeated =
      'Die Ergebnisse zeigen deutlich, dass Zeitdruck die Fehlerrate verdoppelt.\n\n' +
      'Zwischentext '.repeat(30) +
      '\n\nDie Ergebnisse zeigen deutlich, dass Vorübungen die Angst halbieren.'

    const ambig = resolveQuoteAnchors(repeated, {
      startAnchor: 'Die Ergebnisse zeigen deutlich,',
      endAnchor: '.',
    })
    expect(ambig.ok).toBe(false)
    if (!ambig.ok) {
      expect(ambig.reason).toBe('ambiguous')
      expect(ambig.candidateOffsets).toHaveLength(2)
    }

    const secondStart = repeated.lastIndexOf('Die Ergebnisse zeigen')
    const disambiguated = resolveQuoteAnchors(repeated, {
      startAnchor: 'Die Ergebnisse zeigen deutlich,',
      endAnchor: 'Angst halbieren.',
    })
    expect(disambiguated.ok).toBe(true)

    const byNear = resolveQuoteAnchors(repeated, {
      startAnchor: 'Die Ergebnisse zeigen deutlich,',
      endAnchor: '.',
      nearOffset: secondStart - 10,
    })
    expect(byNear.ok).toBe(true)
    if (byNear.ok) {
      expect(byNear.quote).toContain('Vorübungen die Angst halbieren.')
    }
  })
})
