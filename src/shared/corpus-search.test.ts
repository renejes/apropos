import { describe, expect, it } from 'vitest'
import { buildFtsMatchQuery, extractCorpusTerms, findTextMatches } from './corpus-search'

describe('Korpus-Mehrwortsuche (Audit 2.1)', () => {
  it('filtert Füllwörter und Boole-Operatoren aus natürlichsprachigen Fragen', () => {
    expect(extractCorpusTerms('Was steht in den Quellen über Prüfungsangst AND Selbstwirksamkeit?')).toEqual([
      'prüfungsangst',
      'selbstwirksamkeit',
    ])
    expect(buildFtsMatchQuery('cognitive load theory', 'AND')).toBe('"cognitive"* AND "load"* AND "theory"*')
  })

  it('rankt einen späteren Absatz mit ALLEN Suchbegriffen vor 12 Einzelvorkommen auf den ersten Seiten', () => {
    const earlyNoise = Array.from(
      { length: 12 },
      (_, i) => `Absatz ${i + 1}: Hier geht es allgemein um Prüfungsangst im Studium ohne Bezug zum Konstrukt.`
    ).join('\n\n')
    const keyPassage =
      'Schlüsselbefund auf Seite 15: Eine hohe akademische Selbstwirksamkeit puffert die akute Prüfungsangst signifikant ab (r = -.42).'
    const docText = `${earlyNoise}\n\n${keyPassage}\n\nSchlusswort.`

    const hits = findTextMatches(docText, 'Prüfungsangst Selbstwirksamkeit', 5)
    expect(hits.length).toBeGreaterThan(0)
    // Der allererste Treffer MUSS die Schlüsselstelle sein, in der BEIDE Wörter vorkommen!
    expect(hits[0]!.matched_terms).toBe(2)
    expect(hits[0]!.snippet).toContain('Selbstwirksamkeit')
    expect(hits[0]!.snippet).toContain('Prüfungsangst')
    expect(docText.slice(hits[0]!.start, hits[0]!.end)).toContain('Selbstwirksamkeit')
    expect(docText.slice(hits[0]!.start, hits[0]!.end)).toContain('Prüfungsangst')
  })

  it('erweitert Präfix-Treffer bis zum Wortende für saubere Offsets', () => {
    const text = 'Einleitung. Selbstwirksamkeitserwartungen steuern die Ausdauer bei Rückschlägen.'
    const hits = findTextMatches(text, 'Selbstwirksamkeit Ausdauer', 3)
    expect(hits).toHaveLength(1)
    expect(text.slice(hits[0]!.start, hits[0]!.end)).toBe(
      'Selbstwirksamkeitserwartungen steuern die Ausdauer'
    )
  })
})
