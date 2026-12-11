/**
 * Ranking for both recommendation paths: the heuristic picks candidates, the
 * decision model orders them when it is loaded. Both adapters live behind this
 * one interface so callers never branch on ranker availability.
 */
import type { TrackMeta } from '../types'
import { choiceConfidence } from './confidence'
import { candidateSet, heuristicRecommend } from './heuristicRecommend'
import { mergeCandidates } from './sfxRank'
import { trackKindOf } from './trackKind'

export type RankerType = 'model' | 'embeddings' | 'heuristic' | null

export interface RankSignals {
  metadata: Record<string, TrackMeta>
  tagsMap: Record<string, string[]>
  playFrequencies: Record<string, number>
}

export interface RankResult {
  files: string[]
  /**
   * The list the UI shows in full, best first: the model's order with index hits
   * alternated in, at most `RERANK_CANDIDATES`. A track the index found outside
   * the twenty the model ranked has no probability.
   */
  candidates: string[]
  /** Probability of the first file: what autopilot thresholds. */
  confidence: number
  /** TypeSafe's choice confidence over all candidates: how settled the answer is. */
  choiceConfidence: number
  /** Per-file probability, so the UI can show each option's share. */
  probabilities: Record<string, number>
  ranker: RankerType
}

export interface RankDeps {
  /** False until the decision model is loaded; the heuristic carries until then. */
  ready: boolean
  /** Calibrated probabilities, one per candidate, in the order given. */
  decide?: (prompt: string, candidates: string[]) => Promise<number[]>
  /**
   * The retrieval index's order for the same words, nearest first. Optional, and
   * empty when the embedder is missing or the lane is not fully indexed.
   */
  similar?: (prompt: string) => Promise<string[]>
}

/**
 * Candidates handed to the ranker: enough to choose from, few enough to stay fast.
 * Also the exported graph's marker count — 20 options are baked into its shape, so
 * raising this needs a re-export, while a smaller library simply passes fewer.
 */
const RERANK_CANDIDATES = 20

/**
 * How deep the caller should ask the index for its order. Twelve is where the
 * alternation below still reaches the fifth card; deeper only lengthens a list
 * the panel cuts at twenty anyway.
 */
export const INDEX_DEPTH = 12

/**
 * The list the DM scrolls: the model's order and the index's order, alternating,
 * the model first. Measured on the labelled set, the DM's pick lands in the top
 * five 10 times against the model's 7 — the judge is better at the single best
 * answer, the index is better at the family around it, and a suggestion column
 * wants both. Autopilot is unaffected: it reads the first entry and the model's
 * probabilities, which this does not reorder.
 */
export function interleave(modelOrder: string[], indexOrder: string[], limit: number): string[] {
  const out: string[] = []
  for (let depth = 0; out.length < limit; depth++) {
    let added = false
    for (const list of [modelOrder, indexOrder]) {
      const next = list.slice(depth).find((file) => !out.includes(file))
      if (next && out.length < limit) {
        out.push(next)
        added = true
      }
    }
    if (!added) break
  }
  return out
}

// One describer for both processes: the main process embeds with it, the renderer
// ranks with it, and a track means the same thing to both.
import { describeTrack } from './describeTrack'

export { describeTrack }

export async function rankTracks(
  prompt: string,
  files: string[],
  signals: RankSignals,
  deps: RankDeps,
  count = 5,
): Promise<RankResult> {
  if (files.length === 0) {
    return { files: [], candidates: [], confidence: 0, choiceConfidence: 0, probabilities: {}, ranker: null }
  }

  const { metadata, tagsMap, playFrequencies } = signals

  // An effect can never fit a scene: it is seconds long and it is not a bed.
  // `lane` is the resolved label from main; the classifier is only the fallback
  // while metadata has not arrived, so a DM's switch always wins.
  const playable = files.filter((file) => (metadata[file]?.lane ?? trackKindOf(file, metadata[file])) !== 'sfx')
  if (playable.length === 0)
    return { files: [], candidates: [], confidence: 0, choiceConfidence: 0, probabilities: {}, ranker: null }
  files = playable

  // The caller composes the state within the DM's context budget; cutting it
  // again here would silently drop the head of the hint.
  const recentPrompt = prompt.trim()

  // Started before the model question so it costs no extra wall clock; the
  // fallback awaits it, the model path awaits it beside the decision pass.
  const nearestTask =
    deps.similar && recentPrompt ? deps.similar(recentPrompt).catch(() => []) : Promise.resolve<string[]>([])

  /**
   * No decision model: the index orders the list when it can, keywords fill the
   * rest. The index returns an order and not a probability, so `confidence` stays
   * zero and autopilot holds — an unasked change on an uncalibrated number is the
   * one thing worse than a suggestion the DM has to click.
   */
  const byFallback = async (text: string, limit = count): Promise<RankResult> => {
    const result = heuristicRecommend(text, files, metadata, limit, tagsMap, playFrequencies)
    const nearest = (await nearestTask).filter((file) => files.includes(file))
    if (nearest.length === 0) {
      // A keyword score is not a probability, so there is nothing to show per option.
      return {
        files: result.files,
        candidates: result.files,
        confidence: result.confidence,
        choiceConfidence: 0,
        probabilities: {},
        ranker: 'heuristic',
      }
    }
    const ordered = mergeCandidates(nearest, result.files, limit).slice(0, limit)
    return {
      files: ordered,
      candidates: ordered,
      confidence: 0,
      choiceConfidence: 0,
      probabilities: {},
      ranker: 'embeddings',
    }
  }

  if (!deps.ready || !deps.decide || !recentPrompt) return byFallback(prompt)

  try {
    const candidates = candidateSet(recentPrompt, files, metadata, RERANK_CANDIDATES, tagsMap, playFrequencies)
    // The index answers in parallel: same wall clock as the model alone, and a
    // failed lookup costs the list nothing.
    const [nearest, probabilities] = await Promise.all([
      nearestTask,
      deps.decide(
        recentPrompt,
        candidates.map((file) => describeTrack(file, metadata[file], tagsMap[file])),
      ),
    ])

    const ranked = candidates
      .map((file, i) => ({ file, probability: probabilities[i] ?? 0 }))
      .sort((a, b) => b.probability - a.probability)

    // An effect can never be a bed, so an index hit from the effects shelf is
    // dropped here. A hit outside the twenty the model ranked is kept: that is
    // the recall the prefilter cannot offer, and autopilot still reads only the
    // first card.
    const playable = new Set(files)
    const fromIndex = nearest.filter((file) => playable.has(file))
    const ordered = interleave(
      ranked.map((entry) => entry.file),
      fromIndex,
      RERANK_CANDIDATES,
    )

    return {
      files: ordered.slice(0, count),
      candidates: ordered,
      // The model's probabilities are already calibrated: no softmax over them.
      confidence: ranked[0]?.probability ?? 0,
      choiceConfidence: choiceConfidence(probabilities),
      probabilities: Object.fromEntries(ranked.map((entry) => [entry.file, entry.probability])),
      ranker: 'model',
    }
  } catch (e) {
    console.error('[ranker] rank error:', e)
    return byFallback(prompt)
  }
}
