import { type ReactNode, useState } from 'react'
import type { ChangelogEntry } from '../types'

/**
 * The after-update window: what changed since the version that last ran.
 * Deliberately renders only the slice of markdown release-please emits
 * (headings, bullets, inline links/code/bold stripped to text) — no markdown
 * dependency for one window. See docs/specs/changelog-window.md.
 */
function stripInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
}

function renderBody(body: string): ReactNode[] {
  const blocks: ReactNode[] = []
  let bullets: string[] = []
  const flushBullets = () => {
    if (bullets.length === 0) return
    const items = bullets
    bullets = []
    blocks.push(
      <ul key={blocks.length} className="list-disc pl-5 space-y-1">
        {items.map((item, i) => (
          <li key={i}>{stripInline(item)}</li>
        ))}
      </ul>,
    )
  }
  body.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (line.startsWith('### ')) {
      flushBullets()
      blocks.push(
        <p key={i} style={{ color: '#d9a441' }} className="font-medium mt-3 mb-1">
          {stripInline(line.slice(4))}
        </p>,
      )
    } else if (line.startsWith('#')) {
      // The `## [x.y.z](compare-url)` heading: the version is already the
      // section title, so the line itself adds nothing.
      flushBullets()
    } else if (/^[-*]\s/.test(line)) {
      bullets.push(line.replace(/^[-*]\s/, ''))
    } else if (line) {
      flushBullets()
      blocks.push(<p key={i}>{stripInline(line)}</p>)
    }
  })
  flushBullets()
  return blocks
}

export default function ChangelogWindow({
  entries,
  onClose,
}: {
  /** Ascending by version, oldest first (as main returns them). */
  entries: ChangelogEntry[]
  onClose: (dontShowAgain: boolean) => void
}) {
  const [dontShowAgain, setDontShowAgain] = useState(false)
  const current = entries[entries.length - 1]?.version
  const newestFirst = [...entries].reverse()

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.65)', zIndex: 60 }}
      role="dialog"
      aria-modal="true"
      aria-label={`What's new in Doty ${current ?? ''}`}
    >
      <div
        className="flex flex-col max-w-lg w-full mx-4 rounded-xl border p-6"
        style={{ background: '#080705', borderColor: '#3d2f1c', maxHeight: '82vh' }}
      >
        <h2 className="text-lg font-semibold mb-3" style={{ color: '#e4d6b4', fontFamily: "'Crimson Text', serif" }}>
          What's new in Doty {current}
        </h2>
        <div className="overflow-y-auto flex-1 text-sm" style={{ color: '#cbbd97' }}>
          {newestFirst.map((entry) => (
            <section key={entry.version} className="mb-4">
              <h3 style={{ color: '#d9a441', fontFamily: "'IBM Plex Mono', monospace" }} className="text-sm">
                Doty {entry.version}
              </h3>
              {renderBody(entry.body)}
            </section>
          ))}
        </div>
        <div className="flex items-center justify-between mt-4">
          <label className="flex items-center gap-2 text-[12px]" style={{ color: '#9d8b66' }}>
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
              aria-label="Don't show this again"
              style={{ accentColor: '#d9a441' }}
            />
            Don't show this again
          </label>
          <button
            type="button"
            onClick={() => onClose(dontShowAgain)}
            className="px-4 py-1.5 rounded text-[13px]"
            style={{ background: '#d9a441', color: '#080705' }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
