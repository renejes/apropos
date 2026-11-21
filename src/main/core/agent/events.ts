import type { SDKMessage } from '@cursor/sdk'
import type { AgentChatEvent } from '../../../shared/agent'

function textFromBlocks(content: Array<{ type: string; text?: string }>): string {
  return content
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text ?? '')
    .join('')
}

/**
 * SDK-Stream → schmale UI-Events. Unbekannte Felder in tool args/result und
 * unbekannte zukünftige SDK-Event-Typen werden defensiv ignoriert.
 */
export function mapSdkMessage(event: SDKMessage): AgentChatEvent[] {
  switch (event.type) {
    case 'system':
      return []
    case 'user': {
      const text = textFromBlocks(event.message.content)
      return text ? [{ type: 'user', text }] : []
    }
    case 'assistant': {
      const text = textFromBlocks(event.message.content)
      return text ? [{ type: 'assistant', text }] : []
    }
    case 'thinking':
      return event.text ? [{ type: 'thinking', text: event.text }] : []
    case 'tool_call':
      return [{ type: 'tool', callId: event.call_id, name: event.name, status: event.status }]
    case 'status':
      return event.message ? [{ type: 'status', text: event.message }] : []
    case 'request':
      return [
        {
          type: 'request',
          text: 'Der Agent hat eine Aktion außerhalb der Research-Werkzeuge angefragt (z. B. Shell oder Netz), die in apROPos blockiert ist. Gib ihm im Chat eine kurze Rückmeldung, wie er mit den Research-Werkzeugen fortfahren soll.',
        },
      ]
    case 'task':
      return event.text ? [{ type: 'status', text: event.text }] : []
    case 'summary': {
      const phase = event.status === 'running' ? 'started' : event.status === 'completed' ? 'completed' : 'error'
      return [{ type: 'summary', phase, fallback: event.fallback === true ? true : undefined }]
    }
    case 'usage': {
      const u = event.usage
      const inputTokens = u.inputTokens
      const outputTokens = u.outputTokens
      const totalTokens = u.totalTokens
      if (inputTokens == null && outputTokens == null && totalTokens == null) return []
      return [{ type: 'usage', inputTokens, outputTokens, totalTokens }]
    }
    default: {
      const _never: never = event
      void _never
      return []
    }
  }
}
