#!/usr/bin/env node
/**
 * Read-only MCP server over Doty's sessions folder, for agents. Stdio
 * JSON-RPC, no dependencies: `list_sessions`, `search_transcripts`,
 * `get_transcript`, and one `doty-session://<id>` Markdown resource per
 * session. It never writes — restoring a previous transcript is the CLI's
 * job (`pnpm transcripts restore <id>`).
 *
 *   { "mcpServers": { "doty": { "command": "node", "args": ["tools/doty-mcp.mjs"] } } }
 *
 * Sessions resolve from --dir, DOTY_SESSIONS_DIR, the app's
 * transcriptFolder setting, then ~/.doty/sessions.
 */
import { createInterface } from 'node:readline'
import {
  cuesInRange,
  findSession,
  listSessions,
  loadSessionCues,
  parseSince,
  renderMarkdown,
  resolveSessionsDir,
  searchCues,
} from './transcript-query.mjs'

const dirFlag = process.argv.includes('--dir') ? process.argv[process.argv.indexOf('--dir') + 1] : undefined
const dir = resolveSessionsDir({ dir: dirFlag })

const TOOLS = [
  {
    name: 'list_sessions',
    description: 'Sessions newest first. Filter by --since-style time (ISO, unix ms, 3d, today).',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'search_transcripts',
    description: 'Ranked, fuzzy search over every session transcript. Quoted phrases require exact consecutive stems.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_transcript',
    description: 'One session\'s cues (id, unique prefix of 6+, or "latest"), optionally only those overlapping [fromMs, toMs].',
    inputSchema: {
      type: 'object',
      properties: {
        session: { type: 'string' },
        fromMs: { type: 'number' },
        toMs: { type: 'number' },
      },
      required: ['session'],
    },
  },
]

function textResult(value, isError = false) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) }
}

function callTool(name, args = {}) {
  const sessions = listSessions(dir)
  if (name === 'list_sessions') {
    let filtered = sessions
    if (args.since !== undefined) {
      const sinceMs = parseSince(String(args.since))
      filtered = sessions.filter((s) => {
        const created = Date.parse(s.created)
        return Number.isNaN(created) || created >= sinceMs
      })
    }
    const max = Math.min(Math.max(Math.floor(args.limit ?? 20) || 20, 1), 200)
    return textResult({
      version: 1,
      sessions: filtered
        .slice(0, max)
        .map((s) => ({ id: s.id, name: s.name, created: s.created, hasPrevious: s.hasPrevious })),
      truncated: filtered.length > max,
    })
  }
  if (name === 'search_transcripts') {
    if (!args.query) throw new Error('query is required')
    const docs = []
    for (const session of sessions) {
      loadSessionCues(session).forEach((cue, cueIndex) => {
        docs.push({ ...cue, sessionId: session.id, sessionName: session.name, cueIndex })
      })
    }
    const max = Math.min(Math.max(Math.floor(args.limit ?? 10) || 10, 1), 50)
    return textResult({ version: 1, query: args.query, hits: searchCues(docs, String(args.query), max) })
  }
  if (name === 'get_transcript') {
    if (!args.session) throw new Error('session is required')
    const session = findSession(sessions, String(args.session))
    const cues = cuesInRange(loadSessionCues(session), args.fromMs, args.toMs)
    return textResult({
      version: 1,
      session: { id: session.id, name: session.name, created: session.created },
      entries: cues,
    })
  }
  throw Object.assign(new Error(`unknown tool: ${name}`), { rpcCode: -32602 })
}

function handle(message) {
  const { id, method, params } = message
  const reply = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  const replyError = (code, text) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: text } })}\n`)
  if (id === undefined || id === null) return // notification
  try {
    if (method === 'initialize') {
      reply({
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'doty-transcripts', version: '1.0.0' },
      })
    } else if (method === 'ping') {
      reply({})
    } else if (method === 'tools/list') {
      reply({ tools: TOOLS })
    } else if (method === 'tools/call') {
      try {
        reply(callTool(params?.name, params?.arguments ?? {}))
      } catch (e) {
        if (e.rpcCode) replyError(e.rpcCode, e.message)
        else reply(textResult(e.message, true))
      }
    } else if (method === 'resources/list') {
      reply({
        resources: listSessions(dir).map((s) => ({
          uri: `doty-session://${s.id}`,
          name: s.name,
          mimeType: 'text/markdown',
        })),
      })
    } else if (method === 'resources/read') {
      const uri = String(params?.uri ?? '')
      const wanted = uri.replace(/^doty-session:\/\//, '')
      const session = findSession(listSessions(dir), wanted)
      reply({
        contents: [
          { uri, mimeType: 'text/markdown', text: renderMarkdown(session, loadSessionCues(session), null) },
        ],
      })
    } else {
      replyError(-32601, `method not found: ${method}`)
    }
  } catch (e) {
    replyError(-32603, e.message)
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  handle(message)
})
lines.on('close', () => process.exit(0))
