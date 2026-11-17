import { describe, expect, it } from 'vitest'
import { assembleStructuredPages, extractPdfText, type PdfRawPage } from './pdf'
import { buildMinimalPdf } from './minimal-pdf'

describe('Strukturierte PDF-Extraktion (Audit 2.2: Zweispaltigkeit, Kolumnentitel, Silbentrennung)', () => {
  it('liest zweispaltige Fachartikel spaltenweise statt linke und rechte Spalte ineinander zu mischen', () => {
    const twoColPage: PdfRawPage = {
      width: 612,
      height: 792,
      items: [
        // Vollbreiter Titel oben
        { str: 'Self-Efficacy and Academic Performance Under Pressure', x: 72, y: 720, width: 460, height: 16 },
        // Linke Spalte (x = 54..285) und rechte Spalte (x = 325..555) auf denselben Y-Höhen!
        { str: 'Left line one introduces the theoretical', x: 54, y: 650, width: 220, height: 10 },
        { str: 'Right line one reports the empirical', x: 325, y: 650, width: 220, height: 10 },
        { str: 'framework of perceived self-efficacy', x: 54, y: 636, width: 215, height: 10 },
        { str: 'results from the longitudinal sample', x: 325, y: 636, width: 215, height: 10 },
        { str: 'in higher education settings.', x: 54, y: 622, width: 190, height: 10 },
        { str: 'across three university cohorts.', x: 325, y: 622, width: 205, height: 10 },
      ],
    }

    const [text] = assembleStructuredPages([twoColPage])
    expect(text).toContain(
      'Left line one introduces the theoretical framework of perceived self-efficacy in higher education settings.'
    )
    expect(text).toContain(
      'Right line one reports the empirical results from the longitudinal sample across three university cohorts.'
    )
    // Linke Spalte kommt vollständig VOR der rechten Spalte:
    expect(text!.indexOf('higher education settings.')).toBeLessThan(text!.indexOf('Right line one'))
  })

  it('heilt Silbentrennungen am Zeilenende, behält aber echte Bindestrich-Komposita', () => {
    const page: PdfRawPage = {
      width: 612,
      height: 792,
      items: [
        { str: 'Hohe akademische Selbst-', x: 72, y: 700, width: 200, height: 11 },
        { str: 'wirksamkeitserwartung fördert Open-', x: 72, y: 685, width: 220, height: 11 },
        { str: 'Access-Publikationen und Prüfungs-', x: 72, y: 670, width: 210, height: 11 },
        { str: 'erfolg nachhaltig.', x: 72, y: 655, width: 140, height: 11 },
      ],
    }

    const [text] = assembleStructuredPages([page])
    expect(text).toBe(
      'Hohe akademische Selbstwirksamkeitserwartung fördert Open-Access-Publikationen und Prüfungserfolg nachhaltig.'
    )
  })

  it('entfernt wiederkehrende Kolumnentitel und Seitenzahlen bei mehrseitigen Artikeln', () => {
    const makePage = (pageNo: number, body: string): PdfRawPage => ({
      width: 612,
      height: 792,
      items: [
        { str: `Journal of Educational Psychology 2025 · ${410 + pageNo}`, x: 72, y: 760, width: 300, height: 9 },
        { str: `${body} line one of the paragraph`, x: 72, y: 650, width: 300, height: 11 },
        { str: `${body} line two of the paragraph.`, x: 72, y: 635, width: 300, height: 11 },
        { str: `Page ${410 + pageNo}`, x: 280, y: 40, width: 60, height: 9 },
      ],
    })

    const pages = assembleStructuredPages([makePage(1, 'First'), makePage(2, 'Second'), makePage(3, 'Third')])
    const joined = pages.join('\n\n')
    expect(joined).not.toContain('Journal of Educational Psychology')
    expect(joined).not.toContain('Page 411')
    expect(joined).toContain('First line one of the paragraph First line two of the paragraph.')
    expect(joined).toContain('Third line one of the paragraph Third line two of the paragraph.')
  })

  it('bleibt rückwärtskompatibel mit echten PDF-Binärdaten (buildMinimalPdf)', async () => {
    const bytes = new Uint8Array(buildMinimalPdf('Verifiable provenance is essential.'))
    const extracted = await extractPdfText(bytes)
    expect(extracted.pages).toBe(1)
    expect(extracted.text).toContain('Verifiable provenance is essential.')
    expect(extracted.pageStarts).toEqual([0])
  })
})
