#!/usr/bin/env node
/**
 * Read-only transcript queries over Doty's sessions folder, for agents and
 * scripts. Reads create nothing and need no running Doty; `restore` is the
 * one write (it swaps a transcript with its `previous/` copy).
 *
 *   node tools/doty-cli.mjs list [--since 3d] [--limit 20] [--json] [--dir PATH]
 *   node tools/doty-cli.mjs show <id|latest> [--from 1:30] [--to 90s] [--json|--md|--srt|--vtt]
 *   node tools/doty-cli.mjs search <words...> [--limit 10] [--json]
 *   node tools/doty-cli.mjs restore <id>
 *
 * Sessions resolve from --dir, DOTY_SESSIONS_DIR, the app's transcriptFolder
 * setting, then ~/.doty/sessions. JSON is version 1 on stdout; errors go to
 * stderr with a nonzero exit (1 not found, 2 usage).
 */
import {
  QUERY_VERSION,
  cuesInRange,
  findSession,
  formatOffset,
  listSessions,
  loadSessionCues,
  parseOffset,
  parseSince,
  renderMarkdown,
  renderSrt,
  renderVtt,
  resolveSessionsDir,
  restorePrevious,
  searchCues,
} from './transcript-query.mjs'

const HELP = `usage:
  doty-cli list [--since <time>] [--limit <n>] [--json] [--dir <path>]
  doty-cli show <id|latest> [--from <offset>] [--to <offset>] [--json|--md|--srt|--vtt]
  doty-cli search <words...> [--limit <n>] [--json]
  doty-cli restore <id>`

function fail(message, code = 1) {
  console.error(`error: ${message}`)
  process.exit(code)
}

function parseArgs(argv) {
  const args = { flags: {}, positional: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      args.positional.push(arg)
      continue
    }
    const key = arg.slice(2)
    if (['json', 'md', 'srt', 'vtt'].includes(key)) args.flags[key] = true
    else {
      const value = argv[++i]
      if (value === undefined) fail(`--${key} needs a value`, 2)
      args.flags[key] = value
    }
  }
  return args
}

const [, , command, ...rest] = process.argv
if (!command || command === '--help' || command === '-h') {
  console.log(HELP)
  process.exit(command ? 0 : 2)
}

const { flags, positional } = parseArgs(rest)
const dir = resolveSessionsDir({ dir: flags.dir })
const json = Boolean(flags.json)
const sessions = listSessions(dir)

function limit(flag, fallback, max) {
  const n = flag === undefined ? fallback : Number(flag)
  if (!Number.isFinite(n) || n < 1) fail(`invalid --limit: ${flag}`, 2)
  return Math.min(Math.floor(n), max)
}

if (command === 'list') {
  let filtered = sessions
  if (flags.since !== undefined) {
    let sinceMs
    try {
      sinceMs = parseSince(flags.since)
    } catch (e) {
      fail(e.message, 2)
    }
    filtered = sessions.filter((s) => {
      const created = Date.parse(s.created)
      return Number.isNaN(created) || created >= sinceMs
    })
  }
  const max = limit(flags.limit, 20, 200)
  const page = filtered.slice(0, max)
  const enriched = page.map((s) => {
    const cues = loadSessionCues(s)
    return { ...s, cueCount: cues.length, durationMs: cues[cues.length - 1]?.endMs ?? 0 }
  })
  if (json) {
    console.log(JSON.stringify({ version: QUERY_VERSION, sessions: enriched, truncated: filtered.length > max }, null, 2))
  } else {
    for (const s of enriched) console.log(`${s.created || '----------'}  ${s.name}  (${s.id})`)
  }
} else if (command === 'show') {
  const wanted = positional[0]
  if (!wanted) fail('show needs a session id (or latest)', 2)
  const formats = ['json', 'md', 'srt', 'vtt'].filter((f) => flags[f])
  if (formats.length > 1) fail('--json, --md, --srt and --vtt are mutually exclusive', 2)
  let session
  try {
    session = findSession(sessions, wanted)
  } catch (e) {
    fail(e.message)
  }
  let fromMs
  let toMs
  try {
    fromMs = flags.from !== undefined ? parseOffset(flags.from) : undefined
    toMs = flags.to !== undefined ? parseOffset(flags.to) : undefined
  } catch (e) {
    fail(e.message, 2)
  }
  if (fromMs !== undefined && toMs !== undefined && fromMs >= toMs) fail('--from must be before --to', 2)
  const cues = cuesInRange(loadSessionCues(session), fromMs, toMs)
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          version: QUERY_VERSION,
          session: { id: session.id, name: session.name, created: session.created },
          ...(fromMs !== undefined || toMs !== undefined ? { range: { fromMs: fromMs ?? 0, toMs: toMs ?? null } } : {}),
          entries: cues,
        },
        null,
        2,
      ),
    )
  } else if (flags.srt) {
    process.stdout.write(renderSrt(cues))
  } else if (flags.vtt) {
    process.stdout.write(renderVtt(cues))
  } else {
    const range = fromMs !== undefined || toMs !== undefined ? { fromMs: fromMs ?? 0, toMs } : null
    process.stdout.write(renderMarkdown(session, cues, range))
  }
} else if (command === 'search') {
  const query = positional.join(' ').trim()
  if (!query) fail('search needs a query', 2)
  const docs = []
  for (const session of sessions) {
    loadSessionCues(session).forEach((cue, cueIndex) => {
      docs.push({ ...cue, sessionId: session.id, sessionName: session.name, cueIndex })
    })
  }
  const hits = searchCues(docs, query, limit(flags.limit, 10, 50))
  if (json) {
    console.log(JSON.stringify({ version: QUERY_VERSION, query, hits }, null, 2))
  } else {
    for (const hit of hits) {
      const who = hit.speaker ? `${hit.speaker}: ` : ''
      console.log(`${hit.sessionName} [${formatOffset(hit.startMs)}] ${who}${hit.snippet}`)
    }
  }
} else if (command === 'restore') {
  const wanted = positional[0]
  if (!wanted) fail('restore needs a session id (or latest)', 2)
  let session
  try {
    session = findSession(sessions, wanted)
  } catch (e) {
    fail(e.message)
  }
  if (!restorePrevious(session.file)) fail(`no previous transcript for ${session.id}`)
  if (json) console.log(JSON.stringify({ version: QUERY_VERSION, id: session.id, restored: true }, null, 2))
  else console.log(`Restored the previous transcript of ${session.id} (run again to swap back)`)
} else {
  console.error(HELP)
  fail(`unknown command: ${command}`, 2)
}
