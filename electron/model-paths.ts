import fs from 'node:fs'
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
  isReady: () => boolean
}

/** Doty targets European Portuguese first; override in Settings. */
export const DEFAULT_STT_MODEL: SttModelType = 'cohere-transcribe-2-nano'
export const DEFAULT_STT_LANGUAGE = 'pt-PT'

export { MODELS_DIR }

/** A GGUF is only usable if it is actually on disk and not a truncated download. */
function isModelFileReady(filename: string): boolean {
  try {
    return fs.statSync(join(MODELS_DIR, filename)).size > 1024
  } catch {
    return false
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

/** Get the full path to a model's GGUF file */
export function getModelPath(id: SttModelType): string {
  const model = getSttModel(id)
  return join(MODELS_DIR, model.ggufFile)
}

/** Check if any model is downloaded and selected */
export function isAnySttModelReady(): boolean {
  const selected = store.get('sttModel', '') as string
  if (!selected) return false
  const model = STT_MODELS.find((m) => m.id === selected)
  return model ? model.isReady() : false
}
