import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ChangelogWindow from '../../components/ChangelogWindow'

const entries = [
  {
    version: '5.8.0',
    body: '## [5.8.0](https://github.com/x/compare/a...b)\n\n### Features\n\n* **stt:** cohere default ([abc](https://github.com/x/commit/abc))',
  },
  { version: '5.9.0', body: '## [5.9.0](https://github.com/x/compare/b...c)\n\n### Fixes\n\n* updater retry' },
]

describe('ChangelogWindow', () => {
  it('shows the newest version first with link syntax stripped to text', () => {
    const { container } = render(<ChangelogWindow entries={entries} onClose={() => {}} />)
    expect(screen.getByText(/What's new in Doty 5\.9\.0/)).toBeTruthy()
    const text = container.textContent ?? ''
    expect(text.indexOf('updater retry')).toBeLessThan(text.indexOf('cohere default'))
    expect(text).not.toContain('(https://github.com/x/commit/abc)')
    expect(text).not.toContain('**stt:**')
  })

  it('closes without the opt-out when the box is unchecked', () => {
    const onClose = vi.fn()
    render(<ChangelogWindow entries={entries} onClose={onClose} />)
    fireEvent.click(screen.getByText('Done'))
    expect(onClose).toHaveBeenCalledWith(false)
  })

  it('passes the opt-out when "Don\'t show this again" is checked', () => {
    const onClose = vi.fn()
    render(<ChangelogWindow entries={entries} onClose={onClose} />)
    fireEvent.click(screen.getByLabelText("Don't show this again"))
    fireEvent.click(screen.getByText('Done'))
    expect(onClose).toHaveBeenCalledWith(true)
  })
})
