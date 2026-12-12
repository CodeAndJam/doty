/**
 * Read-only queries over Doty's sessions folder — the part an outside agent
 * (the transcript CLI, the MCP server) needs. No Electron, no database: the
 * sessions directory is the record, exactly as on disk.
 *
 * JSON shapes are version 1: consumers ignore unknown fields, and
 * incompatible changes bump the version. Search ranking follows the tier
 * shape Hex proved (exact stem, prefix, edit distance, phonetic key) with
 * the stemmer and flood guards re-tuned for Portuguese (see
 * docs/specs/hex-lessons.md).
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const QUERY_VERSION = 1

const CUE_HEADER = /^\d+:\d+:\d+\.\d+\s+-->/
const VOICE_SPAN = /^<v(?:\.[^ >]+)*\s+([^>]+)>([\s\S]*)<\/v>$/

export function parseTimestamp(text) {
  const m = /^(\d+):(\d+):(\d+)\.(\d+)$/.exec(text.trim())
  if (!m) return 0
  return Number(m[1]) * 3600000 + Number(m[2]) * 60000 + Number(m[3]) * 1000 + Number(m[4])
}

export function formatTimestamp(ms, separator = '.') {
  const total = Math.max(0, Math.round(ms))
  const h = String(Math.floor(total / 3600000)).padStart(2, '0')
  const m = String(Math.floor((total % 3600000) / 60000)).padStart(2, '0')
  const s = String(Math.floor((total % 60000) / 1000)).padStart(2, '0')
  const millis = String(total % 1000).padStart(3, '0')
  return `${h}:${m}:${s}${separator}${millis}`
}

/** `mm:ss` offset for display; minutes may exceed 59. */
export function formatOffset(ms) {
  const total = Math.max(0, Math.round(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export function parseVtt(content) {
  const cues = []
  const lines = content.split('\n')
  let i = 0
  while (i < lines.length && !CUE_HEADER.test(lines[i])) i++
  while (i < lines.length) {
    const line = lines[i]
    if (!CUE_HEADER.test(line)) {
      i++
      continue
    }
    const [start, end] = line.split('-->').map((s) => s.trim())
    const textLines = []
    i++
    while (i < lines.length && lines[i].trim() !== '') {
      textLines.push(lines[i])
      i++
    }
    const raw = textLines.join('\n').trim()
    const span = VOICE_SPAN.exec(raw)
    cues.push({
      startMs: parseTimestamp(start),
      endMs: parseTimestamp(end),
      text: span ? span[2] : raw,
      ...(span ? { speaker: span[1].trim() } : {}),
    })
  }
  return cues
}

/** Fold accents and case so `ação` and `acao` are the same word to search. */
export function foldWord(word) {
  return word.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

const STEM_SUFFIXES = [
  'ando', 'endo', 'indo', 'aria', 'ario', 'arias', 'arios', 'aram', 'eram', 'iram', 'asse', 'esse', 'isse',
  'amos', 'aste', 'arei', 'ado', 'ada', 'ados', 'adas', 'ido', 'ida', 'idos', 'idas', 'ava', 'avas', 'ais',
  'ou', 'ei', 'eu', 'ar', 'er', 'ir',
]

/**
 * A deliberately small Portuguese stemmer: strip a verb ending, then a
 * plural, keeping at least three letters. `falando`/`falou`/`falar` → `fal`,
 * `dragões`/`dragão` → `dragao`, `casas`/`casa` → `casa`.
 */
export function stemWord(word) {
  let stem = foldWord(word)
  // Irregular plurals first: dragões → dragão, pães → pão.
  if (stem.endsWith('oes') || stem.endsWith('aes')) stem = `${stem.slice(0, -3)}ao`
  for (const suffix of STEM_SUFFIXES) {
    if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) {
      stem = stem.slice(0, -suffix.length)
      break
    }
  }
  if (stem.endsWith('es') && stem.length > 4) stem = stem.slice(0, -2)
  else if (stem.endsWith('s') && stem.length > 3) stem = stem.slice(0, -1)
  return stem
}

/**
 * A coarse phonetic skeleton for the sound-alike tier: consonants only, with
 * the digraph and letter equivalences Portuguese spelling hides (`caza` and
 * `casa` share a key, as a tired transcript deserves).
 */
export function phoneticKey(word) {
  const folded = foldWord(word).replace(/ph/g, 'f').replace(/ch/g, 'x').replace(/lh/g, 'l').replace(/nh/g, 'n')
  let key = ''
  for (let i = 0; i < folded.length; i++) {
    const ch = folded[i]
    if (i > 0 && 'aeiou'.includes(ch)) continue
    let mapped = ch
    if (ch === 'c') mapped = 'ei'.includes(folded[i + 1] ?? '') ? 's' : 'k'
    else if (ch === 'g') mapped = 'ei'.includes(folded[i + 1] ?? '') ? 'j' : 'g'
    else if (ch === 'z' || ch === 'x' || ch === 'y') mapped = ch === 'y' ? 'i' : 's'
    else if (ch === 'h') continue
    if (mapped !== key[key.length - 1]) key += mapped
  }
  return key
}

export function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

export function tokenize(text) {
  return (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? []).map((raw) => ({
    raw,
    stem: stemWord(raw),
    phon: phoneticKey(raw),
  }))
}

export function parseQuery(query) {
  const phrases = []
  const rest = query.replace(/"([^"]+)"/g, (_m, phrase) => {
    const stems = tokenize(phrase).map((w) => w.stem)
    if (stems.length) phrases.push(stems)
    return ' '
  })
  const terms = tokenize(rest).map((w) => ({ raw: w.raw, stem: w.stem }))
  return { terms, phrases }
}

function idf(df, total) {
  return Math.log(1 + (total - df + 0.5) / (df + 0.5))
}

/**
 * Rank cues against a query. Exact stems always outrank fallbacks for the
 * same term; fallbacks (prefix, then spelling, then sound) are what a
 * garbled transcript needs. Spelling fallbacks are flood-guarded the way
 * Hex guards them: not when the term already has exact matches in three or
 * more cues, and never through a word found in a large share of cues.
 */
export function searchCues(docs, query, limit = 10) {
  const { terms, phrases } = parseQuery(query)
  if (!terms.length && !phrases.length) return []
  const prepared = docs.map((doc) => ({ ...doc, words: tokenize(doc.text) }))
  const total = prepared.length
  const df = new Map()
  for (const doc of prepared) {
    for (const stem of new Set(doc.words.map((w) => w.stem))) df.set(stem, (df.get(stem) ?? 0) + 1)
  }
  const commonCeiling = Math.max(5, Math.ceil(total * 0.005))

  const bestTier = (doc, term) => {
    const exact = doc.words.filter((w) => w.stem === term.stem)
    if (exact.length) return { tier: 1, matched: exact, idfStem: term.stem }
    if (term.stem.length >= 3) {
      const prefix = doc.words.filter((w) => w.stem.startsWith(term.stem))
      if (prefix.length) return { tier: 0.5, matched: prefix, idfStem: prefix[0].stem }
    }
    if ((df.get(term.stem) ?? 0) >= 3) return null
    let best = null
    for (const w of doc.words) {
      if ((df.get(w.stem) ?? 0) > commonCeiling) continue
      const dist = editDistance(w.stem, term.stem)
      const tier = dist <= 2 ? 0.35 : w.phon === phoneticKey(term.raw) && w.phon.length >= 2 ? 0.2 : 0
      if (tier > 0 && (!best || tier > best.tier)) best = { tier, matched: [w], idfStem: w.stem }
    }
    return best
  }

  const phraseIn = (doc, stems) => {
    for (let i = 0; i + stems.length <= doc.words.length; i++) {
      if (stems.every((s, j) => doc.words[i + j].stem === s)) return doc.words.slice(i, i + stems.length)
    }
    return null
  }

  const hits = []
  for (const doc of prepared) {
    const matchedWords = new Set()
    let score = 0
    let ok = true
    for (const phrase of phrases) {
      const found = phraseIn(doc, phrase)
      if (!found) {
        ok = false
        break
      }
      found.forEach((w) => matchedWords.add(w.raw))
      score += phrase.reduce((sum, s) => sum + idf(df.get(s) ?? 0, total), 0)
    }
    if (!ok) continue
    const matched = []
    for (const term of terms) {
      const best = bestTier(doc, term)
      if (!best) continue
      matched.push(term.raw)
      best.matched.forEach((w) => matchedWords.add(w.raw))
      const tf = best.matched.length
      score += best.tier * idf(df.get(best.idfStem) ?? 0, total) * (tf / (tf + 1 + doc.words.length / 50))
    }
    if (score <= 0) continue
    hits.push({
      sessionId: doc.sessionId,
      sessionName: doc.sessionName,
      cueIndex: doc.cueIndex,
      startMs: doc.startMs,
      endMs: doc.endMs,
      ...(doc.speaker ? { speaker: doc.speaker } : {}),
      text: doc.text,
      snippet: doc.text.replace(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu, (raw) =>
        matchedWords.has(raw) ? `**${raw}**` : raw,
      ),
      score: Math.round(score * 1000) / 1000,
      matched,
    })
  }
  hits.sort((a, b) => b.score - a.score || b.startMs - a.startMs)
  return hits.slice(0, limit)
}

/** Hex-style offsets: `1:30`, `90`, `90s`, `1.5m`, or an explicit `1500ms`. */
export function parseOffset(value) {
  const text = String(value).trim()
  if (/^\d+ms$/.test(text)) return Number(text.slice(0, -2))
  if (/^\d+(\.\d+)?s$/.test(text)) return Math.round(Number(text.slice(0, -1)) * 1000)
  if (/^\d+(\.\d+)?m$/.test(text)) return Math.round(Number(text.slice(0, -1)) * 60000)
  const parts = text.split(':')
  if (parts.length > 1) {
    if (!parts.every((p, i) => /^\d+$/.test(p))) throw new Error(`invalid offset: ${value}`)
    const nums = parts.map(Number)
    const seconds = nums[nums.length - 1]
    if (seconds >= 60 || (nums.length === 3 && nums[1] >= 60)) throw new Error(`invalid offset: ${value}`)
    return nums.reduce((sum, n) => sum * 60 + n, 0) * 1000
  }
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000)
  throw new Error(`invalid offset: ${value}`)
}

/** `3d`, `36h`, `90m`, `2w`, `today`, `yesterday`, ISO dates, or unix ms. */
export function parseSince(value, now = new Date()) {
  const text = String(value).trim()
  const relative = /^(\d+)(d|h|m|w)$/.exec(text)
  if (relative) {
    const unit = { d: 86400000, h: 3600000, m: 60000, w: 604800000 }[relative[2]]
    return now.getTime() - Number(relative[1]) * unit
  }
  if (text === 'now') return now.getTime()
  if (text === 'today' || text === 'yesterday') {
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    return midnight.getTime() - (text === 'yesterday' ? 86400000 : 0)
  }
  if (/^\d+$/.test(text)) return text.length === 10 ? Number(text) * 1000 : Number(text)
  const parsed = Date.parse(text)
  if (Number.isNaN(parsed)) throw new Error(`invalid time: ${value}`)
  return parsed
}

function sessionIdFor(file) {
  return basename(file) === 'transcript.vtt' ? basename(dirname(file)) : basename(file, '.vtt')
}

function readNoteMeta(file) {
  let head = ''
  try {
    head = fs.readFileSync(file, 'utf-8').slice(0, 500)
  } catch {
    return { name: sessionIdFor(file), created: '' }
  }
  return {
    name: /^Name: (.+)$/m.exec(head)?.[1] ?? sessionIdFor(file),
    created: /^Created: (.+)$/m.exec(head)?.[1] ?? '',
  }
}

/** Every session in the folder, directory form and legacy flat form, newest first. */
export function listSessions(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.vtt')) files.push(join(dir, entry.name))
    else if (entry.isDirectory()) {
      const candidate = join(dir, entry.name, 'transcript.vtt')
      if (fs.existsSync(candidate)) files.push(candidate)
    }
  }
  const sessions = files.map((file) => {
    let manifest = null
    try {
      manifest = JSON.parse(fs.readFileSync(join(dirname(file), 'manifest.json'), 'utf-8'))
    } catch {
      manifest = null
    }
    const meta = manifest?.name ? manifest : readNoteMeta(file)
    return {
      id: manifest?.id ?? sessionIdFor(file),
      name: meta.name,
      created: manifest?.created ?? meta.created,
      file,
      hasPrevious: fs.existsSync(join(dirname(file), 'previous', basename(file))),
    }
  })
  sessions.sort((a, b) => String(b.created).localeCompare(String(a.created)) || b.id.localeCompare(a.id))
  return sessions
}

export function loadSessionCues(session) {
  try {
    return parseVtt(fs.readFileSync(session.file, 'utf-8'))
  } catch {
    return []
  }
}

/** Exact id, unique prefix of at least six characters, or `latest`. */
export function findSession(sessions, wanted) {
  if (wanted === 'latest') {
    if (!sessions.length) throw new Error('no sessions found')
    return sessions[0]
  }
  const exact = sessions.find((s) => s.id === wanted)
  if (exact) return exact
  if (wanted.length >= 6) {
    const prefixed = sessions.filter((s) => s.id.startsWith(wanted))
    if (prefixed.length === 1) return prefixed[0]
    if (prefixed.length > 1) throw new Error(`ambiguous session prefix: ${wanted}`)
  }
  throw new Error(`session not found: ${wanted}`)
}

/** Cues overlapping [fromMs, toMs], included whole like Hex's range reads. */
export function cuesInRange(cues, fromMs, toMs) {
  const from = fromMs ?? 0
  const to = toMs ?? Number.POSITIVE_INFINITY
  return cues.filter((c) => c.endMs > from && c.startMs < to)
}

/** Where sessions live: `--dir`, env, the app's configured folder, then the default home. */
export function resolveSessionsDir({ dir, env = process.env, home = homedir() } = {}) {
  if (dir) return dir
  if (env.DOTY_SESSIONS_DIR) return env.DOTY_SESSIONS_DIR
  const configCandidates = [
    join(home, '.doty', 'electron', 'config.json'),
    join(home, 'Library', 'Application Support', 'Doty', 'config.json'),
    join(home, '.config', 'doty', 'config.json'),
  ]
  for (const candidate of configCandidates) {
    try {
      const folder = JSON.parse(fs.readFileSync(candidate, 'utf-8')).transcriptFolder
      if (typeof folder === 'string' && folder) return folder
    } catch {
      /* try the next candidate */
    }
  }
  const profile = (env.DOTY_PROFILE ?? '').trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return profile ? join(home, '.doty', 'profiles', profile, 'sessions') : join(home, '.doty', 'sessions')
}

function escapeVttText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function safeSpeaker(speaker) {
  return speaker.replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim() || 'Speaker'
}

export function renderMarkdown(session, cues, range) {
  const lines = [`# ${session.name}`, '']
  if (session.created) lines.push(`- Created: ${session.created}`)
  if (range) lines.push(`- Range: ${formatOffset(range.fromMs)}–${formatOffset(range.toMs ?? 0)}`)
  lines.push('')
  for (const cue of cues) {
    lines.push(`[${formatOffset(cue.startMs)}] ${cue.speaker ? `${cue.speaker}: ` : ''}${cue.text}`)
  }
  return `${lines.join('\n')}\n`
}

export function renderSrt(cues) {
  return cues
    .map((cue, i) => {
      const text = cue.text.split('\n').filter((l) => l.trim() && l.trim() !== '-->').join(' ')
      return `${i + 1}\n${formatTimestamp(cue.startMs, ',')} --> ${formatTimestamp(cue.endMs, ',')}\n${cue.speaker ? `${cue.speaker}: ` : ''}${text}\n`
    })
    .join('\n')
}

export function renderVtt(cues) {
  const body = cues
    .map((cue) => {
      const text = cue.text.split('\n').filter((l) => l.trim() && l.trim() !== '-->').join(' ')
      const voiced = cue.speaker ? `<v ${safeSpeaker(cue.speaker)}>${escapeVttText(text)}</v>` : escapeVttText(text)
      return `${formatTimestamp(cue.startMs)} --> ${formatTimestamp(cue.endMs)}\n${voiced}\n`
    })
    .join('\n')
  return `WEBVTT\n\n${body}`
}

/** Swap a transcript with its `previous/` copy. CLI-only: the MCP server never writes. */
export function restorePrevious(file) {
  const previous = join(dirname(file), 'previous', basename(file))
  if (!fs.existsSync(previous) || !fs.existsSync(file)) return false
  const tmp = `${file}.restore-tmp`
  fs.copyFileSync(file, tmp)
  fs.copyFileSync(previous, file)
  fs.copyFileSync(tmp, previous)
  fs.unlinkSync(tmp)
  return true
}
