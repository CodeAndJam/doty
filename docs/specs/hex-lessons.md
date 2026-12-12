# Hex lessons, implemented without Hex

Lessons taken from Hex (github.com/anomalyco/hex), a local Rust dictation app.
Hex itself is **not** embedded, spawned, or depended on: its embedded
transcription helper is not yet packaged for third parties, cancelling an
in-flight embedded transcription kills the helper, and its live `/streams`
route exists only on the running desktop app with a one-stream limit. Doty
keeps transcribe-cpp, its own workers, and its IPC contract. What transfers
is behaviour, in six pieces.

## 1. One speech-model owner; bounded queues everywhere

Hex has one engine thread owning the loaded model. Doty loaded the same GGUF
twice when Discord capture was on (the mic lane's worker plus a second worker
in `discord-capture.ts`), doubling resident weights for the same table in the
same room.

- Discord utterances now decode through `transcribeBatch()` in `asr.ts`, the
  mic lane's worker. The worker decodes a batch on its own short-lived
  session (`model.createSession()` per batch), so a batch never disturbs a
  live stream on the shared session.
- The batch queue is bounded: at most 4 in flight, excess resolves `null`
  (dropped, reported to the DM) instead of growing. The reviewer's
  alternative — a priority queue in the worker — was rejected: the worker's
  existing FIFO pipeline already serialises, and a batch decode is tens of
  milliseconds against 500 ms feed chunks.
- The ranker already keeps one waiting job per question and fails superseded
  callers (`ranker.ts`); a rapid-fire test pins that bound under churn, and
  the SFX path's heuristic fallback on a superseded answer already existed
  (shortlist kept, `.catch` in the renderer, `[]` from main).

## 2. A session is a directory with a manifest and a previous copy

New sessions live in `session-<ts>/` holding `transcript.vtt`, `manifest.json`,
`<name>.wav` / `-remote.wav` beside it, and `previous/` after a rewrite.
Legacy flat `session-*.vtt` files keep working and are never migrated in
bulk. The manifest is the record an outside reader needs:

```ts
{ version: 1, id, name, created, transcript: 'transcript.vtt', editedAt? }
```

- `rewriteSessionCues` was lossy (dropped `<v>` speaker spans, sliced the
  header at the first `NOTE` substring). It now preserves the header up to
  the first blank line, re-emits speaker spans, and copies the pre-rewrite
  file to `previous/` before writing.
- `restorePreviousSession` swaps current ↔ previous, so restoring twice
  returns the newer transcript (Hex's swap-back rule). It is exposed by the
  transcript CLI (below), deliberately not by the read-only MCP server.
- Alternatives rejected: migrating flat files (nothing may be migrated in
  bulk — a DM's archive is not ours to rearrange), and a tail-cue refusal
  API (no caller exists yet; the previous-copy makes every rewrite
  recoverable, which is the safety the refusal was for).

## 3. Tiered transcript search with anti-flood guards

`tools/transcript-query.mjs` searches cues with Hex's tier shape — exact
stem 1.0, prefix 0.5, edit distance 1–2 0.35, phonetic key 0.2 — because a
search box that only finds exact words misses exactly the words a tired
transcript garbles. The constants are Hex's; the stemmer is not: stems strip
Portuguese verb/plural endings (`falando`/`falou`/`falar` → `fal`) and fold
diacritics, which an English stemmer does not. Flood guards (also Hex's):
spelling fallbacks (edit/phonetic) run only when the term has exact matches
in fewer than three cues, and never reach a word occurring in more than
`max(5, 0.5% of cues)` passages — so `blob` does not pull in `blog` once
three cues say `blob`. Quoted phrases require consecutive exact stems.

## 4. Read-only transcript CLI and MCP over the sessions folder

`pnpm transcripts` (`tools/doty-cli.mjs`) and `pnpm transcripts:mcp`
(`tools/doty-mcp.mjs`) read the sessions directory like Hex's transcript
CLI/MCP: `list` (`--since` cursor, `--limit`, `truncated`), `show`
(id / unique prefix ≥ 6 / `latest`, `--from`/`--to` as Hex-style offsets
`1:30`/`90s`/`1500ms` including whole overlapping cues,
`--json`/`--md`/`--srt`/`--vtt`), `search`, and `restore`
(CLI only). JSON is version 1; unknown fields must be ignored by consumers.
Reads create no files and need no running Doty. The MCP server is stdio
JSON-RPC with `list_sessions`, `search_transcripts`, `get_transcript`, and one
`doty-session://<id>` Markdown resource per session — hand-rolled, no SDK
dependency. Catch-up pattern for clients: subscribe first (MCP is
request/response, so instead: note the newest `created` handled, list with
`--since` that cursor, dedupe by `id`, leave the cursor before any session
still being recorded).

Sessions resolve in this order: `--dir`, `DOTY_SESSIONS_DIR`, the
`transcriptFolder` setting in Doty's `config.json`, then
`~/.doty[/profiles/<name>]/sessions`.

## 5. Model lifecycle: verified ≠ activated, found models count

- Every STT model now carries `architecture`, `realtime` (measured ×RT where
  `docs/QUALITY.md` measured it, else `null`), `supportsLanguageDetection`,
  and `acceptsLanguageHint` (`false` for the Parakeet family, where it was
  measured to be ignored; `null` where unmeasured). Settings shows what is
  known and stays silent where it is not.
- A model is *ready* when its file is on disk (in `~/.doty/models` or found
  in the Hugging Face cache, below). It is *verified* when a receipt
  (`<file>.verified.json`, written when the download checksum passes or by
  `verifyModelFile`) records the catalog SHA-256 and the file still has the
  receipt's size. A receipt whose size no longer matches reads `mismatch`
  and the model stops being ready — a truncated or swapped file must not
  activate on size alone. No receipt (files downloaded before receipts)
  reads `unverified` and still loads: refusing them would brick existing
  installs for a bookkeeping gap.
- `findCachedModel` reuses a compatible file already in the HF cache
  (`HF_HUB_CACHE` / `HF_HOME` / `~/.cache/huggingface/hub`, the
  `handy-computer/<repo>` snapshot for the model's own URL) instead of
  downloading a second copy. Deleting a cache-found model removes only
  Doty's copy and receipt; the shared cache file is left alone.
- Deleting a model (existing Settings flow) also removes its `.part` and
  receipt. Hex refuses to delete the selected model; Doty keeps its
  confirm-then-clear-selection behaviour.

## 6. Logs that cannot leak the room; downloads through the DM's proxy

- The debug log mirrors console output, so `logger.ts` now scrubs what it
  writes: URLs keep only their origin, bearer tokens and `token=`/`password=`
  style secrets are redacted, and over-long lines are truncated. The console
  itself is untouched — this governs the file that leaves the machine.
- Model downloads honour `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` (lowercase
  first) with `NO_PROXY` bypass (exact host, suffix, `:port`, or `*`):
  plain-http targets are sent to the proxy in absolute-URI form, https
  targets go through a CONNECT tunnel with optional proxy auth from the
  proxy URL. SOCKS proxies are ignored (no driver in the stdlib) and the
  direct connection is used. No new dependency: the 10-day hold applies to
  new packages, and the tunnel is ~60 lines.

## Deliberately not taken

Embedding Hex (above), Hex's control protocol, its dictation/paste and
Annotate surfaces, the Rune UI, and strobe benchmarks. Doty's own
`pnpm footprint` is the Electron analogue; its missing Discord/co-tenancy
stages stay TODO items on their own merits.
