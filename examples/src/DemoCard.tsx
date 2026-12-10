import { useState, type CSSProperties } from 'react'

export interface DemoCardProps {
  /** Visual container treatment */
  variant?: 'elevated' | 'outlined' | 'subtle'
  /** Card heading */
  title?: string
  /** Supporting copy shown under the heading */
  subtitle?: string
  /** Accent color for badges, progress fill, and primary button */
  accent?: string
  /** Completion percentage shown in the progress bar */
  progress?: number
  /** Counter increment amount
   * @min 1
   */
  step?: number
  /** Labels rendered as chips along the top of the card */
  tags?: string[]
  /** Disables the counter action buttons */
  disabled?: boolean
}

const presets = [
  { id: 'overview', label: 'Overview', note: 'Hook state persists across live prop patches.' },
  { id: 'tokens', label: 'Theme', note: 'Try cycling System, Light, and Dark in the Element menu.' },
  { id: 'grid', label: 'Grid', note: 'Card uses an 8px rhythm—turn on the Grid to inspect.' },
] as const

export function DemoCard({
  variant = 'elevated',
  title = 'Interactive Preview',
  subtitle = 'Test Element’s stage controls and typed prop editor side by side.',
  accent = '#2563eb',
  progress = 68,
  step = 1,
  tags = ['React', 'Live'],
  disabled = false,
}: DemoCardProps) {
  const [count, setCount] = useState(0)
  const [activeTab, setActiveTab] = useState<(typeof presets)[number]['id']>('overview')
  const current = presets.find((item) => item.id === activeTab) ?? presets[0]
  const clampedProgress = Math.max(0, Math.min(100, progress))
  const cardStyle = { '--accent': accent } as CSSProperties

  return (
    <article className="demo-card" data-variant={variant} style={cardStyle}>
      <header className="demo-header">
        <div className="demo-tags">
          {tags.map((tag, i) => (
            <span key={`${tag}-${i}`} className="demo-badge">
              {tag}
            </span>
          ))}
        </div>
        <span className="demo-status">Step +{step}</span>
      </header>

      <div>
        <h1 className="demo-title">{title}</h1>
        <p className="demo-subtitle">{subtitle}</p>
      </div>

      <div className="demo-progress">
        <div className="demo-progress-head">
          <span className="demo-metric-label">Progress</span>
          <span className="demo-progress-val">{clampedProgress}%</span>
        </div>
        <div className="demo-progress-track" role="progressbar" aria-valuenow={clampedProgress} aria-valuemin={0} aria-valuemax={100}>
          <div className="demo-progress-fill" style={{ width: `${clampedProgress}%` }} />
        </div>
      </div>

      <div className="demo-tabs" role="tablist" aria-label="Preview notes">
        {presets.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === activeTab}
            data-active={tab.id === activeTab}
            className="demo-tab"
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <p className="demo-subtitle" style={{ margin: 0 }}>
        {current.note}
      </p>

      <div className="demo-metrics">
        <span className="demo-metric-label">Local state counter</span>
        <span className="demo-metric-value">{count}</span>
      </div>

      <div className="demo-actions">
        <button
          type="button"
          className="demo-btn"
          disabled={disabled}
          onClick={() => setCount((value) => Math.max(0, value - step))}
        >
          − {step}
        </button>
        <button
          type="button"
          className="demo-btn demo-btn-primary"
          disabled={disabled}
          onClick={() => setCount((value) => value + step)}
        >
          Increment +{step}
        </button>
      </div>
    </article>
  )
}

export function CompactPill({
  label = 'Ready',
  tone = 'accent',
  disabled = false,
}: {
  label?: string
  tone?: 'accent' | 'neutral' | 'danger'
  disabled?: boolean
}) {
  const [active, setActive] = useState(false)
  const accent = tone === 'danger' ? '#dc2626' : tone === 'neutral' ? '#525252' : '#2563eb'
  return (
    <button
      type="button"
      disabled={disabled}
      className={active ? 'demo-btn demo-btn-primary' : 'demo-btn'}
      style={{ flex: 'none', borderRadius: 999, padding: '0 20px', '--accent': accent } as CSSProperties}
      onClick={() => setActive((v) => !v)}
    >
      {label}: {active ? 'On' : 'Off'}
    </button>
  )
}
