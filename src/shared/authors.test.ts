import { describe, expect, it } from 'vitest'
import {
  creatorCitekeyToken,
  creatorToBibtex,
  creatorToRis,
  formatCreatorDisplay,
  formatStructuredCreator,
  parseCreator,
} from './authors'

describe('Autoren- und Körperschafts-Parser', () => {
  it('trennt einfache Namen sauber in Nachname, Vorname', () => {
    expect(creatorToBibtex('Ashish Vaswani')).toBe('Vaswani, Ashish')
    expect(creatorToRis('AU', 'Ashish Vaswani')).toBe('AU  - Vaswani, Ashish')
    expect(creatorCitekeyToken('Ashish Vaswani')).toBe('Vaswani')
  })

  it('behält Namenspräfixe wie van, von, de, van der beim Nachnamen', () => {
    expect(creatorToBibtex('Teun A. van Dijk')).toBe('van Dijk, Teun A.')
    expect(creatorToBibtex('Eric von Hippel')).toBe('von Hippel, Eric')
    expect(creatorToBibtex('Johannes Diderik van der Waals')).toBe('van der Waals, Johannes Diderik')
    expect(creatorCitekeyToken('Teun A. van Dijk')).toBe('van Dijk')
  })

  it('verdreht bereits kommagetrennte Namen nicht rückwärts', () => {
    expect(creatorToBibtex('Müller, Hans')).toBe('Müller, Hans')
    expect(creatorToBibtex('García Márquez, Gabriel')).toBe('García Márquez, Gabriel')
    expect(creatorToBibtex('van Dijk, Teun A.')).toBe('van Dijk, Teun A.')
    expect(formatCreatorDisplay('García Márquez, Gabriel')).toBe('Gabriel García Márquez')
  })

  it('behandelt Suffixe (Jr., III) korrekt nach BibTeX-Konvention', () => {
    expect(creatorToBibtex('John Smith Jr.')).toBe('Smith, Jr., John')
    expect(creatorToBibtex('Smith, Jr., John')).toBe('Smith, Jr., John')
    expect(creatorToBibtex('William Henry Gates III')).toBe('Gates, III, William Henry')
    expect(creatorCitekeyToken('John Smith Jr.')).toBe('Smith')
  })

  it('erkennt Europe-PMC-Initialen-Notation ohne Komma', () => {
    expect(creatorToBibtex('Vaswani A')).toBe('Vaswani, A.')
    expect(creatorToBibtex('van Dijk TA')).toBe('van Dijk, T. A.')
  })

  it('schützt Körperschaften und Institutionen in BibTeX mit Klammern statt sie zu zerlegen', () => {
    expect(creatorToBibtex('{World Health Organization}')).toBe('{World Health Organization}')
    expect(creatorToBibtex('World Health Organization')).toBe('{World Health Organization}')
    expect(creatorToBibtex('Statistisches Bundesamt')).toBe('{Statistisches Bundesamt}')
    expect(creatorToBibtex('American Psychological Association')).toBe('{American Psychological Association}')
    expect(creatorToRis('AU', 'World Health Organization')).toBe('AU  - World Health Organization')
    expect(creatorCitekeyToken('World Health Organization')).toBe('World')
  })

  it('bewahrt strukturierte Crossref/Zotero-Trennung bei Mehrwort-Nachnamen und Institutionen', () => {
    expect(formatStructuredCreator({ given: 'Ashish', family: 'Vaswani' })).toBe('Ashish Vaswani')
    expect(formatStructuredCreator({ given: 'Gabriel', family: 'García Márquez' })).toBe('García Márquez, Gabriel')
    expect(formatStructuredCreator({ name: 'World Health Organization' })).toBe('{World Health Organization}')
    expect(parseCreator(formatStructuredCreator({ given: 'Gabriel', family: 'García Márquez' })!)).toEqual({
      kind: 'person',
      family: 'García Márquez',
      given: 'Gabriel',
      suffix: null,
    })
  })
})
