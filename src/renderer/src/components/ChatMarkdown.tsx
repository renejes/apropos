import type { ReactNode } from 'react'

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const re = /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g
  let last = 0
  let key = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const token = m[0]
    if (token.startsWith('[') && m[2] && m[3] && isSafeHttpUrl(m[3])) {
      const href = m[3]
      parts.push(
        <button
          key={key}
          type="button"
          onClick={() => void window.api.openExternal(href)}
          className="cursor-pointer font-medium text-accent underline decoration-accent/50 underline-offset-2 hover:text-accent-hover"
          title={href}
        >
          {m[2]}
        </button>
      )
    } else if (token.startsWith('**')) {
      parts.push(
        <strong key={key} className="font-semibold text-fg">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('*')) {
      parts.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>
      )
    } else if (token.startsWith('`')) {
      parts.push(
        <code key={key} className="rounded-[5px] border border-hairline bg-wash px-1 py-px font-mono text-[0.84em] text-fg">
          {token.slice(1, -1)}
        </code>
      )
    } else {
      parts.push(token)
    }
    key += 1
    last = m.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length > 0 && cells.every((c) => /^\s*:?-{3,}:?\s*$/.test(c))
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
}

/**
 * Sicheres Chat-Markdown ohne HTML-Injection:
 * Überschriften, Listen, Blockquotes, Tabellen, Codeblöcke, Fett/Kursiv, Inline-Code & externe Links.
 */
export default function ChatMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '')
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        <pre key={key++} className="codeblock my-2 text-[11.5px]">
          <code>{codeLines.join('\n')}</code>
        </pre>
      )
      continue
    }

    // Heading (#, ##, ###)
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (heading && heading[1] && heading[2]) {
      const level = heading[1].length
      const cls =
        level === 1
          ? 'mt-2 mb-1 text-[15px] font-bold text-fg'
          : level === 2
            ? 'mt-2 mb-1 text-[14px] font-semibold text-fg'
            : 'mt-1.5 mb-0.5 text-[13px] font-semibold text-fg'
      blocks.push(
        <div key={key++} className={cls}>
          {renderInline(heading[2])}
        </div>
      )
      i += 1
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={key++} className="my-2 border-hairline" />)
      i += 1
      continue
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && (lines[i] ?? '').trim().includes('|') && (lines[i] ?? '').trim() !== '') {
        rows.push(splitTableRow(lines[i] ?? ''))
        i += 1
      }
      blocks.push(
        <div key={key++} className="my-2 overflow-x-auto rounded-[8px] border border-hairline">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-sidebar text-[11px] font-semibold text-secondary">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="border-b border-hairline px-2.5 py-1.5">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline bg-bg">
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 align-top">
                      {renderInline(r[ci] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push(
        <blockquote key={key++} className="my-1.5 rounded-r-[6px] border-l-3 border-accent bg-accent-soft/50 px-2.5 py-1 text-[13px] text-secondary">
          {quoteLines.map((ql, qi) => (
            <span key={qi}>
              {qi > 0 && <br />}
              {renderInline(ql)}
            </span>
          ))}
        </blockquote>
      )
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^[-*+]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul key={key++} className="my-1.5 list-disc space-y-0.5 pl-5">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it)}</li>
          ))}
        </ul>
      )
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/, ''))
        i += 1
      }
      blocks.push(
        <ol key={key++} className="my-1.5 list-decimal space-y-0.5 pl-5">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it)}</li>
          ))}
        </ol>
      )
      continue
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim()
      if (
        !cur ||
        cur.startsWith('```') ||
        /^#{1,4}\s+/.test(cur) ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        cur.startsWith('>') ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? ''))
      ) {
        break
      }
      paraLines.push(lines[i] ?? '')
      i += 1
    }
    blocks.push(
      <p key={key++} className="my-1 leading-relaxed first:mt-0 last:mb-0">
        {paraLines.map((pl, pi) => (
          <span key={pi}>
            {pi > 0 && <br />}
            {renderInline(pl)}
          </span>
        ))}
      </p>
    )
  }

  return <div className="space-y-1 break-words">{blocks}</div>
}
