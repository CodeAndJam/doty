// @vitest-environment node
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error plain-JS module shared with the CLI/MCP entrypoints
import * as q from './transcript-query.mjs'

const doc = (text: string, extra: Record<string, unknown> = {}) => ({
  sessionId: 's1',
  sessionName: 'Session',
  cueIndex: 0,
  startMs: 0,
  endMs: 3000,
  text,
  ...extra,
})

describe('stemWord (Portuguese)', () => {
  it('folds verb forms together', () => {
    expect(q.stemWord('falando')).toBe(q.stemWord('falar'))
    expect(q.stemWord('falou')).toBe(q.stemWord('falar'))
    expect(q.stemWord('atacou')).toBe(q.stemWord('atacar'))
  })

  it('folds plurals and diacritics', () => {
    expect(q.stemWord('dragões')).toBe(q.stemWord('dragão'))
    expect(q.stemWord('tavernas')).toBe(q.stemWord('taverna'))
    expect(q.stemWord('ação')).toBe(q.stemWord('ações'))
    expect(q.stemWord('AÇÃO')).toBe('acao')
  })
})

describe('searchCues tiers', () => {
  it('ranks an exact stem above a garbled repeat', () => {
    const hits = q.searchCues(
      [doc('o dragão atacou a aldeia inteira'), doc('dragam dragam dragam', { cueIndex: 1, startMs: 5000 })],
      'dragão',
    )
    expect(hits[0].text).toContain('dragão')
    expect(hits[0].matched).toContain('dragão')
  })

  it('finds a rare garbled word by edit distance', () => {
    const hits = q.searchCues([doc('a taverna estava cheia')], 'tavernaa')
    expect(hits).toHaveLength(1)
  })

  it('finds by prefix', () => {
    const hits = q.searchCues([doc('um dragão vermelho') ], 'drag')
    expect(hits).toHaveLength(1)
  })

  it('does not offer spelling fallbacks once the exact word is common in the archive', () => {
    const docs = [doc('the story begins'), doc('a story ends', { cueIndex: 1 }), doc('story again', { cueIndex: 2 }), doc('a storey house', { cueIndex: 3 })]
    const hits = q.searchCues(docs, 'story')
    expect(hits.map((h: { text: string }) => h.text)).not.toContain('a storey house')
  })

  it('does not reach a common word through a fallback', () => {
    const docs = Array.from({ length: 10 }, (_, i) => doc('a casa é grande', { cueIndex: i, startMs: i * 4000 }))
    expect(q.searchCues(docs, 'caza')).toEqual([])
  })

  it('requires quoted phrases as consecutive exact stems', () => {
    const docs = [doc('o dragão vermelho atacou'), doc('o vermelho dragão fugiu', { cueIndex: 1 })]
    const hits = q.searchCues(docs, '"dragão vermelho"')
    expect(hits.map((h: { text: string }) => h.text)).toEqual(['o dragão vermelho atacou'])
  })

  it('wraps matches in the snippet', () => {
    const hits = q.searchCues([doc('o dragão atacou')], 'dragão')
    expect(hits[0].snippet).toContain('**dragão**')
  })
})

describe('offsets and times', () => {
  it('parses offsets in all accepted forms', () => {
    expect(q.parseOffset('1:30')).toBe(90000)
    expect(q.parseOffset('1:02:03')).toBe(3723000)
    expect(q.parseOffset('90')).toBe(90000)
    expect(q.parseOffset('90s')).toBe(90000)
    expect(q.parseOffset('1.5m')).toBe(90000)
    expect(q.parseOffset('1500ms')).toBe(1500)
    expect(() => q.parseOffset('1:90')).toThrow()
    expect(() => q.parseOffset('soon')).toThrow()
  })

  it('parses relative and absolute since values', () => {
    const now = new Date('2026-01-10T12:00:00')
    expect(q.parseSince('3d', now)).toBe(now.getTime() - 3 * 86400000)
    expect(q.parseSince('36h', now)).toBe(now.getTime() - 36 * 3600000)
    expect(q.parseSince('today', now)).toBe(new Date('2026-01-10T00:00:00').getTime())
    expect(q.parseSince('2026-01-01', now)).toBe(Date.parse('2026-01-01'))
    expect(q.parseSince('1767225600', now)).toBe(1767225600000)
  })
})

describe('sessions on disk', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  function fixture(): string {
    const dir = fs.mkdtempSync(join(tmpdir(), 'doty-transcripts-'))
    dirs.push(dir)
    const sessionDir = join(dir, 'session-2026-01-01T10-00-00')
    fs.mkdirSync(sessionDir, { recursive: true })
    fs.writeFileSync(
      join(sessionDir, 'transcript.vtt'),
      'WEBVTT\nNOTE\nName: Taverna\nCreated: 2026-01-01T10:00:00.000Z\n\n00:00:01.000 --> 00:00:04.000\n<v Ana>o dragão atacou</v>\n\n00:00:05.000 --> 00:00:08.000\no DM ri\n',
    )
    fs.writeFileSync(
      join(sessionDir, 'manifest.json'),
      JSON.stringify({ version: 1, id: 'session-2026-01-01T10-00-00', name: 'Taverna', created: '2026-01-01T10:00:00.000Z', transcript: 'transcript.vtt' }),
    )
    fs.writeFileSync(
      join(dir, 'session-2026-01-02T10-00-00.vtt'),
      'WEBVTT\nNOTE\nName: Legacy\nCreated: 2026-01-02T10:00:00.000Z\n\n00:00:01.000 --> 00:00:03.000\nsessão antiga\n',
    )
    return dir
  }

  it('lists directory and legacy sessions newest first', () => {
    const sessions = q.listSessions(fixture())
    expect(sessions.map((s: { id: string }) => s.id)).toEqual([
      'session-2026-01-02T10-00-00',
      'session-2026-01-01T10-00-00',
    ])
    expect(sessions[1].name).toBe('Taverna')
  })

  it('finds by exact id, unique prefix and latest', () => {
    const sessions = q.listSessions(fixture())
    expect(q.findSession(sessions, 'session-2026-01-01T10-00-00').name).toBe('Taverna')
    expect(q.findSession(sessions, 'latest').name).toBe('Legacy')
    expect(() => q.findSession(sessions, 'session-2026')).toThrow(/ambiguous/)
    expect(() => q.findSession(sessions, 'nope-nope')).toThrow(/not found/)
  })

  it('includes whole cues overlapping a range', () => {
    const sessions = q.listSessions(fixture())
    const cues = q.loadSessionCues(q.findSession(sessions, 'latest'))
    expect(q.cuesInRange(cues, 2500, 2600)).toHaveLength(1)
    expect(q.cuesInRange(cues, 9000, 10000)).toHaveLength(0)
  })

  it('renders srt and vtt with speakers', () => {
    const sessions = q.listSessions(fixture())
    const cues = q.loadSessionCues(q.findSession(sessions, 'session-2026-01-01T10-00-00'))
    expect(q.renderSrt(cues)).toContain('00:00:01,000 --> 00:00:04,000\nAna: o dragão atacou')
    expect(q.renderVtt(cues)).toContain('<v Ana>o dragão atacou</v>')
    expect(q.renderMarkdown(sessions[1], cues, null)).toContain('[00:01] Ana: o dragão atacou')
  })

  it('resolves the sessions dir from env before config before default', () => {
    const home = fs.mkdtempSync(join(tmpdir(), 'doty-home-'))
    dirs.push(home)
    const configured = join(home, 'custom-sessions')
    fs.mkdirSync(join(home, 'Library', 'Application Support', 'Doty'), { recursive: true })
    fs.writeFileSync(
      join(home, 'Library', 'Application Support', 'Doty', 'config.json'),
      JSON.stringify({ transcriptFolder: configured }),
    )
    expect(q.resolveSessionsDir({ env: {}, home })).toBe(configured)
    expect(q.resolveSessionsDir({ env: { DOTY_SESSIONS_DIR: '/elsewhere' }, home })).toBe('/elsewhere')
    expect(q.resolveSessionsDir({ dir: '/flag', env: { DOTY_SESSIONS_DIR: '/elsewhere' }, home })).toBe('/flag')
    const bareHome = fs.mkdtempSync(join(tmpdir(), 'doty-home-bare-'))
    dirs.push(bareHome)
    expect(q.resolveSessionsDir({ env: { DOTY_PROFILE: 'work tree' }, home: bareHome })).toBe(
      join(bareHome, '.doty', 'profiles', 'work-tree', 'sessions'),
    )
    expect(q.resolveSessionsDir({ env: {}, home: bareHome })).toBe(join(bareHome, '.doty', 'sessions'))
  })

  it('swaps a transcript with its previous copy', () => {
    const dir = fixture()
    const session = q.listSessions(dir)[1]
    const original = fs.readFileSync(session.file, 'utf-8')
    const prevDir = join(dir, 'session-2026-01-01T10-00-00', 'previous')
    fs.mkdirSync(prevDir, { recursive: true })
    fs.writeFileSync(join(prevDir, 'transcript.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nold\n')
    expect(q.restorePrevious(session.file)).toBe(true)
    expect(fs.readFileSync(session.file, 'utf-8')).toContain('old')
    expect(q.restorePrevious(session.file)).toBe(true)
    expect(fs.readFileSync(session.file, 'utf-8')).toBe(original)
  })
})
