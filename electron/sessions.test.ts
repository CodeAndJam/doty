import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock electron modules before importing sessions
const hoisted = vi.hoisted(() => ({ sessionsDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
}))
vi.mock('./store', () => ({
  store: {
    get: vi.fn((key: string) => (key === 'transcriptFolder' ? hoisted.sessionsDir : '')),
    set: vi.fn(),
  },
}))

import {
  appendCue,
  createSession,
  deleteSession,
  getLastCueStartMs,
  hasPreviousSession,
  listSessions,
  loadSessionAsync,
  readSessionManifest,
  renameSession,
  restorePreviousSession,
  rewriteSessionCues,
} from './sessions'

describe('getLastCueStartMs', () => {
  it('returns the start of the last cue, not its end', () => {
    const file = path.join(os.tmpdir(), `test-cue-${Date.now()}.vtt`)
    fs.writeFileSync(
      file,
      'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nfirst\n\n00:00:10.500 --> 00:00:13.500\nsecond\n\n',
    )
    expect(getLastCueStartMs(file)).toBe(10_500)
    expect(getLastCueStartMs(path.join(os.tmpdir(), 'does-not-exist.vtt'))).toBe(0)
    fs.unlinkSync(file)
  })

  it('ignores a cue body that contains the arrow', () => {
    const file = path.join(os.tmpdir(), `test-cue-body-${Date.now()}.vtt`)
    fs.writeFileSync(file, 'WEBVTT\n\n00:00:05.000 --> 00:00:08.000\nhe said --> and left\n\n')
    expect(getLastCueStartMs(file)).toBe(5_000)
    fs.unlinkSync(file)
  })
})

describe('appendCue', () => {
  it('does not take the app down when the transcript cannot be written', () => {
    expect(() => appendCue(path.join(os.tmpdir(), 'no-such-dir', 'x.vtt'), 0, 'hello')).not.toThrow()
  })
})

describe('loadSessionAsync', () => {
  it('keeps a cue body containing --> inside the same cue', async () => {
    const file = path.join(os.tmpdir(), `test-arrow-body-${Date.now()}.vtt`)
    fs.writeFileSync(file, 'WEBVTT\n\n00:00:05.000 --> 00:00:08.000\nhe said --> and left\n\n')
    const cues = await loadSessionAsync(file)
    expect(cues).toHaveLength(1)
    expect(cues[0].text).toContain('he said --> and left')
    fs.unlinkSync(file)
  })

  let tmpFile: string

  beforeEach(() => {
    tmpFile = path.join(os.tmpdir(), `test-session-${Date.now()}.vtt`)
  })

  afterEach(() => {
    try {
      fs.unlinkSync(tmpFile)
    } catch {}
  })

  it('parses VTT cues correctly', async () => {
    const content = `WEBVTT
NOTE
Name: Test Session
Created: 2026-01-01T00:00:00.000Z

00:00:01.000 --> 00:00:04.000
Hello world

00:00:05.000 --> 00:00:08.000
Second line
`
    fs.writeFileSync(tmpFile, content, 'utf-8')
    const cues = await loadSessionAsync(tmpFile)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toEqual({ start: '00:00:01.000', end: '00:00:04.000', text: 'Hello world' })
    expect(cues[1]).toEqual({ start: '00:00:05.000', end: '00:00:08.000', text: 'Second line' })
  })

  it('reads a WebVTT voice span back into a speaker, leaving plain cues alone', async () => {
    const content = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Ana>olá malta</v>

00:00:05.000 --> 00:00:08.000
I say this into the mic
`
    fs.writeFileSync(tmpFile, content, 'utf-8')
    const cues = await loadSessionAsync(tmpFile)
    expect(cues[0]).toEqual({ start: '00:00:01.000', end: '00:00:04.000', text: 'olá malta', speaker: 'Ana' })
    expect(cues[1]).toEqual({
      start: '00:00:05.000',
      end: '00:00:08.000',
      text: 'I say this into the mic',
    })
  })

  it('keeps a display name that would break the voice span out of the tag', async () => {
    appendCue(tmpFile, 1000, 'olá malta', 'Ana <script>')
    appendCue(tmpFile, 2000, 'closes early </v> here', 'Cabeda')
    const cues = await loadSessionAsync(tmpFile)
    expect(cues[0]).toEqual({ start: '00:00:01.000', end: '00:00:04.000', text: 'olá malta', speaker: 'Ana script' })
    expect(cues[1].speaker).toBe('Cabeda')
    expect(cues[1].text).toBe('closes early  here')
  })

  it('returns empty array for non-existent file', async () => {
    const cues = await loadSessionAsync('/nonexistent/file.vtt')
    expect(cues).toEqual([])
  })

  it('handles empty VTT file with only header', async () => {
    fs.writeFileSync(tmpFile, 'WEBVTT\nNOTE\nName: Empty\n\n', 'utf-8')
    const cues = await loadSessionAsync(tmpFile)
    expect(cues).toEqual([])
  })
})

describe('deleteSession', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doty-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('deletes both .vtt and .wav files', () => {
    const vttPath = path.join(tmpDir, 'session.vtt')
    const wavPath = path.join(tmpDir, 'session.wav')
    const remotePath = path.join(tmpDir, 'session-remote.wav')
    fs.writeFileSync(vttPath, 'WEBVTT\n', 'utf-8')
    fs.writeFileSync(wavPath, Buffer.alloc(44))
    fs.writeFileSync(remotePath, Buffer.alloc(44))
    deleteSession(vttPath)
    expect(fs.existsSync(vttPath)).toBe(false)
    expect(fs.existsSync(wavPath)).toBe(false)
    expect(fs.existsSync(remotePath)).toBe(false)
  })

  it('deletes VTT even if WAV does not exist', () => {
    const vttPath = path.join(tmpDir, 'session.vtt')
    fs.writeFileSync(vttPath, 'WEBVTT\n', 'utf-8')
    deleteSession(vttPath)
    expect(fs.existsSync(vttPath)).toBe(false)
  })

  it('does nothing for non-existent file', () => {
    expect(() => deleteSession('/nonexistent/file.vtt')).not.toThrow()
  })
})

describe('session directories', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doty-sessions-'))
    hoisted.sessionsDir = dir
  })

  afterEach(() => {
    hoisted.sessionsDir = ''
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('creates a directory session with a manifest beside the transcript', () => {
    const meta = createSession('NOTE Tavern — the session named NOTE')
    expect(path.basename(meta.file)).toBe('transcript.vtt')
    expect(path.dirname(meta.file)).toBe(path.join(dir, meta.id))
    expect(readSessionManifest(meta.file)).toMatchObject({
      version: 1,
      id: meta.id,
      name: 'NOTE Tavern — the session named NOTE',
      transcript: 'transcript.vtt',
    })
  })

  it('lists directory and legacy flat sessions side by side', () => {
    const created = createSession('New one')
    const legacy = path.join(dir, 'session-2025-01-01T00-00-00.vtt')
    fs.writeFileSync(legacy, 'WEBVTT\nNOTE\nName: Legacy\nCreated: 2025-01-01T00:00:00.000Z\n\n', 'utf-8')

    const listed = listSessions()
    expect(listed.map((s) => s.name)).toContain('New one')
    expect(listed.map((s) => s.name)).toContain('Legacy')
    expect(listed.find((s) => s.file === created.file)?.id).toBe(created.id)
    expect(listed.find((s) => s.file === legacy)?.id).toBe('session-2025-01-01T00-00-00')
  })

  it('keeps the folder when a directory session still holds other files', () => {
    const meta = createSession('Keep me')
    fs.writeFileSync(path.join(path.dirname(meta.file), 'notes.txt'), 'x')
    deleteSession(meta.file)
    expect(fs.existsSync(path.dirname(meta.file))).toBe(true)
  })
})

describe('rewriteSessionCues and restore', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doty-rewrite-'))
    hoisted.sessionsDir = dir
    file = createSession('NOTE named session').file
    appendCue(file, 1000, 'olá malta', 'Ana')
    appendCue(file, 5000, 'the DM speaks')
  })

  afterEach(() => {
    hoisted.sessionsDir = ''
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('preserves the header and speaker spans, and keeps the old text in previous/', async () => {
    const cues = await loadSessionAsync(file)
    rewriteSessionCues(
      file,
      cues.map((c) => (c.speaker ? { ...c, text: 'edited line' } : c)),
    )

    const raw = fs.readFileSync(file, 'utf-8')
    expect(raw).toContain('Name: NOTE named session')
    expect(raw).toContain('<v Ana>edited line</v>')
    expect(hasPreviousSession(file)).toBe(true)
    expect(readSessionManifest(file)?.editedAt).toBeTruthy()
  })

  it('swaps current and previous, and swapping again brings the edit back', async () => {
    const before = fs.readFileSync(file, 'utf-8')
    rewriteSessionCues(file, [{ start: '00:00:01.000', end: '00:00:04.000', text: 'only this remains' }])

    expect(restorePreviousSession(file)).toBe(true)
    expect(fs.readFileSync(file, 'utf-8')).toBe(before)
    expect(restorePreviousSession(file)).toBe(true)
    expect(fs.readFileSync(file, 'utf-8')).toContain('only this remains')
  })

  it('refuses to restore when nothing was rewritten', () => {
    expect(restorePreviousSession(file)).toBe(false)
  })

  it('deletes the whole session directory', () => {
    const sessionDir = path.dirname(file)
    fs.writeFileSync(path.join(sessionDir, 'transcript.wav'), Buffer.alloc(44))
    rewriteSessionCues(file, [{ start: '00:00:01.000', end: '00:00:02.000', text: 'x' }])
    deleteSession(file)
    expect(fs.existsSync(sessionDir)).toBe(false)
  })
})

describe('renameSession', () => {
  it('keeps a dollar sign in the name as text, not a replacement pattern', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doty-session-'))
    const file = path.join(dir, 's.vtt')
    fs.writeFileSync(file, 'WEBVTT\nNOTE\nName: Old\nCreated: 2026-01-01\n\n')
    renameSession(file, 'Tavern $& loot $1')
    expect(fs.readFileSync(file, 'utf-8')).toContain('Name: Tavern $& loot $1')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('cannot inject a cue through the session name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doty-session-'))
    const file = path.join(dir, 's.vtt')
    fs.writeFileSync(file, 'WEBVTT\nNOTE\nName: Old\nCreated: 2026-01-01\n\n')
    renameSession(file, 'Tavern\n00:00 --> 00:01\nfake line')
    const text = fs.readFileSync(file, 'utf-8')
    expect(text).not.toContain('\n00:00 --> 00:01')
    expect(text.split('\n').filter((line) => line.includes('-->'))).toHaveLength(0)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
