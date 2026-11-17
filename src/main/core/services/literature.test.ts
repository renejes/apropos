import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type DB } from '../db'
import { Repo } from '../repo'
import { formatQueryForBackend, searchLiterature, snowballLiterature } from './literature'
import { requireSearchReflection, ServiceError } from './research'
import { adoptMinimalBrief, adoptResearchBrief, MINIMAL_BRIEF_INPUT } from './brief'

/**
 * Tests der Literatursuche mit gestubbtem fetch — die Zusammenführung über Register
 * hinweg lässt sich an echten APIs nicht zuverlässig provozieren (ob zwei Register
 * dieselbe Arbeit liefern, ist Zufall). Hier wird sie kontrolliert geprüft.
 */
describe('Literatursuche über offene Register', () => {
  let db: DB
  let repo: Repo
  let projectId: string
  const ACTOR = 'test:lit'

  beforeEach(() => {
    db = openDb(':memory:')
    repo = new Repo(db)
    projectId = repo.createProject({ title: 'T', research_question: 'x', mode: 'academic', policy_preset: null, actor: ACTOR }).id
    adoptMinimalBrief(repo, projectId, ACTOR)
  })
  afterEach(() => vi.unstubAllGlobals())

  const openAlexWork = (over: Record<string, unknown> = {}) => ({
    display_name: 'Attention Is All You Need',
    doi: 'https://doi.org/10.5555/3295222.3295349',
    publication_year: 2017,
    authorships: [{ author: { display_name: 'Ashish Vaswani' } }],
    primary_location: { source: { display_name: 'NeurIPS' }, landing_page_url: 'https://papers.nips.cc/paper/7181' },
    open_access: { is_oa: true, oa_url: 'https://arxiv.org/pdf/1706.03762' },
    cited_by_count: 100_000,
    abstract_inverted_index: { The: [0], dominant: [1], sequence: [2] },
    ...over,
  })

  const crossrefItem = (over: Record<string, unknown> = {}) => ({
    DOI: '10.5555/3295222.3295349',
    title: ['Attention Is All You Need'],
    author: [{ given: 'Ashish', family: 'Vaswani' }],
    issued: { 'date-parts': [[2017]] },
    'container-title': ['Advances in NeurIPS'],
    abstract: '<jats:p>The dominant sequence transduction models…</jats:p>',
    'is-referenced-by-count': 95_000,
    ...over,
  })

  /** fetch nach Ziel-Host beantworten. */
  const stubFetch = (h: {
    openalex?: unknown
    crossref?: unknown
    europepmc?: unknown
    semanticscholar?: unknown
    openaire?: unknown
    arxivXml?: string
    fail?: string[]
    seen?: string[]
  }) => {
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url)
      h.seen?.push(u)
      if (h.fail?.some((f) => u.includes(f))) throw new Error('Netzwerkfehler (simuliert)')
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) })
      if (u.includes('api.openalex.org')) return json(h.openalex ?? { results: [] })
      if (u.includes('api.crossref.org')) return json(h.crossref ?? { message: { items: [] } })
      if (u.includes('ebi.ac.uk')) return json(h.europepmc ?? { resultList: { result: [] } })
      if (u.includes('api.semanticscholar.org')) return json(h.semanticscholar ?? { data: [] })
      if (u.includes('api.openaire.eu')) return json(h.openaire ?? { results: [] })
      if (u.includes('arxiv.org')) return { ok: true, status: 200, text: async () => h.arxivXml ?? '<feed></feed>', json: async () => ({}) }
      throw new Error('unerwartete URL: ' + u)
    })
  }

  const search = (over: Record<string, unknown> = {}) =>
    searchLiterature(repo, { project_id: projectId, query: 'transformer attention', limit: 5, ...over }, ACTOR)

  it('führt dieselbe Arbeit aus zwei Registern über den DOI zusammen', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] }, crossref: { message: { items: [crossrefItem()] } } })
    const res = await search({ backends: ['openalex', 'crossref'] })

    expect(res.total).toBe(1) // nicht zwei Einträge
    expect(res.hits[0].found_via.sort()).toEqual(['crossref', 'openalex'])
    // Felder werden ergänzt, nicht überschrieben: OA-Link kommt nur von OpenAlex
    expect(res.hits[0].oa_url).toBe('https://arxiv.org/pdf/1706.03762')
    expect(res.hits[0].url).toBe('https://papers.nips.cc/paper/7181')
    expect(res.hits[0].venue).toBe('NeurIPS')
    const desk = repo.listScreeningCandidates(projectId)
    expect(desk).toHaveLength(1)
    expect(desk[0].doi).toBe('10.5555/3295222.3295349')
    expect(desk[0].status).toBe('undecided')
    expect(desk[0].found_via.sort()).toEqual(['crossref', 'openalex'])
    expect(res.hint).toMatch(/Arbeitstisch|Teilfrage|Arbeitsbuffer/)
  })

  it('führt auch ohne DOI über den normalisierten Titel zusammen', async () => {
    stubFetch({
      openalex: { results: [openAlexWork({ doi: null })] },
      crossref: { message: { items: [crossrefItem({ DOI: null, title: ['Attention is all you need!'] })] } },
    })
    const res = await search({ backends: ['openalex', 'crossref'] })
    expect(res.total).toBe(1)
    expect(res.hits[0].found_via).toHaveLength(2)
  })

  it('trennt unterschiedliche Arbeiten mit ähnlichem Titel', async () => {
    stubFetch({
      openalex: { results: [openAlexWork()] },
      crossref: { message: { items: [crossrefItem({ DOI: '10.1007/978-3-031-84300-6_13', title: ['Is Attention All You Need?'] })] } },
    })
    const res = await search({ backends: ['openalex', 'crossref'] })
    expect(res.total).toBe(2)
  })

  it('stellt Mehrfachfunde nach oben', async () => {
    stubFetch({
      openalex: {
        results: [
          openAlexWork({ display_name: 'Nur OpenAlex', doi: '10.1/only', cited_by_count: 999_999 }),
          openAlexWork(), // auch bei Crossref
        ],
      },
      crossref: { message: { items: [crossrefItem()] } },
    })
    const res = await search({ backends: ['openalex', 'crossref'] })
    expect(res.hits[0].found_via).toHaveLength(2) // trotz niedrigerer Zitationszahl vorn
  })

  it('verdrängt arXiv nicht, obwohl es keine Zitationszahlen liefert', async () => {
    const arxivXml = `<feed><entry>
      <id>http://arxiv.org/abs/2401.00001v1</id><published>2024-01-01T00:00:00Z</published>
      <title>Ein Preprint ohne Zitationszahl</title><summary>Zusammenfassung.</summary>
      <author><name>A. Autor</name></author>
      <link title="pdf" href="http://arxiv.org/pdf/2401.00001v1"/>
    </entry></feed>`
    stubFetch({
      openalex: { results: Array.from({ length: 5 }, (_, i) => openAlexWork({ display_name: `OA ${i}`, doi: `10.1/oa${i}`, cited_by_count: 5000 })) },
      arxivXml,
    })
    const res = await search({ backends: ['openalex', 'arxiv'], limit: 5 })
    // Round-Robin: arXiv ist vertreten, obwohl cited_by_count null ist
    expect(res.hits.some((h) => h.found_via.includes('arxiv'))).toBe(true)
    expect(res.hits.find((h) => h.found_via.includes('arxiv'))?.oa_url).toBe('http://arxiv.org/pdf/2401.00001v1')
    expect(res.hits.find((h) => h.found_via.includes('arxiv'))?.url).toBe('http://arxiv.org/abs/2401.00001v1')
  })

  it('überlebt den Ausfall eines Registers und protokolliert ihn', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] }, fail: ['api.crossref.org'] })
    const res = await search({ backends: ['openalex', 'crossref'] })

    expect(res.backends_used).toEqual(['openalex'])
    expect(res.backends_failed[0].backend).toBe('crossref')
    expect(res.total).toBe(1)
    const log = repo.listSearchLog(projectId)
    expect(log).toHaveLength(2) // auch der Fehlversuch steht im Protokoll
    expect(log.find((l) => l.engine === 'Crossref')?.note).toMatch(/FEHLGESCHLAGEN/)
  })

  it('wirft, wenn ALLE Register ausfallen', async () => {
    stubFetch({ fail: ['api.openalex.org', 'api.crossref.org'] })
    await expect(search({ backends: ['openalex', 'crossref'] })).rejects.toBeInstanceOf(ServiceError)
    expect(repo.listSearchLog(projectId)).toHaveLength(2) // Fehlversuche bleiben dokumentiert
  })

  it('protokolliert jede Teilsuche einzeln (PRISMA-S)', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] } })
    const res = await search({ backends: ['openalex', 'crossref', 'europepmc'], note: 'Warum diese Suche' })
    expect(res.search_log_ids).toHaveLength(3)
    const log = repo.listSearchLog(projectId)
    expect(log.map((l) => l.engine).sort()).toEqual(['Crossref', 'Europe PMC', 'OpenAlex'])
    expect(log.find((l) => l.engine === 'OpenAlex')?.note).toBe('Warum diese Suche')
    expect(log.find((l) => l.engine === 'Crossref')?.results_found).toBe(0)
  })

  it('dreht den invertierten OpenAlex-Abstract zurück', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] } })
    const res = await search({ backends: ['openalex'] })
    expect(res.hits[0].abstract).toBe('The dominant sequence')
  })

  it('entfernt JATS-Markup aus Crossref-Abstracts', async () => {
    stubFetch({ crossref: { message: { items: [crossrefItem()] } } })
    const res = await search({ backends: ['crossref'] })
    expect(res.hits[0].abstract).toBe('The dominant sequence transduction models…')
  })

  it('normalisiert DOIs aus unterschiedlichen Schreibweisen', async () => {
    stubFetch({ openalex: { results: [openAlexWork({ doi: 'HTTPS://DOI.ORG/10.5555/ABC.' })] } })
    const res = await search({ backends: ['openalex'] })
    expect(res.hits[0].doi).toBe('10.5555/abc')
  })

  it('bevorzugt die Landing-Page als url und lässt oa_url die PDF', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] } })
    const res = await search({ backends: ['openalex'] })
    expect(res.hits[0].url).toBe('https://papers.nips.cc/paper/7181')
    expect(res.hits[0].oa_url).toBe('https://arxiv.org/pdf/1706.03762')
    expect(res.hits[0].url).not.toMatch(/\.pdf/i)
  })

  it('lehnt einen widersprüchlichen Jahresbereich ab', async () => {
    stubFetch({})
    await expect(search({ year_from: 2020, year_to: 2010 })).rejects.toThrow(/year_from/)
  })

  it('lehnt unbekannte Projekte ab', async () => {
    stubFetch({})
    await expect(searchLiterature(repo, { project_id: 'gibtsnicht', query: 'test' }, ACTOR)).rejects.toThrow(/existiert nicht/)
  })

  it('lehnt die Suche ohne adoptierten Brief ab', async () => {
    stubFetch({})
    const bare = repo.createProject({ title: 'Nackt', research_question: 'x', mode: 'academic', policy_preset: null, actor: ACTOR }).id
    await expect(searchLiterature(repo, { project_id: bare, query: 'transformer attention' }, ACTOR)).rejects.toMatchObject({
      code: 'brief_required',
    })
  })

  it('übernimmt den Zeitraum aus dem Brief und nennt die PSYNDEX-Lücke bei Psychologie', async () => {
    const seen: string[] = []
    stubFetch({ seen })
    const psych = repo.createProject({ title: 'Psych', research_question: 'x', mode: 'academic', policy_preset: null, actor: ACTOR }).id
    adoptResearchBrief(
      repo,
      {
        project_id: psych,
        ...MINIMAL_BRIEF_INPUT,
        discipline: 'psychology',
        year_from: 2016,
        year_to: 2020,
      },
      ACTOR
    )
    const res = await searchLiterature(repo, { project_id: psych, query: 'bindungsstil', limit: 3 }, ACTOR)
    expect(seen.some((u) => u.includes('2016'))).toBe(true)
    expect(res.hint).toMatch(/PSYNDEX/)
    expect(res.hint).toMatch(/pubpsych\.eu/)
    expect(res.hint).toMatch(/nicht scrapen/)
    expect(res.backends_used.sort()).toEqual(['crossref', 'europepmc', 'openaire', 'openalex', 'semanticscholar'])
    expect(res.backends_used).not.toContain('arxiv')
  })

  it('blockiert die zweite Suche bis reflect_search, erlaubt sie danach', async () => {
    stubFetch({ openalex: { results: [openAlexWork()] } })
    await search({ backends: ['openalex'] })
    await expect(search({ backends: ['openalex'], query: 'zweite suche bitte' })).rejects.toMatchObject({
      code: 'search_reflection_required',
    })
    const { reflectSearch } = await import('./research')
    reflectSearch(
      repo,
      {
        project_id: projectId,
        covered: 'Die Treffer treffen die Transformer-Architektur als Kernmechanismus.',
        underrepresented: 'Gegenüber dem Ziel fehlen empirische Replikationen außerhalb von Englisch.',
        next_action: 'search',
        next_query: 'transformer attention replication studies',
        reason: 'Die erste Welle zeigt den Mechanismus; die nächste Query geht auf Replikationen.',
      },
      ACTOR
    )
    const second = await search({ backends: ['openalex'], query: 'transformer attention replication studies' })
    expect(second.query).toBe('transformer attention replication studies')
    expect(second.hint).toMatch(/reflect_search/)
  })

  it('erlaubt den sofortigen Retry, wenn alle Register ausgefallen sind', async () => {
    stubFetch({ fail: ['api.openalex.org'] })
    await expect(search({ backends: ['openalex'] })).rejects.toBeInstanceOf(ServiceError)
    stubFetch({ openalex: { results: [openAlexWork()] } })
    await expect(search({ backends: ['openalex'] })).resolves.toMatchObject({ total: 1 })
  })

  it('mappt Semantic-Scholar-Treffer auf DOI, OA-PDF und Landing-Page', async () => {
    stubFetch({
      semanticscholar: {
        data: [
          {
            title: 'Attention Is All You Need',
            authors: [{ name: 'Ashish Vaswani' }],
            year: 2017,
            abstract: 'The dominant sequence transduction models.',
            venue: 'NeurIPS',
            citationCount: 100_000,
            externalIds: { DOI: '10.5555/3295222.3295349' },
            url: 'https://www.semanticscholar.org/paper/abc',
            isOpenAccess: true,
            openAccessPdf: { url: 'https://arxiv.org/pdf/1706.03762' },
          },
        ],
      },
    })
    const res = await search({ backends: ['semanticscholar'] })
    expect(res.total).toBe(1)
    expect(res.hits[0]).toMatchObject({
      doi: '10.5555/3295222.3295349',
      oa_url: 'https://arxiv.org/pdf/1706.03762',
      url: 'https://www.semanticscholar.org/paper/abc',
      found_via: ['semanticscholar'],
    })
  })

  it('setzt bei Semantic Scholar Jahr und Open-Access-Filter in die URL', async () => {
    const seen: string[] = []
    stubFetch({ seen })
    await search({ backends: ['semanticscholar'], year_from: 2016, year_to: 2020, open_access_only: true })
    const url = seen.find((u) => u.includes('api.semanticscholar.org')) ?? ''
    expect(url).toMatch(/year=2016-2020/)
    expect(url).toMatch(/openAccessPdf/)
  })

  it('sucht in OpenAIRE nach Publikationen und hängt Förderprojekte als graph_edges an', async () => {
    stubFetch({
      openaire: {
        results: [
          {
            id: 'doi_dedup___::abc',
            mainTitle: 'Array programming with NumPy',
            publicationDate: '2020-09-17',
            bestAccessRight: { label: 'OPEN' },
            authors: [{ fullName: 'Charles R. Harris' }],
            pids: [{ scheme: 'doi', value: '10.1038/s41586-020-2649-2' }],
            container: { name: 'Nature' },
            descriptions: ['NumPy is the fundamental package.'],
            indicators: { citationImpact: { citationCount: 12000 } },
            instances: [{ accessRight: { label: 'OPEN' }, urls: ['https://www.nature.com/articles/s41586-020-2649-2'] }],
            projects: [
              {
                id: 'corda__h2020::9c0d547173f9900452154406385e9ec6',
                code: '665919',
                acronym: 'P-SPHERE',
                title: 'Opening Sphere UAB-CEI to PostDoctoral Fellows',
                funder: 'European Commission',
              },
            ],
            organizations: [{ id: 'openorgs____::1', legalName: 'University of Pennsylvania', pids: [{ scheme: 'ROR', value: 'https://ror.org/00b30xv10' }] }],
            links: [],
          },
        ],
      },
    })
    const res = await search({ backends: ['openaire'] })
    expect(res.hits[0].doi).toBe('10.1038/s41586-020-2649-2')
    expect(res.hits[0].is_open_access).toBe(true)
    expect(res.hits[0].oa_url).toBe('https://www.nature.com/articles/s41586-020-2649-2')
    expect(res.hits[0].graph_edges?.map((e) => e.kind).sort()).toEqual(['organization', 'project'])
    expect(res.hits[0].graph_edges?.find((e) => e.kind === 'project')?.label).toMatch(/P-SPHERE/)
    expect(res.hits[0].graph_edges?.find((e) => e.kind === 'organization')?.url).toBe('https://ror.org/00b30xv10')
    expect(res.hint).toMatch(/graph_edges/)
  })

  it('führt OpenAIRE-Kanten beim DOI-Merge mit OpenAlex zusammen', async () => {
    stubFetch({
      openalex: { results: [openAlexWork({ doi: 'https://doi.org/10.1038/s41586-020-2649-2' })] },
      openaire: {
        results: [
          {
            id: 'doi_dedup___::abc',
            mainTitle: 'Array programming with NumPy',
            pids: [{ scheme: 'doi', value: '10.1038/s41586-020-2649-2' }],
            bestAccessRight: { label: 'OPEN' },
            authors: [],
            instances: [],
            projects: [{ id: 'corda__h2020::x', acronym: 'MaX', title: 'Materials', funder: 'EC' }],
            organizations: [],
            links: [],
          },
        ],
      },
    })
    const res = await search({ backends: ['openalex', 'openaire'] })
    expect(res.total).toBe(1)
    expect(res.hits[0].found_via.sort()).toEqual(['openaire', 'openalex'])
    expect(res.hits[0].graph_edges?.some((e) => e.kind === 'project')).toBe(true)
    expect(res.hits[0].oa_url).toBe('https://arxiv.org/pdf/1706.03762')
  })

  it('hängt den Schneeball an eine übernommene DOI und macht daraus keine Quellen', async () => {
    const src = repo.addSource({
      project_id: projectId,
      url: 'https://doi.org/10.5555/seed',
      title: 'Seed Paper For The Snowball',
      retrieval_method: 'test',
      accessed_at: '2026-08-20T12:00:00.000Z',
      reason: 'Zentrale Quelle, von der aus weitergesucht wird.',
      extraction: 'Der Artikel belegt den Ausgangsbefund der Teilfrage.',
      contribution: 'Startpunkt für vorwärts und rückwärts.',
      verbatim_quote: 'A sentence long enough to count as the stored quotation.',
      doi: '10.5555/seed',
      actor: ACTOR,
    })
    await expect(snowballLiterature(repo, { project_id: projectId, source_id: src.id }, ACTOR)).rejects.toThrow(/übernommen/)
    repo.signSourceHuman(src.id, 'human_signed', 'übernommen', ACTOR)
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url)
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' })
      if (u.includes('/works/doi:')) {
        return json({
          id: 'https://openalex.org/W1',
          doi: 'https://doi.org/10.5555/seed',
          referenced_works: ['https://openalex.org/W2'],
          cited_by_api_url: 'https://api.openalex.org/works?filter=cites:W1',
        })
      }
      if (u.includes('openalex_id')) {
        return json({
          results: [
            openAlexWork({
              doi: 'https://doi.org/10.5555/ref',
              display_name: 'Referenced Paper',
              cited_by_count: 4,
              primary_location: { source: { display_name: 'Journal A' }, landing_page_url: 'https://example.org/ref' },
            }),
          ],
        })
      }
      if (u.includes('cites%3AW1') || u.includes('cites:W1')) {
        return json({
          results: [
            openAlexWork({
              doi: 'https://doi.org/10.5555/cite',
              display_name: 'Citing Paper',
              cited_by_count: 2,
              primary_location: { source: { display_name: 'Journal B' }, landing_page_url: 'https://example.org/cite' },
            }),
          ],
        })
      }
      throw new Error('unerwartete URL: ' + u)
    })
    const res = await snowballLiterature(repo, { project_id: projectId, source_id: src.id }, ACTOR)
    expect(res.references.map((h) => h.doi)).toEqual(['10.5555/ref'])
    expect(res.citing.map((h) => h.doi)).toEqual(['10.5555/cite'])
    expect(repo.listSources(projectId)).toHaveLength(1)
    expect(repo.listScreeningCandidates(projectId)).toHaveLength(2)
    expect(() => requireSearchReflection(repo, projectId)).toThrow(/Lage/)
  })

  it('bereitet Suchanfragen API-gerecht je Register auf (Audit 2.4)', () => {
    const raw = '("self-efficacy" OR confidence) AND exam-anxiety'
    expect(formatQueryForBackend(raw, 'crossref')).toBe('"self-efficacy" confidence exam-anxiety')
    expect(formatQueryForBackend(raw, 'semanticscholar')).toBe('"self efficacy" confidence exam anxiety')
    expect(formatQueryForBackend('"test anxiety" coping', 'arxiv')).toBe('all:"test anxiety" AND all:coping')
    expect(formatQueryForBackend(raw, 'pubmed')).toBe(raw)
    expect(formatQueryForBackend(raw, 'openalex')).toBe(raw)
  })

  it('fragt PubMed über NCBI E-Utilities ab und löst PMC-Open-Access-PDFs auf (Audit 2.4)', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url)
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) })
      if (u.includes('esearch.fcgi')) {
        expect(u).toContain('2018%3A2024%5Bdp%5D')
        return json({ esearchresult: { idlist: ['33445566'] } })
      }
      if (u.includes('esummary.fcgi')) {
        return json({
          result: {
            uids: ['33445566'],
            '33445566': {
              title: 'Academic self-efficacy buffers exam anxiety in medical students.',
              authors: [{ name: 'Mueller H' }, { name: 'van Dijk TA' }],
              pubdate: '2022 Oct',
              fulljournalname: 'Medical Education',
              articleids: [
                { idtype: 'doi', value: '10.1111/medu.14999' },
                { idtype: 'pmc', value: 'PMC9876543' },
              ],
            },
          },
        })
      }
      throw new Error('unerwartete URL: ' + u)
    })

    const res = await search({ backends: ['pubmed'], year_from: 2018, year_to: 2024 })
    expect(res.total).toBe(1)
    expect(res.hits[0]).toMatchObject({
      title: 'Academic self-efficacy buffers exam anxiety in medical students',
      year: 2022,
      doi: '10.1111/medu.14999',
      venue: 'Medical Education',
      is_open_access: true,
      oa_url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC9876543/pdf/',
      found_via: ['pubmed'],
    })
  })

  it('bündelt deutsche query und englische query_en in einer gemeinsamen Suchwelle (Audit 2.4)', async () => {
    const seenQueries: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url)
      const q = new URL(u).searchParams.get('search') ?? ''
      seenQueries.push(q)
      const body = q.includes('Prüfungsangst')
        ? { results: [openAlexWork({ display_name: 'Prüfungsangst im Studium', doi: '10.1000/de-studie' })] }
        : { results: [openAlexWork({ display_name: 'Test Anxiety in Higher Education', doi: '10.1000/en-study' })] }
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
    })

    const res = await search({
      backends: ['openalex'],
      query: 'Prüfungsangst Selbstwirksamkeit',
      query_en: 'test anxiety academic self-efficacy',
    })
    expect(seenQueries).toEqual(['Prüfungsangst Selbstwirksamkeit', 'test anxiety academic self-efficacy'])
    expect(res.total).toBe(2)
    expect(res.search_log_ids).toHaveLength(2)
    expect(res.hint).toContain('zweisprachig')
  })
})
