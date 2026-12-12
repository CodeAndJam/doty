import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import tls from 'node:tls'
import { withDownloadLock } from './download-lock'

/**
 * Open one download request, directly or through the proxy `resolveProxy`
 * picks for it. Plain http goes to the proxy in absolute-URI form; https
 * tunnels through CONNECT and the request then rides the TLS socket.
 * `track` owns error/timeout/abort bookkeeping for real requests;
 * `setActive` registers the CONNECT request so an abort can stop it too.
 */
function openRequest(
  u: string,
  headers: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
  onResponse: (res: http.IncomingMessage) => void,
  track: (req: http.ClientRequest) => void,
  fail: (err: Error) => void,
  setActive: (req: http.ClientRequest) => void,
): void {
  const proxy = resolveProxy(u, env)
  if (!proxy) {
    track(u.startsWith('https') ? https.get(u, { headers }, onResponse) : http.get(u, { headers }, onResponse))
    return
  }
  const target = new URL(u)
  const via = new URL(proxy)
  const auth = via.username
    ? {
        'Proxy-Authorization': `Basic ${Buffer.from(
          `${decodeURIComponent(via.username)}:${decodeURIComponent(via.password)}`,
        ).toString('base64')}`,
      }
    : {}
  if (target.protocol === 'http:') {
    track(
      http.get(
        { hostname: via.hostname, port: via.port || 80, path: u, headers: { ...headers, host: target.host, ...auth } },
        onResponse,
      ),
    )
    return
  }
  const authority = `${target.hostname}:${target.port || 443}`
  const prone = http.request({
    hostname: via.hostname,
    port: via.port || 80,
    method: 'CONNECT',
    path: authority,
    headers: { host: authority, ...auth },
  })
  setActive(prone)
  prone.on('error', fail)
  prone.on('response', (res) => fail(new Error(`Proxy ${via.host} refused CONNECT (${res.statusCode})`)))
  prone.on('connect', (_req, socket, head) => {
    if (head?.length) socket.unshift(head)
    const tlsSocket = tls.connect({ socket, servername: target.hostname })
    tlsSocket.once('error', fail)
    tlsSocket.once('secureConnect', () => {
      track(https.get(u, { headers, createConnection: () => tlsSocket }, onResponse))
    })
  })
  prone.end()
}

/** Plain http is only for a local test server; a model must not travel cleartext. */
function allowedUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

export interface DownloadOptions {
  /** Abort the transfer. The `.part` file is kept so the next attempt can resume. */
  signal?: AbortSignal
  /** Environment the proxy variables are read from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
}

/**
 * The proxy a download should use, or null for a direct connection. Reads
 * `https_proxy`/`HTTPS_PROXY` (by target scheme), then `all_proxy`/`ALL_PROXY`,
 * honouring `NO_PROXY` (exact host, `.suffix`, `host:port`, or `*`). Only
 * http(s) proxy URLs are usable — there is no SOCKS driver in the stdlib, and
 * an unusable value means direct, never a failed download.
 */
/** Whether `NO_PROXY` exempts this target: `*`, exact host, `.suffix`, or `host:port`. */
function isNoProxied(url: URL, env: NodeJS.ProcessEnv): boolean {
  const host = url.hostname.toLowerCase()
  for (const rawEntry of (env.NO_PROXY ?? env.no_proxy ?? '').split(',')) {
    const entry = rawEntry.trim().toLowerCase()
    if (!entry) continue
    if (entry === '*') return true
    const portAt = entry.lastIndexOf(':')
    const entryPort = portAt > 0 && /^\d+$/.test(entry.slice(portAt + 1)) ? entry.slice(portAt + 1) : null
    const entryHost = (entryPort ? entry.slice(0, portAt) : entry).replace(/^\./, '')
    if (entryPort && url.port !== entryPort) continue
    if (host === entryHost || host.endsWith(`.${entryHost}`)) return true
  }
  return false
}

export function resolveProxy(target: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let url: URL
  try {
    url = new URL(target)
  } catch {
    return null
  }
  if (isNoProxied(url, env)) return null
  const raw =
    (url.protocol === 'https:' ? (env.https_proxy ?? env.HTTPS_PROXY) : (env.http_proxy ?? env.HTTP_PROXY)) ??
    env.all_proxy ??
    env.ALL_PROXY
  if (!raw) return null
  try {
    const proxy = new URL(raw)
    return proxy.protocol === 'http:' || proxy.protocol === 'https:' ? raw : null
  } catch {
    return null
  }
}

/**
 * Download a file from a URL with progress reporting. Follows up to 10 redirects.
 * Writes to `<dest>.part` and renames on success so an interrupted download never
 * leaves a truncated file that looks installed. A kept `.part` is resumed with an
 * HTTP Range request on the next attempt.
 *
 * Holds `<dest>.lock` for the duration, and returns without transferring when a
 * file another instance finished is already there. Callers decide whether an
 * existing file is ready; this only serialises writers of the same path.
 */
export function downloadFile(
  url: string,
  destPath: string,
  onProgress?: (percent: number, downloadedMB: number, totalMB: number) => void,
  options: DownloadOptions = {},
): Promise<void> {
  // Two profiles can fetch the same model at once. One writer per file; the
  // loser skips a file the winner already finished.
  return withDownloadLock(destPath, options.signal, () => transfer(url, destPath, onProgress, options))
}

function transfer(
  url: string,
  destPath: string,
  onProgress?: (percent: number, downloadedMB: number, totalMB: number) => void,
  options: DownloadOptions = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(join(destPath, '..'), { recursive: true })
    const tmpPath = `${destPath}.part`
    let file: fs.WriteStream | null = null
    let activeReq: http.ClientRequest | null = null
    let settled = false
    let redirectCount = 0
    let restarted = false

    const cleanup = (keepPartial: boolean) => {
      if (!keepPartial) {
        file?.destroy()
        try {
          fs.unlinkSync(tmpPath)
        } catch {
          /* already gone */
        }
      }
    }

    const fail = (err: Error, keepPartial = true) => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', onAbort)
      if (file && keepPartial) {
        // Flush buffered bytes before rejecting so the next attempt can resume.
        try {
          file.end(() => reject(err))
        } catch {
          reject(err)
        }
        return
      }
      cleanup(keepPartial)
      reject(err)
    }

    const succeed = () => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', onAbort)
      resolve()
    }

    const onAbort = () => {
      // Stop the socket first, then flush the bytes already received.
      activeReq?.destroy()
      fail(new Error('Download cancelled'), true)
    }

    if (options.signal?.aborted) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    let existingBytes = (() => {
      try {
        return fs.statSync(tmpPath).size
      } catch {
        return 0
      }
    })()

    const get = (u: string) => {
      if (settled) return
      if (!allowedUrl(u)) return fail(new Error(`Refusing ${u}: downloads must be https`), false)
      if (redirectCount++ > 10) return fail(new Error('Too many redirects'), false)
      const headers = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : undefined
      const onResponse = (res: http.IncomingMessage) => {
        if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 || res.statusCode === 307) {
          res.resume()
          return get(res.headers.location!)
        }
        if (res.statusCode === 416 && existingBytes > 0 && !restarted) {
          // The partial file is at least as large as the remote object — start clean.
          restarted = true
          res.resume()
          fs.rmSync(tmpPath, { force: true })
          existingBytes = 0
          return get(u)
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume()
          return fail(new Error(`HTTP ${res.statusCode} for ${u}`), false)
        }

        const resuming = res.statusCode === 206 && existingBytes > 0
        if (resuming) {
          const start = /bytes (\d+)-/.exec(String(res.headers['content-range'] ?? ''))
          const startByte = start ? parseInt(start[1], 10) : existingBytes
          if (startByte !== existingBytes) {
            // A server that honours Range from the wrong offset would corrupt
            // the file; restart from zero instead.
            res.resume()
            if (restarted) return fail(new Error('Server returned an unexpected range'), false)
            restarted = true
            fs.rmSync(tmpPath, { force: true })
            existingBytes = 0
            return get(u)
          }
        }
        file = fs.createWriteStream(tmpPath, { flags: resuming ? 'a' : 'w' })
        file.on('error', (e) => fail(e, true))

        let downloaded = resuming ? existingBytes : 0
        let total = 0
        if (resuming) {
          const range = /bytes (\d+)-\d+\/(\d+)/.exec(String(res.headers['content-range'] ?? ''))
          const remaining = parseInt(String(res.headers['content-length'] ?? '0'), 10)
          total = range ? parseInt(range[2], 10) : downloaded + remaining
        } else {
          total = parseInt(String(res.headers['content-length'] ?? '0'), 10)
        }

        if (total > 0 && onProgress) {
          onProgress(
            Math.round((downloaded / total) * 100),
            Math.round(downloaded / 1024 / 1024),
            Math.round(total / 1024 / 1024),
          )
        }

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length
          // A slow disk must slow the socket, not grow an unbounded buffer.
          if (file && !file.write(chunk)) {
            res.pause()
            file.once('drain', () => res.resume())
          }
          if (total > 0 && onProgress) {
            onProgress(
              Math.round((downloaded / total) * 100),
              Math.round(downloaded / 1024 / 1024),
              Math.round(total / 1024 / 1024),
            )
          }
        })

        res.on('end', () => {
          // A clean FIN with a short body still yields 'end'. Never promote an
          // incomplete file to a "ready" model.
          if (!res.complete || (total > 0 && downloaded < total)) {
            return fail(new Error(`Incomplete download (${downloaded}/${total || '?'} bytes)`), true)
          }
          file?.close(() => {
            try {
              fs.renameSync(tmpPath, destPath)
              succeed()
            } catch (e) {
              fail(e as Error, true)
            }
          })
        })
        res.on('error', (e: Error) => fail(e, true))
      }

      // Fail stalled sockets so a dead transfer cannot block every retry for the session.
      const track = (req: http.ClientRequest) => {
        req.on('error', (e: Error) => fail(e, true))
        req.setTimeout(30_000, () => req.destroy(new Error('Download stalled')))
        activeReq = req
      }
      openRequest(
        u,
        headers,
        options.env ?? process.env,
        onResponse,
        track,
        (e) => fail(e, true),
        (req) => {
          activeReq = req
        },
      )
    }
    get(url)
  })
}
