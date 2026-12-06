// Small shared UI pieces for the side panel (Figma "Prototype 3" styling, roughly).
import type { ReactNode } from 'react'
import type { FitRow, RowLabel } from '../lib/fit'
import { areaName } from '../lib/fit'

export const NAVY = '#27496d'

export function Header({
  step,
  canFit,
  onStep,
  onMyData,
  onClose,
}: {
  step: 1 | 2
  /** "Your fit" can only be opened once there is a profile */
  canFit: boolean
  onStep: (n: 1 | 2) => void
  onMyData: () => void
  onClose: () => void
}) {
  const steps = ['About you', 'Your fit']
  return (
    <div className="bg-slate-50 border-b border-slate-200 px-4 pt-3 pb-3 sticky top-0 z-20">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[17px] font-semibold text-slate-800">
          <span aria-hidden>✦</span> Spotlight
        </div>
        <div className="flex items-center gap-3">
          <button onClick={onMyData} className="text-sm font-medium text-slate-700 hover:text-slate-900">My data</button>
          <button onClick={onClose} aria-label="Close Spotlight" className="text-slate-500 hover:text-slate-800 text-lg leading-none">✕</button>
        </div>
      </div>
      <nav role="tablist" aria-label="Steps" className="grid grid-cols-2 gap-1.5 mt-2.5">
        {steps.map((label, i) => {
          const n = (i + 1) as 1 | 2
          const active = n === step
          const disabled = n === 2 && !canFit
          return (
            <button
              key={label}
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => !active && onStep(n)}
              title={disabled ? 'Fill in About you first' : undefined}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[13px] border-2 transition ${
                active
                  ? 'text-white font-semibold shadow'
                  : disabled
                    ? 'bg-white border-slate-200 text-slate-400 cursor-not-allowed'
                    : 'bg-white border-slate-300 text-slate-700 hover:border-slate-500 hover:bg-slate-50 cursor-pointer'
              }`}
              style={active ? { background: NAVY, borderColor: NAVY } : undefined}
            >
              <span
                className={`w-[18px] h-[18px] rounded-full flex items-center justify-center text-[10px] font-semibold ${
                  active ? 'bg-white/20 text-white' : 'border border-current'
                }`}
              >
                {n}
              </span>
              {label}
            </button>
          )
        })}
      </nav>
    </div>
  )
}

export function Primary({ children, onClick, disabled, className = '' }: { children: ReactNode; onClick?: () => void; disabled?: boolean; className?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full rounded-lg py-2.5 text-[15px] font-semibold text-white disabled:opacity-40 hover:brightness-110 transition ${className}`}
      style={{ background: NAVY }}
    >
      {children}
    </button>
  )
}

export function Secondary({ children, onClick, danger, className = '' }: { children: ReactNode; onClick?: () => void; danger?: boolean; className?: string }) {
  return (
    <button
      onClick={onClick}
      className={`w-full rounded-lg py-2.5 text-[14px] font-medium border bg-white hover:bg-slate-50 ${
        danger ? 'border-red-300 text-red-700' : 'border-slate-300 text-slate-800'
      } ${className}`}
    >
      {children}
    </button>
  )
}

export function LinkButton({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <button onClick={onClick} className="text-[13px] font-semibold hover:underline" style={{ color: NAVY }}>
      {children}
    </button>
  )
}

export function Chip({ children, selected, onClick }: { children: ReactNode; selected?: boolean; onClick?: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full px-3 py-1 text-[13px] border transition ${
        selected ? 'border-slate-700 bg-slate-100 font-semibold text-slate-900' : 'border-slate-300 text-slate-700 hover:bg-slate-50'
      }`}
    >
      {selected && '✓ '}
      {children}
    </button>
  )
}

const DOT: Record<RowLabel, string> = {
  Tight: 'bg-red-500',
  Snug: 'bg-red-500',
  Regular: 'bg-slate-700',
  Relaxed: 'bg-emerald-600',
  Loose: 'bg-slate-400',
  Short: 'bg-amber-500',
  Long: 'bg-amber-500',
}

export function FitRows({ rows }: { rows: FitRow[] }) {
  const shown = rows.filter((r) => r.label)
  if (!shown.length) return <p className="text-[12px] text-slate-500">Add your measurements to see how each area fits.</p>
  return (
    <dl className="text-[12px] space-y-1">
      {shown.map((r) => (
        <div key={r.area} className="flex justify-between">
          <dt className="text-slate-500">{areaName(r.area)}</dt>
          <dd className="flex items-center gap-1.5 font-semibold text-slate-800">
            <span className={`w-2 h-2 rounded-full ${DOT[r.label!]}`} />
            {r.label}
            {r.estimated && <span className="font-normal text-slate-400">(est.)</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function Banner({ tone, children, action }: { tone: 'green' | 'amber' | 'red' | 'blue'; children: ReactNode; action?: ReactNode }) {
  const cls = {
    green: 'bg-emerald-50 text-emerald-800',
    amber: 'bg-amber-50 text-amber-900',
    red: 'bg-red-50 text-red-800',
    blue: 'bg-slate-100 text-slate-700',
  }[tone]
  return (
    <div className={`rounded-lg px-3 py-2.5 text-[13px] flex items-start justify-between gap-2 ${cls}`}>
      <div>{children}</div>
      {action}
    </div>
  )
}

/** Bottom sheet over a dimmed panel. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <div className="absolute inset-0 bg-slate-900/40" onClick={onClose} />
      <div className="relative bg-white rounded-t-2xl shadow-2xl max-h-[88vh] overflow-y-auto px-4 pt-4 pb-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[17px] font-semibold text-slate-800">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-slate-500 hover:text-slate-800 text-lg">✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Spinner({ className = 'w-5 h-5' }: { className?: string }) {
  return <div className={`${className} border-2 border-slate-300 border-t-slate-700 rounded-full animate-spin`} />
}

export function BodyOutline({ className = '', stroke = 'currentColor' }: { className?: string; stroke?: string }) {
  // simple standing-figure outline (head + body), viewBox 0 0 100 240
  return (
    <svg viewBox="0 0 100 240" className={className} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinejoin="round" aria-hidden>
      <ellipse cx="50" cy="20" rx="12" ry="15" />
      <path d="M43 34 L43 40 Q26 42 22 52 L16 108 Q15 116 21 116 L27 64 L29 120 L33 230 Q34 236 41 236 Q47 236 47 230 L49 140 L51 140 L53 230 Q53 236 59 236 Q66 236 67 230 L71 120 L73 64 L79 116 Q85 116 84 108 L78 52 Q74 42 57 40 L57 34" />
    </svg>
  )
}
