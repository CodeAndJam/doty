// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The batch lane's guarantees, faked at the Worker seam like ranker.test.ts:
 * one shared worker (one model load) serves decode requests from other
 * lanes, the in-flight bound drops excess work instead of queueing it, and
 * a dying worker settles its callers instead of stranding them.
 */
const fake = vi.hoisted(() => {
  type Listener = (value: unknown) => void

  class FakeWorker {
    static latest: FakeWorker | null = null
    private listeners = new Map<string, Listener[]>()
    posted: Array<{ type: string; id?: number }> = []
    holdResults = false
    terminated = false

    constructor() {
      FakeWorker.latest = this
      setTimeout(() => this.emit('message', { type: 'ready' }), 0)
    }

    on(event: string, listener: Listener) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    }

    off(event: string, listener: Listener) {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((entry) => entry !== listener),
      )
    }

    postMessage(message: { type: string; id?: number }) {
      this.posted.push(message)
      if (message.type === 'transcribe' && !this.holdResults) this.answer(message)
    }

    answer(message: { type: string; id?: number }) {
      setTimeout(() => this.emit('message', { type: 'result', id: message.id, text: 'transcribed' }), 0)
    }

    emit(event: string, value: unknown) {
      for (const listener of this.listeners.get(event) ?? []) listener(value)
    }

    terminate() {
      this.terminated = true
    }
  }

  return { FakeWorker }
})

vi.mock('node:worker_threads', () => ({ Worker: fake.FakeWorker }))
vi.mock('./store', () => ({ store: { get: (_k: string, d: unknown) => d, set: vi.fn() } }))
vi.mock('./model-paths', () => ({
  DEFAULT_STT_MODEL: 'fake-model',
  DEFAULT_STT_LANGUAGE: 'pt-PT',
  STT_MODELS: [{ id: 'fake-model', isReady: () => true }],
  getModelPath: () => 'fake.gguf',
  getSttSideModelPath: () => null,
}))

async function load() {
  fake.FakeWorker.latest = null
  vi.resetModules()
  return import('./asr')
}

const pcm = () => new Float32Array(1600)
const transcribePosts = () => fake.FakeWorker.latest?.posted.filter((m) => m.type === 'transcribe') ?? []

beforeEach(() => {
  fake.FakeWorker.latest = null
})

describe('transcribeBatch on the shared worker', () => {
  it('loads the model once and answers from the same worker', async () => {
    const asr = await load()
    await expect(asr.transcribeBatch(pcm())).resolves.toBe('transcribed')
    await expect(asr.transcribeBatch(pcm())).resolves.toBe('transcribed')

    const worker = fake.FakeWorker.latest!
    expect(worker.posted.filter((m) => m.type === 'load')).toHaveLength(1)
    expect(transcribePosts()).toHaveLength(2)
  })

  it('primeRecognizer does not post a second load while one is in flight', async () => {
    const asr = await load()
    expect(asr.primeRecognizer()).toBe(true)
    expect(asr.primeRecognizer()).toBe(true)
    expect(fake.FakeWorker.latest!.posted.filter((m) => m.type === 'load')).toHaveLength(1)
  })

  it('drops work beyond the in-flight bound as null instead of queueing', async () => {
    const asr = await load()
    // Prime first so the bound, not the load, is what the fifth call meets.
    await expect(asr.transcribeBatch(pcm())).resolves.toBe('transcribed')
    const worker = fake.FakeWorker.latest!
    worker.holdResults = true

    const pending = [
      asr.transcribeBatch(pcm()),
      asr.transcribeBatch(pcm()),
      asr.transcribeBatch(pcm()),
      asr.transcribeBatch(pcm()),
    ]
    await expect(asr.transcribeBatch(pcm())).resolves.toBeNull()

    worker.holdResults = false
    for (const post of transcribePosts().slice(1)) worker.answer(post)
    await expect(Promise.all(pending)).resolves.toEqual(['transcribed', 'transcribed', 'transcribed', 'transcribed'])
  })

  it('settles pending batches as null when the worker dies', async () => {
    const asr = await load()
    await expect(asr.transcribeBatch(pcm())).resolves.toBe('transcribed')
    const worker = fake.FakeWorker.latest!
    worker.holdResults = true

    const pending = asr.transcribeBatch(pcm())
    worker.emit('exit', 1)
    await expect(pending).resolves.toBeNull()
  })
})
