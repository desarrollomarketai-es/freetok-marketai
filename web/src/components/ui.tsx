import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react'

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'danger'
  size?: 'sm' | 'md'
  loading?: boolean
}

export function Button({ variant = 'primary', size = 'md', loading, className, children, disabled, ...rest }: ButtonProps) {
  const base = 'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-all duration-200 ease-out disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas'
  const sizes = { sm: 'h-9 px-3.5 text-xs', md: 'h-11 px-5 text-sm' }
  const variants = {
    primary: 'bg-gradient-to-r from-blue to-[#4772ff] text-white shadow-lg shadow-blue/25 hover:-translate-y-0.5 hover:shadow-blue/40 active:translate-y-0',
    outline: 'border border-line bg-surface/80 text-ink shadow-sm hover:border-blue/50 hover:bg-raised',
    ghost: 'border border-transparent text-muted hover:border-line/70 hover:bg-raised hover:text-ink',
    danger: 'border border-bad/30 bg-bad/5 text-bad hover:border-bad/45 hover:bg-bad/10',
  }
  return (
    <button className={cx(base, sizes[size], variants[variant], className)} disabled={disabled || loading} {...rest}>
      {loading && <Spinner className="size-3.5" />}
      {children}
    </button>
  )
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        'h-11 w-full rounded-xl border border-line/90 bg-surface/80 px-3.5 text-sm text-ink shadow-inner shadow-black/[0.02] transition-all',
        'placeholder:text-muted/65 hover:border-line focus:border-blue/70 focus:outline-none focus:ring-4 focus:ring-blue/10',
        'disabled:cursor-not-allowed disabled:opacity-55 aria-[invalid=true]:border-bad aria-[invalid=true]:focus:ring-bad/10',
        className,
      )}
      {...rest}
    />
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-2">
      <span className="text-sm font-semibold tracking-tight text-ink">{label}</span>
      {children}
      {hint && <span className="block text-xs leading-relaxed text-muted">{hint}</span>}
    </label>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cx(
      'relative overflow-hidden rounded-2xl border border-line/90 bg-gradient-to-br from-surface via-surface to-raised/45 p-5 shadow-[0_18px_48px_-34px_rgba(0,0,0,0.72)] ring-1 ring-white/[0.025] transition-[border-color,box-shadow,transform] duration-300',
      'before:pointer-events-none before:absolute before:inset-x-8 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-blue/35 before:to-transparent',
      className,
    )}>
      {children}
    </div>
  )
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode }) {
  const tones = {
    neutral: 'border-line bg-raised/80 text-muted',
    ok: 'border-turquoise/25 bg-turquoise/10 text-ok',
    warn: 'border-warn/25 bg-warn/10 text-warn',
    bad: 'border-bad/25 bg-bad/10 text-bad',
    info: 'border-blue/25 bg-blue/10 text-blue',
  }
  return <span className={cx('inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide', tones[tone])}>{children}</span>
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cx('size-4 animate-spin', className)} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="relative flex flex-col items-center gap-3 overflow-hidden rounded-2xl border border-dashed border-line bg-gradient-to-b from-surface/80 to-raised/35 px-6 py-14 text-center">
      <span className="brand-gradient size-10 rounded-2xl opacity-90 shadow-lg shadow-blue/25 ring-1 ring-white/15" />
      <p className="text-sm font-semibold text-ink">{title}</p>
      {body && <p className="max-w-md text-sm leading-relaxed text-muted">{body}</p>}
      {action}
    </div>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-line/90 bg-gradient-to-br from-surface to-raised/45 p-5 shadow-[0_16px_42px_-32px_rgba(0,0,0,0.75)] ring-1 ring-white/[0.025]">
      <span className="absolute inset-x-5 top-0 h-px bg-gradient-to-r from-blue/50 via-turquoise/35 to-transparent" />
      <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted">{label}</p>
      <p className="mt-2.5 break-words text-3xl font-bold tracking-tight tabular-nums text-ink">{value}</p>
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-muted">{hint}</p>}
    </div>
  )
}

export function timeAgo(ts: number | null | undefined) {
  if (!ts) return '—'
  const diff = Date.now() - ts
  const mins = Math.round(diff / 60_000)
  if (mins < 1) return 'recién'
  if (mins < 60) return `hace ${mins} min`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `hace ${hours} h`
  return `hace ${Math.round(hours / 24)} d`
}
