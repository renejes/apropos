/**
 * Strukturierte Autoren-, Herausgeber- und Körperschafts-Verarbeitung für BibTeX, RIS und Citekeys.
 *
 * Löst vier klassische Zitierfehler:
 * 1. Namenspräfixe ("Teun A. van Dijk" → "van Dijk, Teun A.", "Eric von Hippel" → "von Hippel, Eric")
 * 2. Suffixe ("John Smith Jr." → "Smith, Jr., John", "William Gates III" → "Gates, III, William")
 * 3. Bereits kommagetrennte Namen ("García Márquez, Gabriel", "Müller, Hans") nicht rückwärts verdrehen
 * 4. Körperschaften / Institutionen ("{World Health Organization}", "Statistisches Bundesamt")
 *    nicht in "Organization, World Health" zerstückeln, sondern in BibTeX als {{...}} schützen.
 */

export type ParsedCreator =
  | {
      kind: 'person'
      family: string
      given: string
      suffix: string | null
    }
  | {
      kind: 'literal'
      name: string
    }

const PARTICLES = new Set([
  'van',
  'von',
  'de',
  'del',
  'della',
  'di',
  'da',
  'dos',
  'das',
  'du',
  'le',
  'la',
  'les',
  'ten',
  'ter',
  'te',
  'zu',
  'zum',
  'zur',
  'vom',
  'auf',
  'der',
  'den',
  'dem',
  'las',
  'los',
  'st.',
  'st',
  'saint',
  'mc',
  'mac',
  'bin',
  'ibn',
  'al',
  'el',
])

const SUFFIXES = new Set(['jr', 'jr.', 'sr', 'sr.', 'ii', 'iii', 'iv', 'v'])

const CORPORATE_PATTERNS: RegExp[] = [
  /\b(organization|organisation|association|ministry|ministerium|bundesamt|bundesministerium|landesamt|kommission|commission|committee|council|agency|authority|department|faculty|fakultät)\b/i,
  /\b(university|universität|hochschule|institute|institut|academy|akademie|society|gesellschaft|foundation|stiftung|federation|verband|verein|zentrum|center|centre)\b/i,
  /\b(gmbh|inc\.?|ltd\.?|corp\.?|llc|ag|e\.\s*v\.?|verlag|press|group|team|consortium|collaboration|task\s+force|working\s+group|panel)\b/i,
  /^(who|oecd|unesco|unicef|apa|dgps|destatis|rki|ecdc|cdc|fda|ema|ipcc|iso|din|ieee|acm)$/i,
]

const STOP_SLUG = new Set(['the', 'der', 'die', 'das', 'of', 'for', 'für', 'und', 'and'])

function cleanSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

function stripOuterBraces(s: string): { text: string; braced: boolean } {
  const t = s.trim()
  if (t.length >= 2 && t.startsWith('{') && t.endsWith('}')) {
    return { text: cleanSpaces(t.slice(1, -1).replace(/[{}]/g, '')), braced: true }
  }
  return { text: cleanSpaces(t), braced: false }
}

export function looksLikeCorporateAuthor(raw: string): boolean {
  const t = cleanSpaces(raw)
  if (!t) return false
  return CORPORATE_PATTERNS.some((re) => re.test(t))
}

function isSuffix(token: string): boolean {
  return SUFFIXES.has(token.toLowerCase())
}

function normalizeSuffix(token: string): string {
  const low = token.toLowerCase().replace(/\.$/, '')
  if (low === 'jr') return 'Jr.'
  if (low === 'sr') return 'Sr.'
  return token.toUpperCase()
}

function isParticle(token: string): boolean {
  return PARTICLES.has(token.toLowerCase())
}

/**
 * Formatiert strukturierte Creator-Felder aus Crossref, Zotero oder OpenAlex für die Speicherung in `authors_json`.
 * - Körperschaft (`name` ohne `family`) → `"{Name}"`
 * - Mehrwort-Nachname (`family: "García Márquez"`, `"van Dijk"`) → `"García Márquez, Gabriel"`
 * - Einfacher Nachname (`family: "Vaswani"`, `given: "Ashish"`) → `"Ashish Vaswani"` (lesbar & eindeutig)
 */
export function formatStructuredCreator(input: {
  given?: string | null
  family?: string | null
  name?: string | null
  suffix?: string | null
}): string | null {
  const family = cleanSpaces(input.family ?? '')
  const given = cleanSpaces(input.given ?? '')
  const suffix = cleanSpaces(input.suffix ?? '')
  if (family) {
    if (!given && !suffix) return family.includes(' ') ? `{${family}}` : family
    if (suffix) return `${family}, ${suffix}, ${given}`.replace(/,\s*$/, '')
    if (family.includes(' ') || family.includes(',')) return `${family}, ${given}`
    return `${given} ${family}`
  }
  const literal = cleanSpaces(input.name ?? '')
  if (!literal) return null
  if (literal.startsWith('{') && literal.endsWith('}')) return literal
  if (looksLikeCorporateAuthor(literal) || !literal.includes(' ')) return `{${literal}}`
  return literal
}

/** Parst einen gespeicherten oder vom Menschen eingegebenen Autoren-String. */
export function parseCreator(raw: string): ParsedCreator | null {
  const { text, braced } = stripOuterBraces(raw)
  if (!text) return null
  if (braced) return { kind: 'literal', name: text }

  // Komma-Notation: "Nachname, Vorname" oder "Nachname, Jr., Vorname"
  if (text.includes(',')) {
    const parts = text.split(',').map(cleanSpaces).filter(Boolean)
    if (parts.length === 1) {
      return looksLikeCorporateAuthor(parts[0]!)
        ? { kind: 'literal', name: parts[0]! }
        : { kind: 'person', family: parts[0]!, given: '', suffix: null }
    }
    if (parts.length >= 3 && isSuffix(parts[1]!)) {
      return {
        kind: 'person',
        family: parts[0]!,
        suffix: normalizeSuffix(parts[1]!),
        given: parts.slice(2).join(' '),
      }
    }
    // Falls doch eine Institution mit Komma ("University of California, Berkeley")
    if (looksLikeCorporateAuthor(text)) {
      return { kind: 'literal', name: text }
    }
    return {
      kind: 'person',
      family: parts[0]!,
      given: parts.slice(1).join(' '),
      suffix: null,
    }
  }

  if (looksLikeCorporateAuthor(text)) {
    return { kind: 'literal', name: text }
  }

  const tokens = text.split(/\s+/).filter(Boolean)
  if (tokens.length === 1) {
    return { kind: 'person', family: tokens[0]!, given: '', suffix: null }
  }

  // PubMed / Europe-PMC-Notation ohne Komma: "Vaswani A" oder "van Dijk TA"
  // (letztes Token = 1–3 Großbuchstaben ohne Kleinbuchstaben, kein römisches Suffix II/III/IV)
  const lastTok = tokens[tokens.length - 1]!
  if (
    /^[A-ZÄÖÜ]{1,3}$/.test(lastTok) &&
    !isSuffix(lastTok) &&
    tokens.slice(0, -1).some((t) => /[a-zäöüß]/.test(t))
  ) {
    const familyTokens = tokens.slice(0, -1)
    const initials = lastTok
      .split('')
      .map((ch) => `${ch}.`)
      .join(' ')
    return {
      kind: 'person',
      family: familyTokens.join(' '),
      given: initials,
      suffix: null,
    }
  }

  // Optionales Suffix am Ende ("John Smith Jr.", "William Gates III")
  let suffix: string | null = null
  let end = tokens.length
  if (end >= 3 && isSuffix(tokens[end - 1]!)) {
    suffix = normalizeSuffix(tokens[end - 1]!)
    end -= 1
  }

  // Nachname am Ende + optionale Namenspartikel davor ("Teun A. van Dijk", "Johannes van der Waals")
  let familyStart = end - 1
  while (familyStart > 1 && isParticle(tokens[familyStart - 1]!)) {
    familyStart -= 1
  }

  const given = tokens.slice(0, familyStart).join(' ')
  const family = tokens.slice(familyStart, end).join(' ')
  return {
    kind: 'person',
    family,
    given,
    suffix,
  }
}

function escapeBibChars(value: string): string {
  return value.replace(/[{}]/g, '')
}

/** Formatiert einen einzelnen Creator für ein BibTeX-`author`/`editor`-Feld. */
export function creatorToBibtex(raw: string): string | null {
  const parsed = parseCreator(raw)
  if (!parsed) return null
  switch (parsed.kind) {
    case 'literal':
      return `{${escapeBibChars(parsed.name)}}`
    case 'person': {
      const fam = escapeBibChars(parsed.family)
      const giv = escapeBibChars(parsed.given)
      if (!giv && !parsed.suffix) return fam
      if (parsed.suffix && giv) return `${fam}, ${escapeBibChars(parsed.suffix)}, ${giv}`
      if (parsed.suffix) return `${fam}, ${escapeBibChars(parsed.suffix)}`
      return `${fam}, ${giv}`
    }
    default: {
      const _never: never = parsed
      return _never
    }
  }
}

/** Formatiert einen einzelnen Creator für RIS (`AU  - ...` / `ED  - ...`). */
export function creatorToRis(tag: string, raw: string): string | null {
  const parsed = parseCreator(raw)
  if (!parsed) return null
  switch (parsed.kind) {
    case 'literal':
      return `${tag}  - ${parsed.name}`
    case 'person': {
      if (!parsed.given && !parsed.suffix) return `${tag}  - ${parsed.family}`
      if (parsed.suffix && parsed.given) return `${tag}  - ${parsed.family}, ${parsed.given}, ${parsed.suffix}`
      if (parsed.suffix) return `${tag}  - ${parsed.family}, ${parsed.suffix}`
      return `${tag}  - ${parsed.family}, ${parsed.given}`
    }
    default: {
      const _never: never = parsed
      return _never
    }
  }
}

/** Extrahiert den Nachnamen bzw. das Körperschafts-Stichwort für die Citekey-Bildung. */
export function creatorCitekeyToken(raw: string | undefined): string {
  if (!raw?.trim()) return 'anon'
  const parsed = parseCreator(raw)
  if (!parsed) return 'anon'
  switch (parsed.kind) {
    case 'person':
      return parsed.family || 'anon'
    case 'literal': {
      const words = parsed.name
        .split(/[\s,;:()/-]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !STOP_SLUG.has(w.toLowerCase()))
      return words[0] || parsed.name || 'anon'
    }
    default: {
      const _never: never = parsed
      return _never
    }
  }
}

/** Lesbare Darstellung eines Creators für UI und Dossier (ohne geschweifte Schutzklammern). */
export function formatCreatorDisplay(raw: string): string {
  const parsed = parseCreator(raw)
  if (!parsed) return raw.trim()
  switch (parsed.kind) {
    case 'literal':
      return parsed.name
    case 'person':
      if (!parsed.given) return parsed.family
      if (parsed.suffix) return `${parsed.given} ${parsed.family} ${parsed.suffix}`
      return `${parsed.given} ${parsed.family}`
    default: {
      const _never: never = parsed
      return _never
    }
  }
}
