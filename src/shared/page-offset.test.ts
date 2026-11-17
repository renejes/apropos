import { describe, expect, it } from 'vitest'
import { matchSelectionToDocOffsets, pageForOffset, parseWorkPageSpan, resolveCitedPage } from './page-offset'

describe('pageForOffset & resolveCitedPage', () => {
  it('liefert 1-basierte PDF-Blattnummern aus bekannten page_starts', () => {
    expect(pageForOffset([0, 100, 250], 0)).toBe(1)
    expect(pageForOffset([0, 100, 250], 99)).toBe(1)
    expect(pageForOffset([0, 100, 250], 100)).toBe(2)
    expect(pageForOffset([0, 100, 250], 249)).toBe(2)
    expect(pageForOffset([0, 100, 250], 250)).toBe(3)
    expect(pageForOffset(null, 0)).toBeNull()
    expect(pageForOffset([], 0)).toBeNull()
  })

  it('berechnet echte Journal-Druckseiten exakt, wenn Werk-Seitenbereich und PDF-Seitenanzahl übereinstimmen', () => {
    // Artikel S. 412–414 (3 Seiten), PDF hat 3 Seiten → Blatt 2 = S. 413
    const res = resolveCitedPage({
      quoteStart: 120,
      quoteEnd: 160,
      pageStarts: [0, 100, 200],
      workPages: '412-414',
    })
    expect(res.pdfPage).toBe(2)
    expect(res.citedPage).toBe('413')
    expect(res.basis).toBe('work_pages_exact')
  })

  it('verhindert falsche Seitenzahlen bei vorgeschaltetem Deckblatt (Seitenanzahl weicht ab)', () => {
    // Artikel S. 412–414 (3 Seiten), aber PDF hat 4 Seiten (z. B. JSTOR-Deckblatt vorne)
    const res = resolveCitedPage({
      quoteStart: 120,
      quoteEnd: 145,
      pageStarts: [0, 50, 150, 250],
      workPages: '412-414',
    })
    expect(res.pdfPage).toBe(2)
    expect(res.citedPage).toBeNull()
    expect(res.basis).toBe('unverified_pdf_page')
    expect(res.hint).toMatch(/4 Seiten.*412–414/)
  })

  it('nutzt eingebettete PDF-Page-Labels (auch MIT Deckblatt), ignoriert aber triviale 1..N-Labels gegen Journal-Seiten', () => {
    // Mit echten Page-Labels trotz Deckblatt:
    const withLabels = resolveCitedPage({
      quoteStart: 160,
      quoteEnd: 190,
      pageStarts: [0, 50, 150, 250],
      pageLabels: ['Cover', '412', '413', '414'],
      workPages: '412-414',
    })
    expect(withLabels.citedPage).toBe('413')
    expect(withLabels.basis).toBe('page_labels')

    // Kaputte 1..4-Labels dürfen NICHT "2" ausgeben, wenn der Artikel auf S. 412–414 steht:
    const bogusLabels = resolveCitedPage({
      quoteStart: 60,
      quoteEnd: 90,
      pageStarts: [0, 50, 150, 250],
      pageLabels: ['1', '2', '3', '4'],
      workPages: '412-414',
    })
    expect(bogusLabels.citedPage).toBeNull()
    expect(bogusLabels.basis).toBe('unverified_pdf_page')
  })

  it('gibt ohne Werkumfang und ohne echte Labels niemals blind PDF-Blatt 1 als S. 1 aus', () => {
    const res = resolveCitedPage({
      quoteStart: 10,
      quoteEnd: 40,
      pageStarts: [0, 500],
      workPages: null,
      pageLabels: null,
    })
    expect(res.pdfPage).toBe(1)
    expect(res.citedPage).toBeNull()
    expect(res.basis).toBe('unverified_pdf_page')
  })

  it('gibt einem explizit gesetzten quote_locator immer Vorrang', () => {
    const res = resolveCitedPage({
      quoteLocator: 'S. 419',
      quoteStart: 10,
      quoteEnd: 40,
      pageStarts: [0, 500],
    })
    expect(res.citedPage).toBe('S. 419')
    expect(res.basis).toBe('explicit')
    expect(parseWorkPageSpan('181–212')).toEqual({ start: 181, end: 212 })
  })

  it('ordnet eine Textauswahl aus dem PDF-Canvas trotz Silbentrennung exakt den Dokument-Offsets zu', () => {
    const p1 = 'Einleitung auf Seite eins mit allgemeinem Hintergrund.'
    const p2 = 'Hohe akademische Selbstwirksamkeitserwartung senkt die Prüfungsangst signifikant.'
    const docText = `${p1}\n\n${p2}`
    const pageStarts = [0, p1.length + 2]

    // Im PDF-Canvas stand eine Zeilenumbruch-Silbentrennung "Selbst-\nwirksamkeitserwartung"
    const m = matchSelectionToDocOffsets(
      docText,
      pageStarts,
      2,
      'akademische Selbst-\nwirksamkeitserwartung senkt die Prüfungsangst'
    )
    expect(m).not.toBeNull()
    expect(m!.quote).toBe('akademische Selbstwirksamkeitserwartung senkt die Prüfungsangst')
    expect(docText.slice(m!.start, m!.end)).toBe(m!.quote)
  })
})
