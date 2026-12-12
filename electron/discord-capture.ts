/**
 * Discord participants as their own transcript speakers.
 *
 * One speech burst per speaker is buffered from speaking-start to the next
 * pause, then decoded whole. Utterances decode on the mic lane's worker
 * (`transcribeBatch` in asr.ts): the speech model is loaded once and owned
 * there, where before this lane loaded a second copy of the same weights.
 * Batch-per-utterance needs no per-speaker model and no concurrent stream,
 * which is the cheap side of the shape `spike/DISCORD-RECEIVE.md` left open.
 */
import { type ChildProcessByStdio, spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { EndBehaviorType, type VoiceReceiver } from '@discordjs/voice'
import { opus } from 'prism-media'
import { primeRecognizer, transcribeBatch } from './asr'
import { SpeakerLabels } from './capture/labels'
import {
  capSamples,
  longEnough,
  MAX_UTTERANCE_BYTES,
  MAX_UTTERANCE_SEC,
  RESAMPLE_ARGS,
  toSamples,
} from './capture/utterance'
import { ffmpegBinary } from './ffmpeg'
import { store } from './store'

const SILENCE_END_MS = 1200
/** ffmpeg trails the opus stream; give the tail of the utterance time to land. */
const TAIL_MS = 300

export type CaptureMode = 'local' | 'all'

export interface CaptureState {
  mode: CaptureMode
  /** Display names of the participants whose audio goes into the session. */
  names: string[]
  /** Why capture is not running, when it should be. */
  error: string | null
}

export interface RemoteSegment {
  /** The Discord display name, resolved once when the speaker is first heard. */
  speaker: string
  text: string
  /** 16 kHz mono, for the session's remote WAV. */
  samples: Float32Array
}

let onSegment: ((segment: RemoteSegment) => void) | null = null
let onState: ((state: CaptureState) => void) | null = null

export function setOnRemoteSegment(cb: (segment: RemoteSegment) => void): void {
  onSegment = cb
}

/** Who is being captured right now, for the tell beside the switch. */
export function setOnRemoteState(cb: (state: CaptureState) => void): void {
  onState = cb
}

export function getCaptureMode(): CaptureMode {
  return store.get('discordCaptureMode', 'local') === 'all' ? 'all' : 'local'
}

export function setCaptureMode(mode: CaptureMode): void {
  store.set('discordCaptureMode', mode)
}

let lastError: string | null = null

export function getCaptureState(): CaptureState {
  return { mode: getCaptureMode(), names: [...speakers.values()].map((s) => s.label), error: lastError }
}

function emitState(): void {
  onState?.(getCaptureState())
}

/** A failure the DM must be able to see: capture that stops silently is worse. */
function reportError(message: string): void {
  lastError = message
  emitState()
}

interface Speaker {
  label: string
  ffmpeg: ChildProcessByStdio<Writable, Readable, null>
  /** s16le mono 16 kHz, drained per utterance. */
  pcm: Buffer[]
  /** Bytes held in `pcm`, so a monologue is capped while it is buffered. */
  pcmBytes: number
  active: boolean
  /** Set when capture is torn down, so a late utterance cannot emit. */
  killed: boolean
  audio?: { destroy: () => void }
}

const speakers = new Map<string, Speaker>()
const labels = new SpeakerLabels()
let receiver: VoiceReceiver | null = null
let labelFor: ((userId: string) => string) | null = null
let speakingHandler: ((userId: string) => void) | null = null

/** Starts a receiver subscription for everyone already speaking, then live. */
export function attachCapture(recv: VoiceReceiver, label: (userId: string) => string): void {
  detachCapture()
  receiver = recv
  labelFor = label
  speakingHandler = (userId: string) => void handleSpeaking(userId)
  receiver.speaking.on('start', speakingHandler)
  // Warm the shared speech model now, while the first utterances buffer.
  primeRecognizer()
  for (const userId of receiver.speaking.users.keys()) void handleSpeaking(userId)
}

export function detachCapture(options: { resetLabels?: boolean } = {}): void {
  if (receiver && speakingHandler) receiver.speaking.off('start', speakingHandler)
  receiver = null
  speakingHandler = null
  labelFor = null
  for (const speaker of speakers.values()) {
    speaker.killed = true
    speaker.audio?.destroy()
    speaker.ffmpeg.kill()
  }
  speakers.clear()
  // A switch flip must not re-read names mid-session; leaving the call must.
  if (options.resetLabels) labels.reset()
  lastError = null
  emitState()
}

function speakerState(userId: string): Speaker {
  const existing = speakers.get(userId)
  if (existing) return existing
  const ffmpeg = spawn(ffmpegBinary(), RESAMPLE_ARGS, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const state: Speaker = {
    label: labels.label(userId, labelFor?.(userId) ?? ''),
    ffmpeg,
    pcm: [],
    pcmBytes: 0,
    active: false,
    killed: false,
  }
  ffmpeg.stdout.on('data', (chunk: Buffer) => {
    // Cap while buffering, not after: a speaker who never pauses would
    // otherwise hold the whole monologue in memory before the cap applied.
    if (state.pcmBytes >= MAX_UTTERANCE_BYTES) return
    state.pcm.push(chunk)
    state.pcmBytes += chunk.length
  })
  // The child outlives every utterance; a write after it dies must not throw.
  ffmpeg.stdin.on('error', () => {})
  speakers.set(userId, state)
  emitState()
  return state
}

async function handleSpeaking(userId: string): Promise<void> {
  const state = speakerState(userId)
  if (state.active) return
  state.active = true
  const recv = receiver
  if (!recv) {
    state.active = false
    return
  }
  try {
    // Subscribe before the model is ready: Discord hands us audio only once we
    // ask, and a slow first load must not eat the opening sentence.
    const audio = recv.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: SILENCE_END_MS },
    })
    state.audio = audio
    const decoder = new opus.Decoder({ frameSize: 960, channels: 2, rate: 48000 })
    // end: false — the ffmpeg child is reused by the next utterance.
    decoder.pipe(state.ffmpeg.stdin, { end: false })
    audio.pipe(decoder)
    audio.on('end', () => {
      state.audio = undefined
      state.active = false
      decoder.unpipe(state.ffmpeg.stdin)
      void endUtterance(state)
    })
    audio.on('error', (err) => {
      state.active = false
      console.error('[capture] audio stream failed:', err.message)
    })
  } catch (err) {
    state.active = false
    console.error('[capture] subscribe failed:', err instanceof Error ? err.message : err)
  }
}

async function endUtterance(state: Speaker): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, TAIL_MS))
  if (state.killed) return
  const bytes = Buffer.concat(state.pcm)
  state.pcm = []
  state.pcmBytes = 0
  const samples = capSamples(toSamples(bytes), MAX_UTTERANCE_SEC)
  if (!longEnough(samples)) return
  const decoded = await transcribeBatch(samples)
  // A dropped decode is a voice the DM would lose in silence: say so.
  if (decoded === null) {
    if (!state.killed) reportError('Speech engine unavailable — a line may be missing')
    return
  }
  const text = decoded.trim()
  if (text && !state.killed) onSegment?.({ speaker: state.label, text, samples })
}
