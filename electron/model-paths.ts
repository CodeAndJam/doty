import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MODELS_DIR } from './models-dir'
import { store } from './store'

// ── STT model types ───────────────────────────────────────────────────────────
export type SttModelType =
  | 'cohere-transcribe-2-nano'
  | 'cohere-transcribe-2'
  | 'parakeet-unified-en'
  | 'nemotron-3.5-streaming'
  | 'nemotron-en-streaming'
  | 'parakeet-tdt-v3'
  | 'parakeet-ultra'
  | 'voxtral-realtime'

// ── STT Model Registry ────────────────────────────────────────────────────────
export interface SttModelInfo {
  id: SttModelType
  label: string
  description: string
  size: string
  /** Single GGUF filename */
  ggufFile: string
  /** HuggingFace download URL */
  url: string
  /** Whether this model supports streaming */
  streaming: boolean
  /** Languages supported */
  languages: string[]
  /** SHA-256 of the downloadable artifact; absent means unverified. */
  sha256?: string
  /** Preferred default model for a fresh install */
  default?: boolean
  /** Engine family, for the picker: `parakeet`, `cohere_v2`, `nemotron`, … */
  architecture: string
  /** Measured decode speed (× realtime) where `docs/QUALITY.md` measured it; null where nobody has. */
  realtime: number | null
  /** Whether the model picks the spoken language itself; null where unmeasured. */
  supportsLanguageDetection: boolean | null
  /**
   * Whether the configured language reaches transcription. `false` where it
   * was measured not to (the Parakeet family), `null` where unmeasured — the
   * picker must not promise a focus the model ignores.
   */
  acceptsLanguageHint: boolean | null
  isReady: () => boolean
}

/** Doty targets European Portuguese first; override in Settings. */
export const DEFAULT_STT_MODEL: SttModelType = 'cohere-transcribe-2-nano'
export const DEFAULT_STT_LANGUAGE = 'pt-PT'

export { MODELS_DIR }

/** Where the Hugging Face hub cache lives, honouring the usual env overrides. */
export function hfCacheRoot(): string {
  if (process.env.HF_HUB_CACHE) return process.env.HF_HUB_CACHE
  return join(process.env.HF_HOME ?? join(homedir(), '.cache', 'huggingface'), 'hub')
}

/**
 * A compatible file another tool (Handy, Hex) already downloaded into the HF
 * cache: `<root>/<owner>--<repo>/snapshots/<rev>/<file>`. Doty reuses it
 * instead of downloading a second copy of the same weights.
 */
export function findCachedModelFile(filename: string, root: string = hfCacheRoot()): string | null {
  let repos: string[]
  try {
    repos = fs.readdirSync(root)
  } catch {
    return null
  }
  for (const repo of repos) {
    const snapshots = join(root, repo, 'snapshots')
    let revs: string[]
    try {
      revs = fs.readdirSync(snapshots)
    } catch {
      continue
    }
    for (const rev of revs) {
      const candidate = join(snapshots, rev, filename)
      try {
        if (fs.statSync(candidate).size > 1024) return candidate
      } catch {
        /* look in the next snapshot */
      }
    }
  }
  return null
}

export interface ModelReceipt {
  sha256: string
  size: number
  verifiedAt: string
}

export function modelReceiptPath(filename: string, dir: string = MODELS_DIR): string {
  return join(dir, `${filename}.verified.json`)
}

function readModelReceipt(filename: string, dir: string): ModelReceipt | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(modelReceiptPath(filename, dir), 'utf-8')) as Partial<ModelReceipt>
    if (typeof parsed.sha256 !== 'string' || typeof parsed.size !== 'number') return null
    return parsed as ModelReceipt
  } catch {
    return null
  }
}

/** Record a checksum-verified download so readiness does not rest on file size alone. */
export function writeModelReceipt(filename: string, sha256: string, dir: string = MODELS_DIR, size?: number): void {
  const receipt: ModelReceipt = {
    sha256,
    size: size ?? fs.statSync(join(dir, filename)).size,
    verifiedAt: new Date().toISOString(),
  }
  const dest = modelReceiptPath(filename, dir)
  fs.writeFileSync(`${dest}.tmp`, JSON.stringify(receipt))
  fs.renameSync(`${dest}.tmp`, dest)
}

export type ModelVerification = 'verified' | 'unverified' | 'mismatch' | 'missing'
export type ModelSource = 'downloaded' | 'cache' | 'missing'

/** Where a model's usable file is: Doty's own download, the shared HF cache, or nowhere. */
export function modelSource(id: SttModelType, dir: string = MODELS_DIR): ModelSource {
  const { ggufFile } = getSttModel(id)
  try {
    if (fs.statSync(join(dir, ggufFile)).size > 1024) return 'downloaded'
  } catch {
    /* not in Doty's folder */
  }
  return findCachedModelFile(ggufFile) ? 'cache' : 'missing'
}

/**
 * `verified` needs a receipt matching the catalog checksum at the file's
 * current size. `missing` is not on disk anywhere, `mismatch` is on disk but
 * its receipt no longer describes it (truncated or swapped after download),
 * and `unverified` is a pre-receipt download — still usable, just unproven.
 */
export function modelVerification(id: SttModelType, dir: string = MODELS_DIR): ModelVerification {
  const model = getSttModel(id)
  if (modelSource(id, dir) === 'missing') return 'missing'
  const receipt = readModelReceipt(model.ggufFile, dir)
  if (!receipt) return 'unverified'
  const sourcePath = modelSource(id, dir) === 'cache' ? findCachedModelFile(model.ggufFile) : join(dir, model.ggufFile)
  if (!sourcePath) return 'unverified'
  let size: number
  try {
    size = fs.statSync(sourcePath).size
  } catch {
    return 'unverified'
  }
  if (receipt.size !== size) return 'mismatch'
  if (model.sha256 && receipt.sha256 !== model.sha256) return 'mismatch'
  return 'verified'
}

/**
 * A GGUF is only usable if it is actually on disk and not a truncated
 * download. A receipt whose size no longer matches stops it being ready:
 * ready means activatable, and a swapped file must not activate on size.
 */
function isModelFileReady(filename: string, dir: string = MODELS_DIR): boolean {
  try {
    const size = fs.statSync(join(dir, filename)).size
    if (size <= 1024) return false
    const receipt = readModelReceipt(filename, dir)
    return !receipt || receipt.size === size
  } catch {
    return findCachedModelFile(filename) !== null
  }
}

/** Stream-hash a downloaded model and record (or refuse) its receipt. */
export async function verifyModelFile(
  id: SttModelType,
  dir: string = MODELS_DIR,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const model = getSttModel(id)
  const ownPath = join(dir, model.ggufFile)
  const path = fs.existsSync(ownPath) ? ownPath : findCachedModelFile(model.ggufFile)
  if (!path) return { ok: false, reason: 'model not downloaded' }
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  const digest = hash.digest('hex')
  if (model.sha256 && digest !== model.sha256) return { ok: false, reason: 'checksum mismatch' }
  writeModelReceipt(model.ggufFile, digest, dir, fs.statSync(path).size)
  return { ok: true }
}

/** Remove Doty's copy of a model — file, kept `.part`, and receipt. A shared cache copy stays. */
export function removeModelArtifacts(id: SttModelType, dir: string = MODELS_DIR): void {
  const { ggufFile } = getSttModel(id)
  for (const file of [ggufFile, `${ggufFile}.part`, `${ggufFile}.verified.json`]) {
    fs.rmSync(join(dir, file), { force: true })
  }
}

export const STT_MODELS: SttModelInfo[] = [
  {
    id: 'cohere-transcribe-2-nano',
    label: 'Cohere Transcribe 2 Nano (recommended)',
    description:
      'Recommended default. 14 languages including Portuguese (4.2% FLEURS pt), word timestamps, fast batch decode in 20s chunks.',
    size: '528 MB',
    ggufFile: 'cohere-transcribe-2.0-nano-Q8_0.gguf',
    architecture: 'cohere_v2',
    realtime: 100,
    supportsLanguageDetection: true,
    acceptsLanguageHint: true,
    url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/main/cohere-transcribe-2.0-nano-Q8_0.gguf',
    sha256: '2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89',
    streaming: false,
    languages: ['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'],
    default: true,
    isReady: () => isModelFileReady('cohere-transcribe-2.0-nano-Q8_0.gguf'),
  },
  {
    id: 'cohere-transcribe-2',
    label: 'Cohere Transcribe 2 (2B, best accuracy)',
    description:
      '14 languages including Portuguese (3.5% FLEURS pt). Best Cohere accuracy; 2.35 GB and slower to decode.',
    size: '2.35 GB',
    ggufFile: 'cohere-transcribe-2.0-Q8_0.gguf',
    architecture: 'cohere_v2',
    realtime: 45,
    supportsLanguageDetection: true,
    acceptsLanguageHint: true,
    url: 'https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/main/cohere-transcribe-2.0-Q8_0.gguf',
    sha256: '5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca',
    streaming: false,
    languages: ['en', 'fr', 'de', 'it', 'es', 'pt', 'el', 'nl', 'pl', 'zh', 'ja', 'ko', 'vi', 'ar'],
    isReady: () => isModelFileReady('cohere-transcribe-2.0-Q8_0.gguf'),
  },
  {
    id: 'parakeet-unified-en',
    label: 'Parakeet Unified EN (streaming)',
    description: 'Best English streaming. 1.6% WER, 160ms–2s latency. GPU-accelerated.',
    size: '731 MB',
    ggufFile: 'parakeet-unified-en-0.6b-Q8_0.gguf',
    architecture: 'parakeet',
    realtime: null,
    supportsLanguageDetection: false,
    acceptsLanguageHint: false,
    url: 'https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/main/parakeet-unified-en-0.6b-Q8_0.gguf',
    sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795',
    streaming: true,
    languages: ['en'],
    isReady: () => isModelFileReady('parakeet-unified-en-0.6b-Q8_0.gguf'),
  },
  {
    id: 'nemotron-3.5-streaming',
    label: 'Nemotron 3.5 Streaming (multilingual)',
    description: 'Multilingual streaming (32 locales incl pt-PT). Cache-aware, 480ms–1s latency.',
    size: '716 MB',
    ggufFile: 'nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    architecture: 'nemotron',
    realtime: 10,
    supportsLanguageDetection: null,
    acceptsLanguageHint: null,
    url: 'https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/main/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
    streaming: true,
    languages: [
      'en-US',
      'en-GB',
      'es-US',
      'es-ES',
      'fr-FR',
      'fr-CA',
      'it-IT',
      'pt-BR',
      'pt-PT',
      'nl-NL',
      'de-DE',
      'tr-TR',
      'ru-RU',
      'ar-AR',
      'hi-IN',
      'ja-JP',
      'ko-KR',
      'vi-VN',
      'uk-UA',
      'pl-PL',
      'sv-SE',
      'cs-CZ',
      'nb-NO',
      'da-DK',
      'bg-BG',
      'fi-FI',
      'hr-HR',
      'sk-SK',
      'zh-CN',
      'hu-HU',
      'ro-RO',
      'et-EE',
    ],
    isReady: () => isModelFileReady('nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf'),
  },
  {
    id: 'nemotron-en-streaming',
    label: 'Nemotron EN Streaming (fastest)',
    description: 'English-only streaming. 2.3% WER, 151× realtime on Metal. Lowest latency.',
    size: '696 MB',
    ggufFile: 'nemotron-speech-streaming-en-0.6b-Q8_0.gguf',
    architecture: 'nemotron',
    realtime: null,
    supportsLanguageDetection: false,
    acceptsLanguageHint: false,
    url: 'https://huggingface.co/handy-computer/nemotron-speech-streaming-en-0.6b-gguf/resolve/main/nemotron-speech-streaming-en-0.6b-Q8_0.gguf',
    sha256: '90d8c89714cd31efc88be62a40c6b2bea57e0cc2063af1ffe2c28f1a228ca110',
    streaming: true,
    languages: ['en'],
    isReady: () => isModelFileReady('nemotron-speech-streaming-en-0.6b-Q8_0.gguf'),
  },
  {
    id: 'parakeet-tdt-v3',
    label: 'Parakeet TDT v3 (multilingual batch)',
    description: '25 European languages including Portuguese. Best batch accuracy. No streaming.',
    size: '740 MB',
    ggufFile: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
    architecture: 'parakeet',
    realtime: null,
    supportsLanguageDetection: true,
    acceptsLanguageHint: false,
    url: 'https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/main/parakeet-tdt-0.6b-v3-Q8_0.gguf',
    sha256: '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7',
    streaming: false,
    languages: ['en', 'pt', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ro', 'sv'],
    isReady: () => isModelFileReady('parakeet-tdt-0.6b-v3-Q8_0.gguf'),
  },
  {
    id: 'parakeet-ultra',
    label: 'Parakeet Ultra (multilingual, most accurate)',
    description: 'Lowest WER for European languages: 4.2% pt, robust to music and noise. 20s chunks, not word-by-word.',
    size: '740 MB',
    ggufFile: 'parakeet-ultra-Q8_0.gguf',
    architecture: 'parakeet',
    realtime: 25,
    supportsLanguageDetection: true,
    acceptsLanguageHint: false,
    url: 'https://huggingface.co/handy-computer/parakeet-ultra-gguf/resolve/main/parakeet-ultra-Q8_0.gguf',
    sha256: '007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59',
    streaming: false,
    languages: ['en', 'pt', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ro', 'sv'],
    isReady: () => isModelFileReady('parakeet-ultra-Q8_0.gguf'),
  },
  {
    id: 'voxtral-realtime',
    label: 'Voxtral Mini 4B Realtime (experimental)',
    description:
      'LLM-based streaming ASR. Best FLEURS pt but slower than realtime on M-series and can drop the start of a scene.',
    size: '4.73 GB',
    ggufFile: 'Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf',
    architecture: 'voxtral',
    realtime: 1,
    supportsLanguageDetection: null,
    acceptsLanguageHint: null,
    url: 'https://huggingface.co/handy-computer/Voxtral-Mini-4B-Realtime-2602-gguf/resolve/main/Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf',
    sha256: '6fb22249463c1e7a600d920ad732e2dd0a231510e9db59fb8061d3d1d48d0c67',
    streaming: true,
    languages: ['en', 'pt', 'es', 'fr', 'de', 'it', 'nl', 'ru', 'zh', 'ja', 'ko', 'ar', 'hi'],
    isReady: () => isModelFileReady('Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf'),
  },
]

// ── Support models (VAD / language ID) ────────────────────────────────────────
/**
 * Small GGUF files with a single non-ASR role. The ASR models Doty ships serve
 * only `asr` (checked: parakeet-ultra-Q8_0 reports roles ["asr"]), so speech
 * gating needs its own file. Optional: without it the worker keeps the RMS gate.
 * The language-ID model is deliberately not fetched: measured on real segments
 * it would delete a third of the narration (see TODO.md), so shipping 27 MB of
 * unused weights would be a download with no user.
 */
export type SttSideModelRole = 'vad' | 'langid'

export interface SttSideModelInfo {
  id: string
  /** SHA-256 of the downloadable artifact; absent means unverified. */
  sha256?: string
  /** The GGUF role the worker asks for; a mismatch throws UnsupportedRole. */
  role: SttSideModelRole
  label: string
  ggufFile: string
  url: string
  size: string
  isReady: () => boolean
}

export const STT_SIDE_MODELS: SttSideModelInfo[] = [
  {
    id: 'silero-vad',
    role: 'vad',
    label: 'Silero VAD v6.2',
    ggufFile: 'silero-vad-v6.2-F32.gguf',
    url: 'https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/main/silero-vad-v6.2-F32.gguf',
    sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
    size: '1.2 MB',
    isReady: () => isModelFileReady('silero-vad-v6.2-F32.gguf'),
  },
]

/** Path to a support model, or null when it is not downloaded (degrade, never block). */
export function getSttSideModelPath(role: SttSideModelRole): string | null {
  const model = STT_SIDE_MODELS.find((m) => m.role === role)
  return model?.isReady() ? join(MODELS_DIR, model.ggufFile) : null
}

/** Look up a model by id */
export function getSttModel(id: SttModelType): SttModelInfo {
  return STT_MODELS.find((m) => m.id === id) ?? STT_MODELS[0]
}

/**
 * Get the full path to a model's GGUF file: Doty's download when present,
 * else the compatible copy already in the Hugging Face cache, else the path
 * the download will create.
 */
export function getModelPath(id: SttModelType): string {
  const model = getSttModel(id)
  const ownPath = join(MODELS_DIR, model.ggufFile)
  if (fs.existsSync(ownPath)) return ownPath
  return findCachedModelFile(model.ggufFile) ?? ownPath
}

/** Check if any model is downloaded and selected */
export function isAnySttModelReady(): boolean {
  const selected = store.get('sttModel', '') as string
  if (!selected) return false
  const model = STT_MODELS.find((m) => m.id === selected)
  return model ? model.isReady() : false
}
