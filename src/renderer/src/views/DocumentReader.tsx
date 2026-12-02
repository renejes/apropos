import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { type DocumentOpenInfo, type FetchedDocument, type SubQuestion, isCapturePending } from '../../../shared/types'
import { matchSelectionToDocOffsets, pageForOffset } from '../../../shared/page-offset'
import { Badge, Button, fmtDate } from '../components/ui'

type DocMeta = Omit<FetchedDocument, 'text'>

export default function DocumentReader({
  meta,
  doc,
  range,
  citedBy = 0,
  projectId,
  subQuestions,
  onChanged,
}: {
  meta: DocMeta
  doc: FetchedDocument
  range: { start: number; end: number } | null
  citedBy?: number
  projectId: string
  subQuestions: SubQuestion[]
  onChanged: () => void
}) {
  const [info, setInfo] = useState<DocumentOpenInfo | null>(null)
  const [surface, setSurface] = useState<'auto' | 'text'>('auto')
  const [selection, setSelection] = useState<{ start: number; end: number; quote: string } | null>(null)
  const [excludeOpen, setExcludeOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const capturePending = isCapturePending(doc) && doc.char_len === 0

  useEffect(() => {
    let alive = true
    void window.api.inspectDocument(doc.id).then((next) => {
      if (alive) setInfo(next)
    })
    return () => {
      alive = false
    }
  }, [doc.id, doc.filename])

  useEffect(() => {
    setSelection(null)
    setExcludeOpen(false)
    setNotice(null)
    setSurface('auto')
  }, [doc.id])

  const quotePage = range ? pageForOffset(doc.page_starts, range.start) : null
  const kind = info?.kind ?? (doc.origin === 'youtube' ? 'youtube' : 'text')
  const showText = surface === 'text' || kind !== 'pdf' || capturePending

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <header className="shrink-0 border-b border-hairline bg-bg px-5 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{doc.title || meta.filename || doc.url}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
              <OriginBadge origin={doc.origin} />
              {capturePending && (
                <Badge tone="amber" icon="lock">
                  Capture
                </Badge>
              )}
              {doc.status === 'open' && !capturePending && (
                <Badge tone="amber" icon="pending">
                  Offen
                </Badge>
              )}
              <span>Abgerufen {fmtDate(doc.fetched_at)}</span>
              <span>{doc.char_len.toLocaleString('de-DE')} Zeichen</span>
              {citedBy > 0 && <span>{citedBy} Beleg(e)</span>}
              {quotePage != null && (
                <span>
                  {doc.page_labels?.[quotePage - 1] && doc.page_labels[quotePage - 1] !== String(quotePage)
                    ? `Druckseite ${doc.page_labels[quotePage - 1]} (PDF-Blatt ${quotePage})`
                    : `PDF-Blatt ${quotePage}`}
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            {kind === 'pdf' && !capturePending && (
              <Button icon={showText ? 'picture_as_pdf' : 'notes'} onClick={() => setSurface((s) => (s === 'text' ? 'auto' : 'text'))}>
                {showText ? 'PDF zeigen' : 'Textansicht'}
              </Button>
            )}
            {info?.file_exists && (
              <>
                <Button icon="folder_open" onClick={() => void window.api.showDocumentInFolder(doc.id)}>
                  Im Finder zeigen
                </Button>
                <Button icon="open_in_new" onClick={() => void window.api.openOriginalDocument(doc.id)}>
                  System-PDF
                </Button>
              </>
            )}
            {(kind === 'youtube' || kind === 'html' || kind === 'missing' || capturePending) && isHttpUrl(doc.url) && (
              <Button icon="open_in_new" onClick={() => void window.api.openExternal(doc.url)}>
                URL öffnen
              </Button>
            )}
            <Button
              variant="danger"
              icon="block"
              onClick={() => {
                setExcludeOpen((v) => !v)
                setSelection(null)
              }}
            >
              Verwerfen
            </Button>
          </div>
        </div>
        {notice && <p className="mt-2 text-xs text-muted">{notice}</p>}
      </header>
      {excludeOpen && (
        <ExcludeForm
          busy={busy}
          onCancel={() => setExcludeOpen(false)}
          onSubmit={async (reason) => {
            setBusy(true)
            setNotice(null)
            try {
              await window.api.excludeSourceFromReader({ projectId, documentId: doc.id, reason })
              setExcludeOpen(false)
              onChanged()
            } catch (err) {
              setNotice(err instanceof Error ? err.message : String(err))
            } finally {
              setBusy(false)
            }
          }}
        />
      )}
      {selection && !capturePending && (
        <CiteForm
          quote={selection.quote}
          start={selection.start}
          end={selection.end}
          subQuestions={subQuestions}
          busy={busy}
          onCancel={() => setSelection(null)}
          onSubmit={async (fields) => {
            setBusy(true)
            setNotice(null)
            try {
              await window.api.addSourceFromReader({
                projectId,
                documentId: doc.id,
                quoteStart: selection.start,
                quoteEnd: selection.end,
                reason: fields.reason,
                extraction: fields.extraction,
                contribution: fields.contribution,
                subQuestionId: fields.subQuestionId,
              })
              setSelection(null)
              onChanged()
            } catch (err) {
              setNotice(err instanceof Error ? err.message : String(err))
            } finally {
              setBusy(false)
            }
          }}
        />
      )}
      {capturePending ? (
        <CapturePanel
          reason={doc.capture_reason ?? 'Zugang gesperrt'}
          url={doc.url}
          busy={busy}
          onNotice={setNotice}
          onBind={async (paths) => {
            setBusy(true)
            setNotice(null)
            try {
              const res = await window.api.importCorpus(projectId, paths, doc.id)
              if (res.errors.length) setNotice(res.errors.map((e) => `${e.filename}: ${e.message}`.trim()).join(' · '))
              else setNotice('Volltext gebunden. Die URL bleibt — jetzt markieren und belegen.')
              onChanged()
            } finally {
              setBusy(false)
            }
          }}
        />
      ) : (
        <ReaderBody
          kind={kind}
          info={info}
          doc={doc}
          range={range}
          quotePage={quotePage}
          preferText={showText}
          onSelection={setSelection}
        />
      )}
    </div>
  )
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

function ReaderBody({
  kind,
  info,
  doc,
  range,
  quotePage,
  preferText,
  onSelection,
}: {
  kind: DocumentOpenInfo['kind'] | 'text' | 'youtube' | 'html' | 'pdf' | 'missing'
  info: DocumentOpenInfo | null
  doc: FetchedDocument
  range: { start: number; end: number } | null
  quotePage: number | null
  preferText: boolean
  onSelection: (sel: { start: number; end: number; quote: string } | null) => void
}) {
  if (kind === 'pdf' && !preferText) {
    return <PdfPages documentId={doc.id} doc={doc} initialPage={quotePage} onSelection={onSelection} />
  }
  switch (kind) {
    case 'pdf':
      return <TextBody doc={doc} range={range} onSelection={onSelection} />
    case 'youtube':
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <p className="border-b border-hairline px-5 py-2 text-xs text-muted">
            YouTube-Transkript — kein PDF. Das Video öffnest du über den Link.
          </p>
          <TextBody doc={doc} range={range} onSelection={onSelection} />
        </div>
      )
    case 'missing':
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-hairline bg-warn-bg px-5 py-2 text-sm text-warn">
            Die Datei liegt nicht mehr in der Inbox
            {info?.filename ? ` (${info.filename})` : ''}. Gespeicherter Text bleibt lesbar.
            {isHttpUrl(doc.url) ? ' Die URL kannst du im Browser öffnen.' : ''}
          </div>
          <TextBody doc={doc} range={range} onSelection={onSelection} />
        </div>
      )
    case 'html':
    case 'text':
      return <TextBody doc={doc} range={range} onSelection={onSelection} />
    default: {
      const _never: never = kind
      return _never
    }
  }
}

function TextBody({
  doc,
  range,
  onSelection,
}: {
  doc: FetchedDocument
  range: { start: number; end: number } | null
  onSelection: (sel: { start: number; end: number; quote: string } | null) => void
}) {
  const markRef = useRef<HTMLElement | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    markRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [doc.id, range?.start, range?.end])

  const jumpPage = useCallback((pageIndex: number) => {
    const el = document.getElementById(`corpus-page-${pageIndex}`)
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [])

  const quotePage = range ? pageForOffset(doc.page_starts, range.start) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {doc.page_starts && doc.page_starts.length > 1 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-hairline px-5 py-2">
          {doc.page_starts.map((_, i) => (
            <button
              key={i}
              type="button"
              onClick={() => jumpPage(i)}
              className={`cursor-pointer rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                quotePage === i + 1
                  ? 'border border-warn-border bg-warn-bg font-semibold text-warn'
                  : 'border border-hairline bg-bg text-secondary hover:border-accent-border hover:text-accent'
              }`}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
      <div className="reader-scroll px-8 py-6">
        <article
          ref={rootRef}
          className="mx-auto max-w-3xl text-[15px] leading-relaxed text-fg"
          onMouseUp={() => {
            const root = rootRef.current
            if (!root) return
            const sel = offsetsFromSelection(root)
            if (sel) onSelection(sel)
          }}
        >
          <HighlightedBody text={doc.text} pageStarts={doc.page_starts} range={range} markRef={markRef} />
        </article>
        <p className="mx-auto mt-4 max-w-3xl text-[11px] text-muted">Markieren → Beleg anlegen (mindestens 20 Zeichen).</p>
      </div>
    </div>
  )
}

function PdfPages({
  documentId,
  doc,
  initialPage,
  onSelection,
}: {
  documentId: string
  doc: FetchedDocument
  initialPage: number | null
  onSelection: (sel: { start: number; end: number; quote: string } | null) => void
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [message, setMessage] = useState<string | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [page, setPage] = useState(initialPage && initialPage > 0 ? initialPage : 1)
  const [scale, setScale] = useState(1.15)
  const [selectionHint, setSelectionHint] = useState<string | null>(null)

  useEffect(() => {
    if (initialPage && initialPage > 0) setPage(initialPage)
  }, [documentId, initialPage])

  useEffect(() => {
    let cancelled = false
    let observer: IntersectionObserver | null = null
    let loadedPdf: { numPages: number; getPage: (n: number) => Promise<any>; destroy: () => Promise<void> } | null = null
    const renderedPages = new Map<number, { cancel: () => void; cleanup: () => void }>()
    const renderingInFlight = new Set<number>()

    void (async () => {
      setStatus('loading')
      setMessage(null)
      setSelectionHint(null)
      try {
        const bytes = await window.api.readDocumentPdf(documentId)
        if (!bytes || cancelled) {
          if (!cancelled) {
            setStatus('error')
            setMessage('PDF-Datei nicht lesbar.')
          }
          return
        }
        const pdfjs = await import('pdfjs-dist')
        const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        const task = pdfjs.getDocument({ data: new Uint8Array(bytes) })
        const pdf = await task.promise
        if (cancelled) {
          await pdf.destroy()
          return
        }
        loadedPdf = pdf
        setPageCount(pdf.numPages)

        const firstPage = await pdf.getPage(1)
        const defaultViewport = firstPage.getViewport({ scale })
        const defaultW = Math.round(defaultViewport.width)
        const defaultH = Math.round(defaultViewport.height)

        const host = hostRef.current
        if (!host || cancelled) return
        host.replaceChildren()

        const slots = new Map<number, HTMLDivElement>()
        for (let n = 1; n <= pdf.numPages; n++) {
          const slot = document.createElement('div')
          slot.id = `pdf-page-${n}`
          slot.dataset.pageNumber = String(n)
          slot.style.width = `${defaultW}px`
          slot.style.minHeight = `${defaultH}px`
          slot.className = 'relative mx-auto mb-4 border border-hairline bg-bg'
          slot.setAttribute('aria-label', `Seite ${n}`)
          slots.set(n, slot)
          host.appendChild(slot)
        }

        const renderSlot = async (pageNo: number) => {
          if (cancelled || renderedPages.has(pageNo) || renderingInFlight.has(pageNo) || !loadedPdf) return
          const slot = slots.get(pageNo)
          if (!slot) return
          renderingInFlight.add(pageNo)
          let renderTask: { promise: Promise<void>; cancel: () => void } | null = null
          let textLayer: { render: () => Promise<void>; cancel: () => void } | null = null
          try {
            const pg = await loadedPdf.getPage(pageNo)
            if (cancelled) return
            const viewport = pg.getViewport({ scale })
            const w = Math.round(viewport.width)
            const h = Math.round(viewport.height)
            slot.style.width = `${w}px`
            slot.style.height = `${h}px`
            slot.style.minHeight = `${h}px`

            const dpr = Math.min(window.devicePixelRatio || 1, 2)
            const canvas = document.createElement('canvas')
            canvas.width = Math.round(viewport.width * dpr)
            canvas.height = Math.round(viewport.height * dpr)
            canvas.style.width = `${w}px`
            canvas.style.height = `${h}px`
            canvas.className = 'block select-none'

            const ctx = canvas.getContext('2d')
            if (ctx) {
              if (dpr !== 1) ctx.scale(dpr, dpr)
              const rTask = pg.render({ canvasContext: ctx, viewport })
              renderTask = rTask
              await rTask.promise
            }
            if (cancelled) return

            const layerDiv = document.createElement('div')
            layerDiv.className = 'pdf-text-layer'
            layerDiv.style.setProperty('--scale-factor', String(viewport.scale))
            pdfjs.setLayerDimensions(layerDiv, viewport)

            slot.replaceChildren(canvas, layerDiv)

            const textContent = await pg.getTextContent()
            if (cancelled) return
            const tLayer = new pdfjs.TextLayer({
              textContentSource: textContent,
              container: layerDiv,
              viewport,
            })
            textLayer = tLayer
            await tLayer.render()

            renderedPages.set(pageNo, {
              cancel: () => {
                renderTask?.cancel()
                textLayer?.cancel()
              },
              cleanup: () => {
                textLayer?.cancel()
                slot.replaceChildren()
              },
            })
          } catch {
            /* Abgebrochener Render bei schnellem Scrollen/Zoom */
          } finally {
            renderingInFlight.delete(pageNo)
          }
        }

        const evictDistantPages = (centerPage: number) => {
          for (const [num, handle] of renderedPages.entries()) {
            if (Math.abs(num - centerPage) > 6) {
              handle.cleanup()
              renderedPages.delete(num)
            }
          }
        }

        observer = new IntersectionObserver(
          (entries) => {
            let topVisible: number | null = null
            for (const entry of entries) {
              const n = Number((entry.target as HTMLElement).dataset.pageNumber)
              if (!Number.isFinite(n) || n < 1) continue
              if (entry.isIntersecting) {
                void renderSlot(n)
                if (topVisible === null || n < topVisible) topVisible = n
              }
            }
            if (topVisible !== null) {
              setPage(topVisible)
              evictDistantPages(topVisible)
            }
          },
          {
            root: scrollRef.current,
            rootMargin: '800px 0px',
            threshold: 0.01,
          }
        )

        for (const slot of slots.values()) observer.observe(slot)
        const startPage = initialPage && initialPage > 0 && initialPage <= pdf.numPages ? initialPage : 1
        await renderSlot(startPage)
        if (!cancelled) {
          setStatus('ready')
          if (startPage > 1) {
            slots.get(startPage)?.scrollIntoView({ block: 'start' })
          }
        }
      } catch (err) {
        if (!cancelled) {
          setStatus('error')
          setMessage(err instanceof Error ? err.message : String(err))
        }
      }
    })()

    return () => {
      cancelled = true
      observer?.disconnect()
      for (const handle of renderedPages.values()) {
        handle.cancel()
        handle.cleanup()
      }
      renderedPages.clear()
      hostRef.current?.replaceChildren()
      if (loadedPdf) {
        void loadedPdf.destroy().catch(() => {})
      }
    }
  }, [documentId, scale])

  const jumpToPage = (target: number) => {
    const clamped = pageCount > 0 ? Math.max(1, Math.min(pageCount, target)) : Math.max(1, target)
    setPage(clamped)
    const el = document.getElementById(`pdf-page-${clamped}`)
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const handleMouseUp = () => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return
    const host = hostRef.current
    const range = sel.getRangeAt(0)
    if (!host || !host.contains(range.commonAncestorContainer)) return
    const raw = sel.toString().trim()
    if (raw.length < 20) return

    const anchorEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement
    const slotEl = anchorEl?.closest('[data-page-number]') as HTMLElement | null
    const pageNo = slotEl ? Number(slotEl.dataset.pageNumber) : page

    const matched = matchSelectionToDocOffsets(doc.text, doc.page_starts, Number.isFinite(pageNo) ? pageNo : null, raw)
    if (matched) {
      setSelectionHint(null)
      onSelection(matched)
    } else {
      setSelectionHint('Stelle konnte im extrahierten Text nicht eindeutig zugeordnet werden — nutze oben „Textansicht“ zum Belegen.')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-5 py-2 text-sm">
        <Button
          disabled={page <= 1}
          onClick={() => jumpToPage(page - 1)}
          title="Vorherige Seite"
          icon="chevron_left"
        />
        <span className="font-mono text-xs text-muted">
          Seite {page}
          {pageCount ? ` / ${pageCount}` : ''}
          {doc.page_labels?.[page - 1] && doc.page_labels[page - 1] !== String(page) ? ` (Druck S. ${doc.page_labels[page - 1]})` : ''}
        </span>
        <Button
          disabled={pageCount > 0 && page >= pageCount}
          onClick={() => jumpToPage(page + 1)}
          title="Nächste Seite"
          icon="chevron_right"
        />
        <span className="mx-2 h-4 w-px bg-hairline" />
        <Button onClick={() => setScale((s) => Math.max(0.6, Math.round((s - 0.15) * 100) / 100))} title="Verkleinern">
          −
        </Button>
        <span className="font-mono text-xs text-muted">{Math.round(scale * 100)} %</span>
        <Button onClick={() => setScale((s) => Math.min(2.4, Math.round((s + 0.15) * 100) / 100))} title="Vergrößern">
          +
        </Button>
        <span className="ml-auto text-[11px] text-muted">Im PDF Text markieren → direkt Beleg anlegen</span>
      </div>
      {selectionHint && <p className="border-b border-hairline bg-warn-bg px-5 py-1.5 text-xs text-warn">{selectionHint}</p>}
      {status === 'error' && <p className="px-5 py-4 text-sm text-bad">{message ?? 'PDF konnte nicht geöffnet werden.'}</p>}
      {status === 'loading' && <p className="px-5 py-4 text-sm text-muted">PDF wird geladen …</p>}
      <div ref={scrollRef} onMouseUp={handleMouseUp} className="reader-scroll bg-wash px-4 py-4">
        <div ref={hostRef} />
      </div>
    </div>
  )
}

function OriginBadge({ origin }: { origin: FetchedDocument['origin'] }) {
  switch (origin) {
    case 'upload':
      return (
        <Badge tone="violet" icon="upload_file">
          Upload
        </Badge>
      )
    case 'youtube':
      return (
        <Badge tone="red" icon="smart_display">
          YouTube
        </Badge>
      )
    case 'fetched':
      return (
        <Badge tone="sky" icon="public">
          Netz
        </Badge>
      )
    default: {
      const _never: never = origin
      return _never
    }
  }
}

function HighlightedBody({
  text,
  pageStarts,
  range,
  markRef,
}: {
  text: string
  pageStarts: number[] | null
  range: { start: number; end: number } | null
  markRef: MutableRefObject<HTMLElement | null>
}) {
  const starts = pageStarts && pageStarts.length > 0 ? pageStarts : [0]
  const nodes: React.ReactNode[] = []
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i]!
    const to = i + 1 < starts.length ? starts[i + 1]! : text.length
    const chunk = text.slice(from, to)
    nodes.push(
      <div key={i} id={`corpus-page-${i}`} className={i > 0 ? 'mt-8 border-t border-hairline pt-6' : ''}>
        {starts.length > 1 && (
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Seite {i + 1}</div>
        )}
        <span className="whitespace-pre-wrap">
          <HighlightedChunk text={chunk} absStart={from} range={range} markRef={markRef} />
        </span>
      </div>
    )
  }
  return <>{nodes}</>
}

function HighlightedChunk({
  text,
  absStart,
  range,
  markRef,
}: {
  text: string
  absStart: number
  range: { start: number; end: number } | null
  markRef: MutableRefObject<HTMLElement | null>
}) {
  if (!range) return <TextPiece absStart={absStart} text={text} />
  const localStart = range.start - absStart
  const localEnd = range.end - absStart
  if (localEnd <= 0 || localStart >= text.length) return <TextPiece absStart={absStart} text={text} />
  const a = Math.max(0, localStart)
  const b = Math.min(text.length, localEnd)
  return (
    <>
      <TextPiece absStart={absStart} text={text.slice(0, a)} />
      <TextPiece
        absStart={absStart + a}
        text={text.slice(a, b)}
        mark
        markRef={localStart >= 0 && localStart < text.length ? markRef : undefined}
      />
      <TextPiece absStart={absStart + b} text={text.slice(b)} />
    </>
  )
}

function TextPiece({
  absStart,
  text,
  mark,
  markRef,
}: {
  absStart: number
  text: string
  mark?: boolean
  markRef?: MutableRefObject<HTMLElement | null>
}) {
  if (!text) return null
  if (mark) {
    return (
      <mark
        data-abs-start={absStart}
        ref={(el) => {
          if (markRef) markRef.current = el
        }}
        className="bg-warn-bg px-0.5 font-medium text-fg"
      >
        {text}
      </mark>
    )
  }
  return <span data-abs-start={absStart}>{text}</span>
}

function offsetsFromSelection(root: HTMLElement): { start: number; end: number; quote: string } | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  const start = absOffset(range.startContainer, range.startOffset)
  const end = absOffset(range.endContainer, range.endOffset)
  if (start == null || end == null) return null
  const a = Math.min(start, end)
  const b = Math.max(start, end)
  if (b - a < 20) return null
  return { start: a, end: b, quote: sel.toString() }
}

function absOffset(node: Node, offset: number): number | null {
  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element).closest('[data-abs-start]')
      : node.parentElement?.closest('[data-abs-start]')
  if (!el) return null
  const base = Number(el.getAttribute('data-abs-start'))
  if (!Number.isFinite(base)) return null
  if (node.nodeType === Node.TEXT_NODE) {
    const spanText = el.textContent ?? ''
    const nodeText = node.textContent ?? ''
    const idx = spanText.indexOf(nodeText)
    return base + (idx >= 0 ? idx : 0) + offset
  }
  return base + offset
}

function CapturePanel({
  reason,
  url,
  busy,
  onBind,
  onNotice,
}: {
  reason: string
  url: string
  busy: boolean
  onBind: (paths: string[]) => Promise<void>
  onNotice: (msg: string | null) => void
}) {
  const [over, setOver] = useState(false)
  return (
    <div
      className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-8 text-center ${over ? 'ring-2 ring-inset ring-accent bg-accent-soft/40' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setOver(false)
        const paths = [...e.dataTransfer.files]
          .map((f) => (f as File & { path?: string }).path)
          .filter((p): p is string => typeof p === 'string' && p.length > 0)
        if (paths.length === 0) {
          onNotice('Keine Datei erkannt.')
          return
        }
        void onBind(paths)
      }}
    >
      <Badge tone="amber">Capture-Auftrag</Badge>
      <p className="max-w-md text-sm text-fg">Zugang gesperrt ({reason}). URL bleibt — lege die Campus- oder Verlags-PDF hierher.</p>
      <p className="max-w-md truncate text-xs text-muted">{url}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          variant="primary"
          icon="upload_file"
          disabled={busy}
          onClick={() => {
            void (async () => {
              const paths = await window.api.pickCorpusFiles()
              if (paths.length) await onBind(paths)
            })()
          }}
        >
          PDF wählen
        </Button>
        {isHttpUrl(url) && (
          <Button icon="open_in_new" disabled={busy} onClick={() => void window.api.openExternal(url)}>
            Im Browser öffnen
          </Button>
        )}
      </div>
      <p className="max-w-sm text-[11px] text-muted">Download im Systembrowser, dann Datei hierher ziehen oder wählen. Nicht als neue Quelle hochladen.</p>
    </div>
  )
}

function CiteForm({
  quote,
  start,
  end,
  subQuestions,
  busy,
  onCancel,
  onSubmit,
}: {
  quote: string
  start: number
  end: number
  subQuestions: SubQuestion[]
  busy: boolean
  onCancel: () => void
  onSubmit: (fields: { reason: string; extraction: string; contribution: string; subQuestionId: string | null }) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  const [extraction, setExtraction] = useState('')
  const [contribution, setContribution] = useState('')
  const [subQuestionId, setSubQuestionId] = useState(subQuestions[0]?.id ?? '')
  return (
    <form
      className="shrink-0 space-y-2 border-b border-hairline bg-wash px-5 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        void onSubmit({
          reason: reason.trim(),
          extraction: extraction.trim(),
          contribution: contribution.trim(),
          subQuestionId: subQuestionId || null,
        })
      }}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
        Beleg Zeichen {start}–{end}
      </div>
      <p className="max-h-20 overflow-y-auto text-xs italic text-fg">{quote}</p>
      <textarea className="field w-full text-sm" rows={2} placeholder="Warum diese Stelle? (mind. 20 Zeichen)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <textarea className="field w-full text-sm" rows={2} placeholder="Welches Wissen steht hier? (mind. 20 Zeichen)" value={extraction} onChange={(e) => setExtraction(e.target.value)} />
      <input className="field w-full text-sm" placeholder="Beitrag zum Ergebnis (mind. 10 Zeichen)" value={contribution} onChange={(e) => setContribution(e.target.value)} />
      {subQuestions.length > 0 && (
        <select className="field w-full text-sm" value={subQuestionId} onChange={(e) => setSubQuestionId(e.target.value)}>
          <option value="">Keine Teilfrage</option>
          {subQuestions.map((q) => (
            <option key={q.id} value={q.id}>
              {q.question}
            </option>
          ))}
        </select>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          Quelle anlegen
        </Button>
        <Button type="button" onClick={onCancel} disabled={busy}>
          Abbrechen
        </Button>
      </div>
    </form>
  )
}

function ExcludeForm({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean
  onCancel: () => void
  onSubmit: (reason: string) => Promise<void>
}) {
  const [reason, setReason] = useState('')
  return (
    <form
      className="shrink-0 space-y-2 border-b border-hairline bg-wash px-5 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        void onSubmit(reason.trim())
      }}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Quelle verwerfen</div>
      <textarea className="field w-full text-sm" rows={2} placeholder="Grund (mind. 10 Zeichen)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={busy || reason.trim().length < 10}>
          Ausschließen
        </Button>
        <Button type="button" onClick={onCancel} disabled={busy}>
          Abbrechen
        </Button>
      </div>
    </form>
  )
}

export { OriginBadge }
