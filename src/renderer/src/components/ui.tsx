import React from 'react'
import {
  AlertCircle,
  AlertTriangle,
  AlignLeft,
  Anchor,
  ArrowLeft,
  ArrowLeftRight,
  BadgeCheck,
  Ban,
  BookOpen,
  BookOpenCheck,
  Bot,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  CircleDot,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FilePenLine,
  FileText,
  FileUp,
  FilterX,
  Flag,
  Folder,
  FolderArchive,
  FolderCheck,
  FolderOpen,
  FolderPlus,
  FolderX,
  Globe,
  GlobeLock,
  HelpCircle,
  History,
  Info,
  Link2,
  Link2Off,
  ListChecks,
  Lock,
  LogIn,
  MessageSquare,
  Minimize2,
  Minus,
  Network,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  PlaySquare,
  Plug,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  Search,
  Send,
  Settings,
  Sparkles,
  Square,
  Star,
  TableProperties,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  User,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import type { ReviewStatus } from '../../../shared/types'

/**
 * Gemeinsame Suite-UI (Sprechblatt / apROPos / Penwright):
 * Lucide-Icons, weiche Radien, Himmelblau als apROPos-Fokusfarbe.
 */

const ICONS: Record<string, LucideIcon> = {
  account_tree: Network,
  add: Plus,
  add_link: Link2,
  anchor: Anchor,
  arrow_back: ArrowLeft,
  attach_file: Paperclip,
  auto_awesome: Sparkles,
  block: Ban,
  book_check: BookOpenCheck,
  cancel: XCircle,
  check: Check,
  check_circle: CheckCircle2,
  checklist: ListChecks,
  chevron_left: ChevronLeft,
  chevron_right: ChevronRight,
  circle: Circle,
  close: X,
  compare_arrows: ArrowLeftRight,
  compress: Minimize2,
  content_copy: Copy,
  create_new_folder: FolderPlus,
  delete: Trash2,
  description: FileText,
  domain: Building2,
  download: Download,
  edit: Pencil,
  edit_note: FilePenLine,
  error: AlertCircle,
  expand_less: ChevronUp,
  expand_more: ChevronDown,
  fact_check: ClipboardCheck,
  filter_alt_off: FilterX,
  flag: Flag,
  folder: Folder,
  folder_off: FolderX,
  folder_open: FolderOpen,
  folder_special: FolderCheck,
  folder_zip: FolderArchive,
  format_quote: Quote,
  forum: MessageSquare,
  help: HelpCircle,
  history: History,
  history_edu: ScrollText,
  incomplete_circle: CircleDot,
  info: Info,
  link: Link2,
  link_off: Link2Off,
  lock: Lock,
  login: LogIn,
  menu_book: BookOpen,
  notes: AlignLeft,
  open_in_new: ExternalLink,
  panel_left: PanelLeft,
  panel_right: PanelRight,
  pending: Clock,
  person: User,
  photo_camera: Camera,
  picture_as_pdf: FileText,
  plug: Plug,
  public: Globe,
  public_off: GlobeLock,
  refresh: RefreshCw,
  remove: Minus,
  reset: RotateCcw,
  rule: ListChecks,
  rule_folder: FolderCheck,
  save: Save,
  schedule: Clock,
  search: Search,
  send: Send,
  settings: Settings,
  smart_display: PlaySquare,
  smart_toy: Bot,
  star: Star,
  stop: Square,
  sync_alt: ArrowLeftRight,
  table_rows: TableProperties,
  task_alt: CheckCircle2,
  text_snippet: FileText,
  thumb_down: ThumbsDown,
  thumb_up: ThumbsUp,
  upload_file: FileUp,
  verified: BadgeCheck,
  visibility: Eye,
  visibility_off: EyeOff,
  warning: AlertTriangle,
}

function resolveIconSize(className: string): number {
  const pxMatch = className.match(/!?text-\[(\d+)px\]/)
  if (pxMatch) return Number(pxMatch[1])
  if (className.includes('icon-lg')) return 24
  if (className.includes('icon-sm')) return 15
  return 16
}

export function Icon({ name, className = '' }: { name: string; className?: string }) {
  const Component = ICONS[name] ?? Circle
  const size = resolveIconSize(className)
  const cleaned = className
    .replace(/\bicon-(sm|lg|fill)\b/g, '')
    .replace(/!?text-\[\d+px\]/g, '')
    .trim()
  return <Component aria-hidden="true" size={size} strokeWidth={1.75} className={`inline-block shrink-0 ${cleaned}`} />
}

export function Button({
  children,
  onClick,
  variant = 'default',
  icon,
  disabled,
  title,
  type = 'button',
}: {
  children?: React.ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'danger' | 'ghost'
  icon?: string
  disabled?: boolean
  title?: string
  type?: 'button' | 'submit'
}) {
  const styles: Record<string, string> = {
    default:
      'border-line bg-bg text-fg font-medium hover:border-accent-border hover:text-accent hover:bg-accent-soft/40 shadow-[0_1px_2px_rgba(24,24,27,0.03)]',
    primary:
      'border-transparent bg-accent text-white font-semibold hover:bg-accent-hover shadow-[0_2px_6px_rgba(2,132,199,0.24)]',
    danger:
      'border-bad-border bg-bg text-bad font-medium hover:bg-bad hover:text-white hover:border-bad',
    ghost:
      'border-transparent bg-transparent text-secondary font-medium hover:bg-black/[0.05] hover:text-fg',
  }
  const isIconOnly = !children && !!icon
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={isIconOnly ? (title ?? icon) : undefined}
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border text-[12.5px] leading-snug transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
        isIconOnly ? 'h-7 w-7 p-0' : 'px-3 py-1.5'
      } ${styles[variant]}`}
    >
      {icon && <Icon name={icon} className="icon-sm" />}
      {children}
    </button>
  )
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-[12px] border border-hairline bg-bg shadow-[0_2px_10px_rgba(24,24,27,0.035)] ${className}`}
    >
      {children}
    </div>
  )
}

export function Badge({
  children,
  tone = 'slate',
}: {
  children: React.ReactNode
  tone?: 'slate' | 'emerald' | 'amber' | 'red' | 'sky' | 'violet'
  /** Ignoriert — Statusfarbe trägt die Bedeutung, nicht das Icon. */
  icon?: string
}) {
  const tones: Record<string, string> = {
    slate: 'border-hairline bg-wash text-secondary',
    emerald: 'border-ok-border bg-ok-bg text-ok',
    amber: 'border-warn-border bg-warn-bg text-warn',
    red: 'border-bad-border bg-bad-bg text-bad',
    sky: 'border-info-border bg-info-bg text-info',
    violet: 'border-violet-border bg-violet-bg text-violet',
  }
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-tight ${tones[tone]}`}>
      {children}
    </span>
  )
}

export function statusBadge(status: ReviewStatus): React.ReactElement {
  switch (status) {
    case 'pending':
      return <Badge tone="amber">offen</Badge>
    case 'ai_checked':
      return <Badge tone="sky">KI-geprüft</Badge>
    case 'human_signed':
      return <Badge tone="emerald">freigegeben</Badge>
    case 'rejected':
      return <Badge tone="red">abgelehnt</Badge>
    default: {
      const _never: never = status
      return _never
    }
  }
}

export function quoteBadge(quoteVerified: 0 | 1 | null, score: number | null): React.ReactElement {
  if (quoteVerified === 1)
    return (
      <Badge tone="emerald">
        Beleg{score != null && score < 1 ? ` ${Math.round(score * 100)} %` : ''}
      </Badge>
    )
  if (quoteVerified === 0) return <Badge tone="red">Beleg fehlt</Badge>
  return <Badge tone="slate">ungeprüft</Badge>
}

export function EmptyState({ icon, title, hint }: { icon: string; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-center text-muted">
      <div className="flex h-12 w-12 items-center justify-center rounded-[12px] bg-accent-soft text-accent">
        <Icon name={icon} className="icon-lg" />
      </div>
      <div className="text-sm font-semibold text-fg">{title}</div>
      {hint && <div className="max-w-md text-xs leading-relaxed text-secondary">{hint}</div>}
    </div>
  )
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted">
      {children}
    </h3>
  )
}

export function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}
