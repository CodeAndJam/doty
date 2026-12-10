import fs from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bundleFromExecutable,
  checkForUpdate,
  createReleasesFetcher,
  type FetchResponseLike,
  isNewer,
  parseVersion,
  pickDmg,
  releaseNotesSince,
  sha256File,
} from './updater'

describe('parseVersion', () => {
  it('reads a plain and a v-prefixed release', () => {
    expect(parseVersion('5.4.0')).toEqual([5, 4, 0])
    expect(parseVersion('v5.4.1')).toEqual([5, 4, 1])
  })

  it('refuses a prerelease tag instead of dressing it as a stable release', () => {
    expect(parseVersion('5.4.0-beta.1')).toBeNull()
    expect(parseVersion('v5.5.0-rc1')).toBeNull()
  })

  it('refuses anything that is not semver', () => {
    expect(parseVersion('models-v1')).toBeNull()
    expect(parseVersion('')).toBeNull()
  })
})

describe('isNewer', () => {
  it('compares numerically, not as text', () => {
    expect(isNewer('5.10.0', '5.9.0')).toBe(true)
    expect(isNewer('5.9.0', '5.10.0')).toBe(false)
  })

  it('never offers the running build or an older one', () => {
    expect(isNewer('5.4.0', '5.4.0')).toBe(false)
    expect(isNewer('5.3.9', '5.4.0')).toBe(false)
  })

  it('stays quiet when either side is unreadable', () => {
    expect(isNewer('models-v1', '5.4.0')).toBe(false)
    expect(isNewer('5.4.0', 'dev')).toBe(false)
  })
})

describe('pickDmg', () => {
  const assets = [
    { name: 'Doty-5.4.0-x64.dmg', browser_download_url: 'https://x/x64.dmg', size: 200 * 1024 * 1024 },
    {
      name: 'Doty-5.4.0-arm64.dmg',
      browser_download_url: 'https://x/arm64.dmg',
      size: 234 * 1024 * 1024,
      digest: 'sha256:abc123',
    },
    { name: 'notes.txt', browser_download_url: 'https://x/notes.txt' },
  ]

  it('takes the DMG for this architecture', () => {
    expect(pickDmg(assets, 'arm64')).toEqual({ url: 'https://x/arm64.dmg', sizeMB: 234, sha256: 'abc123' })
  })

  it('accepts a lone DMG, so a Rosetta process still finds the arm64 build', () => {
    const arm64Only = assets.filter((a) => a.name.includes('arm64'))
    expect(pickDmg(arm64Only, 'x64')?.url).toBe('https://x/arm64.dmg')
  })

  it('refuses to guess between two DMGs that match no arch', () => {
    expect(pickDmg(assets, 'ia32')).toBeNull()
    expect(
      pickDmg(
        assets.filter((a) => a.name.endsWith('.txt')),
        'arm64',
      ),
    ).toBeNull()
  })
})

describe('bundleFromExecutable', () => {
  it('finds the .app above Contents/MacOS', () => {
    expect(bundleFromExecutable('/Applications/Doty.app/Contents/MacOS/Doty')).toBe('/Applications/Doty.app')
    expect(bundleFromExecutable('/Users/dm/doty/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')).toBe(
      '/Users/dm/doty/node_modules/electron/dist/Electron.app',
    )
  })

  it('returns null when there is no bundle to replace', () => {
    expect(bundleFromExecutable('/usr/local/bin/doty')).toBeNull()
  })
})

describe('checkForUpdate', () => {
  const release = {
    tag_name: 'v5.4.0',
    assets: [
      {
        name: 'Doty-5.4.0-arm64.dmg',
        browser_download_url: 'https://x/arm64.dmg',
        size: 1024,
        digest: 'sha256:abc',
      },
    ],
  }

  it('offers a newer release with its DMG', async () => {
    const found = await checkForUpdate('5.3.0', 'arm64', async () => [release])
    expect(found).toEqual({ version: '5.4.0', url: 'https://x/arm64.dmg', sizeMB: 0, sha256: 'abc' })
  })

  it('offers nothing when this build is current', async () => {
    expect(await checkForUpdate('5.4.0', 'arm64', async () => [release])).toBeNull()
  })

  it('offers nothing for a release whose DMG has no digest', async () => {
    const undigested = {
      tag_name: 'v5.4.0',
      assets: [{ name: 'Doty-5.4.0-arm64.dmg', browser_download_url: 'https://x/arm64.dmg', size: 1024 }],
    }
    expect(await checkForUpdate('5.3.0', 'arm64', async () => [undigested])).toBeNull()
  })

  it('offers nothing for a release with no DMG attached', async () => {
    const empty = { tag_name: 'v5.4.0', assets: [] }
    expect(await checkForUpdate('5.3.0', 'arm64', async () => [empty])).toBeNull()
  })

  it('ignores a model bundle published after the app release', async () => {
    const models = { tag_name: 'models-v2', assets: [{ name: 'd1.tar.gz', browser_download_url: 'https://x/m' }] }
    expect(await checkForUpdate('5.3.0', 'arm64', async () => [models, release])).toEqual({
      version: '5.4.0',
      url: 'https://x/arm64.dmg',
      sizeMB: 0,
      sha256: 'abc',
    })
  })

  it('never offers a draft or a prerelease', async () => {
    const draft = { ...release, draft: true }
    const prerelease = { ...release, tag_name: 'v5.5.0-rc.1', prerelease: true }
    expect(await checkForUpdate('5.3.0', 'arm64', async () => [draft, prerelease])).toBeNull()
  })
})

describe('releaseNotesSince', () => {
  const rel = (tag_name: string, body?: string, extra: object = {}) => ({ tag_name, body, ...extra })

  it('returns (from, current] oldest first, skipping bundles, drafts and futures', () => {
    const releases = [
      rel('v5.5.0', 'notes 5.5'),
      rel('models-v2', 'bundle'),
      rel('v5.3.0', 'notes 5.3'),
      rel('v5.4.0', 'notes 5.4'),
      rel('v5.6.0', 'notes 5.6'),
      rel('v5.4.5', 'draft notes', { draft: true }),
      rel('v5.4.1-beta.1', 'prerelease notes', { prerelease: true }),
    ]
    expect(releaseNotesSince(releases, '5.3.0', '5.5.0')).toEqual([
      { version: '5.4.0', body: 'notes 5.4' },
      { version: '5.5.0', body: 'notes 5.5' },
    ])
  })

  it('is empty when the recorded version is current, and skips empty bodies', () => {
    expect(releaseNotesSince([rel('v5.4.0', 'notes')], '5.4.0', '5.4.0')).toEqual([])
    expect(releaseNotesSince([rel('v5.4.0', '  '), rel('v5.5.0', 'notes')], '5.3.0', '5.5.0')).toEqual([
      { version: '5.5.0', body: 'notes' },
    ])
  })

  it('shows nothing from the future on a downgrade', () => {
    expect(releaseNotesSince([rel('v5.5.0', 'notes')], '5.5.0', '5.4.0')).toEqual([])
  })
})

describe('createReleasesFetcher', () => {
  const fake = (status: number, body?: unknown, headers: Record<string, string> = {}): FetchResponseLike => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  })

  /** A fetch that plays back `queue` (responses or Errors) and records inits. */
  const scripted = (queue: Array<FetchResponseLike | Error>) => {
    const inits: Array<{ headers: Record<string, string> }> = []
    const fetchFn = async (_url: string, init: { headers: Record<string, string> }) => {
      inits.push(init)
      const next = queue.shift()
      if (!next) throw new Error('script exhausted')
      if (next instanceof Error) throw next
      return next
    }
    return { fetchFn, inits }
  }

  it('retries a transient 504 instead of surfacing it', async () => {
    const { fetchFn, inits } = scripted([fake(504), fake(200, [{ tag_name: 'v5.4.0' }])])
    const fetchReleases = createReleasesFetcher(fetchFn, [0])
    await expect(fetchReleases('https://x/releases')).resolves.toEqual([{ tag_name: 'v5.4.0' }])
    expect(inits).toHaveLength(2)
  })

  it('retries a dropped connection', async () => {
    const { fetchFn, inits } = scripted([new Error('socket hang up'), fake(200, [])])
    const fetchReleases = createReleasesFetcher(fetchFn, [0])
    await expect(fetchReleases('https://x/releases')).resolves.toEqual([])
    expect(inits).toHaveLength(2)
  })

  it('gives up after the retries with an actionable message, not a bare status', async () => {
    const { fetchFn, inits } = scripted([fake(504), fake(504), fake(504)])
    const fetchReleases = createReleasesFetcher(fetchFn, [0, 0])
    await expect(fetchReleases('https://x/releases')).rejects.toThrow(/unavailable right now \(504\)/)
    expect(inits).toHaveLength(3)
  })

  it('does not retry a definitive answer', async () => {
    const { fetchFn, inits } = scripted([fake(404)])
    const fetchReleases = createReleasesFetcher(fetchFn, [0, 0])
    await expect(fetchReleases('https://x/releases')).rejects.toThrow('GitHub returned 404')
    expect(inits).toHaveLength(1)
  })

  it('names the rate-limit reset instead of a bare 403', async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 1800)
    const { fetchFn } = scripted([fake(403, undefined, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset })])
    const fetchReleases = createReleasesFetcher(fetchFn, [0])
    await expect(fetchReleases('https://x/releases')).rejects.toThrow(/request limit is used up; try again after/)
  })

  it('revalidates with the ETag and serves the cache on 304', async () => {
    const { fetchFn, inits } = scripted([fake(200, [{ tag_name: 'v5.4.0' }], { etag: 'W/"abc"' }), fake(304)])
    const fetchReleases = createReleasesFetcher(fetchFn, [0])
    await fetchReleases('https://x/releases')
    await expect(fetchReleases('https://x/releases')).resolves.toEqual([{ tag_name: 'v5.4.0' }])
    expect(inits[1].headers['If-None-Match']).toBe('W/"abc"')
  })
})

describe('sha256File', () => {
  it('hashes the bytes that were written, so a mismatch is detectable', async () => {
    const file = join(os.tmpdir(), `doty-update-${Date.now()}.dmg`)
    fs.writeFileSync(file, 'abc')
    expect(await sha256File(file)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    fs.unlinkSync(file)
  })
})
