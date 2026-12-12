// @vitest-environment node
import fs from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  modelsDir: `/tmp/doty-model-paths-test-${process.pid}`,
}))

vi.mock('./models-dir', () => ({ MODELS_DIR: hoisted.modelsDir }))
vi.mock('./store', () => ({
  store: { get: vi.fn().mockReturnValue(''), set: vi.fn() },
}))

import {
  findCachedModelFile,
  getModelPath,
  getSttModel,
  modelSource,
  modelVerification,
  removeModelArtifacts,
  verifyModelFile,
  writeModelReceipt,
} from './model-paths'

const MODEL = 'cohere-transcribe-2-nano'

function writeFakeModel(dir: string, bytes = 2048): string {
  fs.mkdirSync(dir, { recursive: true })
  const path = join(dir, getSttModel(MODEL).ggufFile)
  fs.writeFileSync(path, Buffer.alloc(bytes, 7))
  return path
}

beforeEach(() => {
  fs.rmSync(hoisted.modelsDir, { recursive: true, force: true })
  fs.mkdirSync(hoisted.modelsDir, { recursive: true })
  process.env.HF_HUB_CACHE = join(hoisted.modelsDir, 'empty-hub')
})

afterEach(() => {
  delete process.env.HF_HUB_CACHE
  fs.rmSync(hoisted.modelsDir, { recursive: true, force: true })
})

describe('model verification', () => {
  it('reads a downloaded file without a receipt as unverified, and missing when absent', () => {
    expect(modelVerification(MODEL)).toBe('missing')
    writeFakeModel(hoisted.modelsDir)
    expect(modelVerification(MODEL)).toBe('unverified')
    expect(getSttModel(MODEL).isReady()).toBe(true)
    expect(modelSource(MODEL)).toBe('downloaded')
  })

  it('reads a receipt matching the catalog checksum and size as verified', () => {
    writeFakeModel(hoisted.modelsDir)
    writeModelReceipt(getSttModel(MODEL).ggufFile, getSttModel(MODEL).sha256!)
    expect(modelVerification(MODEL)).toBe('verified')
  })

  it('reads a file that changed size since its receipt as mismatch and not ready', () => {
    const path = writeFakeModel(hoisted.modelsDir)
    writeModelReceipt(getSttModel(MODEL).ggufFile, getSttModel(MODEL).sha256!)
    fs.appendFileSync(path, Buffer.alloc(10))
    expect(modelVerification(MODEL)).toBe('mismatch')
    expect(getSttModel(MODEL).isReady()).toBe(false)
  })

  it('refuses a checksum mismatch on verify and writes no receipt', async () => {
    writeFakeModel(hoisted.modelsDir)
    await expect(verifyModelFile(MODEL)).resolves.toEqual({ ok: false, reason: 'checksum mismatch' })
    expect(modelVerification(MODEL)).toBe('unverified')
  })

  it('reports a missing model on verify', async () => {
    await expect(verifyModelFile(MODEL)).resolves.toEqual({ ok: false, reason: 'model not downloaded' })
  })
})

describe('Hugging Face cache reuse', () => {
  it('finds a compatible file in another tool’s cache snapshot', () => {
    const root = join(hoisted.modelsDir, 'hub')
    const file = join(root, 'handy-computer--cohere', 'snapshots', 'abc123', getSttModel(MODEL).ggufFile)
    fs.mkdirSync(join(root, 'handy-computer--cohere', 'snapshots', 'abc123'), { recursive: true })
    fs.writeFileSync(file, Buffer.alloc(2048, 1))
    expect(findCachedModelFile(getSttModel(MODEL).ggufFile, root)).toBe(file)
    expect(findCachedModelFile('nope.gguf', root)).toBeNull()
  })

  it('activates the cache copy when Doty has no download of its own', () => {
    const file = join(
      hoisted.modelsDir,
      'empty-hub',
      'handy-computer--cohere',
      'snapshots',
      'abc123',
      getSttModel(MODEL).ggufFile,
    )
    fs.mkdirSync(join(hoisted.modelsDir, 'empty-hub', 'handy-computer--cohere', 'snapshots', 'abc123'), {
      recursive: true,
    })
    fs.writeFileSync(file, Buffer.alloc(2048, 1))
    expect(modelSource(MODEL)).toBe('cache')
    expect(getModelPath(MODEL)).toBe(file)
    expect(getSttModel(MODEL).isReady()).toBe(true)
  })
})

describe('removeModelArtifacts', () => {
  it('removes the file, its kept partial, and its receipt', () => {
    const path = writeFakeModel(hoisted.modelsDir)
    writeModelReceipt(getSttModel(MODEL).ggufFile, getSttModel(MODEL).sha256!)
    fs.writeFileSync(`${path}.part`, 'partial')
    removeModelArtifacts(MODEL)
    expect(fs.existsSync(path)).toBe(false)
    expect(fs.existsSync(`${path}.part`)).toBe(false)
    expect(modelVerification(MODEL)).toBe('missing')
  })
})
