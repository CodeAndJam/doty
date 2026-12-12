// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let dir = ''

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'doty-cli-'))
  const sessionDir = join(dir, 'session-2026-01-01T10-00-00')
  fs.mkdirSync(sessionDir, { recursive: true })
  fs.writeFileSync(
    join(sessionDir, 'transcript.vtt'),
    'WEBVTT\nNOTE\nName: Taverna\nCreated: 2026-01-01T10:00:00.000Z\n\n00:00:01.000 --> 00:00:04.000\n<v Ana>o dragão atacou a taverna</v>\n\n00:00:05.000 --> 00:00:08.000\no DM sorri\n',
  )
  fs.writeFileSync(
    join(sessionDir, 'manifest.json'),
    JSON.stringify({ version: 1, id: 'session-2026-01-01T10-00-00', name: 'Taverna', created: '2026-01-01T10:00:00.000Z', transcript: 'transcript.vtt' }),
  )
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const run = (script: string, args: string[], input = '') =>
  spawnSync('node', [script, ...args], { encoding: 'utf8', input, env: { ...process.env, DOTY_SESSIONS_DIR: dir } })

describe('doty-cli', () => {
  it('lists sessions as versioned JSON', () => {
    const out = run('tools/doty-cli.mjs', ['list', '--json'])
    expect(out.status).toBe(0)
    const parsed = JSON.parse(out.stdout)
    expect(parsed.version).toBe(1)
    expect(parsed.sessions).toHaveLength(1)
    expect(parsed.sessions[0]).toMatchObject({ id: 'session-2026-01-01T10-00-00', name: 'Taverna', cueCount: 2 })
  })

  it('shows a range as JSON and subtitles as text', () => {
    const json = run('tools/doty-cli.mjs', ['show', 'latest', '--from', '2s', '--to', '9s', '--json'])
    expect(json.status).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.entries).toHaveLength(2)
    expect(parsed.range).toEqual({ fromMs: 2000, toMs: 9000 })

    const srt = run('tools/doty-cli.mjs', ['show', 'session-2026', '--srt'])
    expect(srt.status).toBe(0)
    expect(srt.stdout).toContain('Ana: o dragão atacou a taverna')
  })

  it('searches across sessions', () => {
    const out = run('tools/doty-cli.mjs', ['search', 'dragão', '--json'])
    expect(out.status).toBe(0)
    const parsed = JSON.parse(out.stdout)
    expect(parsed.hits).toHaveLength(1)
    expect(parsed.hits[0].snippet).toContain('**dragão**')
  })

  it('restores a previous transcript and swaps back', () => {
    const sessionDir = join(dir, 'session-2026-01-01T10-00-00')
    fs.mkdirSync(join(sessionDir, 'previous'), { recursive: true })
    fs.writeFileSync(join(sessionDir, 'previous', 'transcript.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nantigo\n')

    const first = run('tools/doty-cli.mjs', ['restore', 'latest'])
    expect(first.status).toBe(0)
    expect(fs.readFileSync(join(sessionDir, 'transcript.vtt'), 'utf8')).toContain('antigo')

    const second = run('tools/doty-cli.mjs', ['restore', 'latest'])
    expect(second.status).toBe(0)
    expect(fs.readFileSync(join(sessionDir, 'transcript.vtt'), 'utf8')).toContain('dragão')
  })

  it('exits nonzero with the error on stderr for an unknown session', () => {
    const out = run('tools/doty-cli.mjs', ['show', 'nope-nope', '--json'])
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('not found')
    expect(out.stdout).toBe('')
  })
})

describe('doty-mcp', () => {
  it('answers initialize, tools/list, tools/call and resources over stdio', () => {
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'search_transcripts', arguments: { query: 'dragão' } },
      },
      { jsonrpc: '2.0', id: 4, method: 'resources/list' },
      { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'doty-session://latest' } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_transcript', arguments: { session: 'nope-nope' } } },
    ]
    const out = run('tools/doty-mcp.mjs', [], messages.map((m) => JSON.stringify(m)).join('\n') + '\n')
    expect(out.status).toBe(0)
    const replies = out.stdout.trim().split('\n').map((l) => JSON.parse(l))
    const byId = new Map(replies.map((r) => [r.id, r]))

    expect(byId.get(1).result.serverInfo.name).toBe('doty-transcripts')
    expect(byId.get(2).result.tools.map((t: { name: string }) => t.name)).toEqual([
      'list_sessions',
      'search_transcripts',
      'get_transcript',
    ])
    const search = JSON.parse(byId.get(3).result.content[0].text)
    expect(search.hits).toHaveLength(1)
    expect(byId.get(4).result.resources[0].uri).toBe('doty-session://session-2026-01-01T10-00-00')
    expect(byId.get(5).result.contents[0].text).toContain('o dragão atacou a taverna')
    expect(byId.get(6).result.isError).toBe(true)
    expect(byId.has(undefined)).toBe(false)
  })
})
