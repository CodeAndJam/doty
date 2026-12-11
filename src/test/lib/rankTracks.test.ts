import { describe, expect, it, vi } from 'vitest'
import { describeTrack, rankTracks } from '../../lib/rankTracks'

const signals = { metadata: {}, tagsMap: {}, playFrequencies: {} }

describe('rankTracks', () => {
  it('returns an empty result without candidates', async () => {
    const decide = vi.fn()
    await expect(rankTracks('battle', [], signals, { ready: true, decide })).resolves.toEqual({
      files: [],
      candidates: [],
      confidence: 0,
      choiceConfidence: 0,
      probabilities: {},
      ranker: null,
    })
    expect(decide).not.toHaveBeenCalled()
  })

  it('stays on the heuristic while the model is not ready', async () => {
    const decide = vi.fn()
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: false, decide })

    expect(result.ranker).toBe('heuristic')
    expect(result.files.sort()).toEqual(['a.mp3', 'b.mp3'])
    expect(decide).not.toHaveBeenCalled()
  })

  it('orders candidates by the model probabilities and reports the top one', async () => {
    // Already-calibrated probabilities, in candidate order: the second wins.
    const decide = vi.fn(async (_prompt: string, candidates: string[]) =>
      candidates.map((_, i) => (i === 0 ? 0.1 : 0.82)),
    )
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: true, decide })

    expect(result.ranker).toBe('model')
    expect(result.files).toEqual(['b.mp3', 'a.mp3'])
    // The top probability is passed through, not softmaxed again.
    expect(result.confidence).toBeCloseTo(0.82, 6)
    expect(result.probabilities).toEqual({ 'a.mp3': 0.1, 'b.mp3': 0.82 })
    expect(result.candidates).toEqual(['b.mp3', 'a.mp3'])
    // Two candidates: the choice confidence is (0.82 - 0.5) / 0.5.
    expect(result.choiceConfidence).toBeCloseTo(0.64, 6)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('hands the model the whole state the caller composed', async () => {
    const decide = vi.fn(async (_prompt: string, candidates: string[]) => candidates.map(() => 0.5))
    // A long hint used to be beheaded by an 800-char cut inside rankTracks.
    const prompt = `hint:${'h'.repeat(900)}`
    await rankTracks(prompt, ['a.mp3', 'b.mp3'], signals, { ready: true, decide })

    expect(decide).toHaveBeenCalledTimes(1)
    expect(decide.mock.calls[0][0]).toBe(prompt)
  })

  it('falls back to the heuristic when the model call fails', async () => {
    const decide = vi.fn(async () => {
      throw new Error('worker crashed')
    })
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: true, decide })

    expect(result.ranker).toBe('heuristic')
    expect(result.files.sort()).toEqual(['a.mp3', 'b.mp3'])
  })

  it('alternates the index order into the list, the model leading', async () => {
    const files = ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']
    const decide = vi.fn(async (_prompt: string, candidates: string[]) =>
      candidates.map((_, i) => (i === 0 ? 0.6 : 0.2)),
    )
    const similar = vi.fn(async () => ['d.mp3', 'c.mp3', 'b.mp3'])
    const result = await rankTracks('battle', files, signals, { ready: true, decide, similar }, 4)

    // The judge still names the first card and keeps its probability...
    expect(result.files[0]).toBe(result.candidates[0])
    expect(result.confidence).toBeCloseTo(0.6, 6)
    // ...the index fills the ones after it, nearest first.
    expect(result.files[1]).toBe('d.mp3')
    expect(result.files).toHaveLength(4)
    expect(new Set(result.files).size).toBe(4)
    expect(result.files).toContain('c.mp3')
  })

  it('drops an index hit that is not a music track', async () => {
    const decide = vi.fn(async (_prompt: string, candidates: string[]) => candidates.map(() => 0.5))
    const similar = vi.fn(async () => ['sword-clash.mp3'])
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: true, decide, similar }, 2)

    expect(result.files).toEqual(['a.mp3', 'b.mp3'])
  })

  it('keeps the model order when the index cannot answer', async () => {
    const decide = vi.fn(async (_prompt: string, candidates: string[]) =>
      candidates.map((_, i) => (i === 1 ? 0.7 : 0.1)),
    )
    const similar = vi.fn(async () => {
      throw new Error('index offline')
    })
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: true, decide, similar }, 2)

    expect(result.ranker).toBe('model')
    expect(result.files).toEqual([result.candidates[0], result.candidates[1]])
    expect(result.files[0]).toBe(result.candidates[0])
    expect(result.confidence).toBeCloseTo(0.7, 6)
  })

  it('draws the shelf from the index when the model is off', async () => {
    const decide = vi.fn()
    const similar = vi.fn(async () => ['sword-clash.mp3', 'c.mp3', 'b.mp3'])
    const result = await rankTracks(
      'battle',
      ['a.mp3', 'b.mp3', 'c.mp3'],
      signals,
      {
        ready: false,
        decide,
        similar,
      },
      3,
    )

    expect(result.ranker).toBe('embeddings')
    // The index leads, an effect is not a bed, and keywords fill what is left.
    expect(result.files.slice(0, 2)).toEqual(['c.mp3', 'b.mp3'])
    expect(result.files).not.toContain('sword-clash.mp3')
    // An index rank is not a probability: autopilot must not act on it.
    expect(result.confidence).toBe(0)
    expect(result.probabilities).toEqual({})
    expect(decide).not.toHaveBeenCalled()
  })

  it('reports keywords when neither the model nor the index can answer', async () => {
    const result = await rankTracks('battle', ['a.mp3', 'b.mp3'], signals, { ready: false })

    expect(result.ranker).toBe('heuristic')
    expect(result.files.sort()).toEqual(['a.mp3', 'b.mp3'])
  })
})

describe('describeTrack', () => {
  it('keeps the description inside the model option budget', () => {
    const text = describeTrack('battle-of-the-ancients.mp3', { genre: 'Orchestral', bpm: 132, energy: 0.83 } as never, [
      'combat',
      'drums',
      'epic',
      'brass',
    ])
    expect(text).toBe('battle of the ancients — Orchestral, driving, loud, combat, drums')
    // Two tags only: the model gives every option about 24 tokens.
    expect(text).not.toContain('epic')
  })

  it('drops a genre that never varies, because it carries no signal', () => {
    const text = describeTrack('Combat/Boss/The Enemy.mp3', { genre: 'Music', bpm: 120, energy: 1 } as never)
    expect(text).not.toContain('Music')
    expect(text).toBe('Combat, Boss, The Enemy — driving, loud')
  })

  it('falls back to the name alone when there is no metadata', () => {
    expect(describeTrack('tavern_theme.mp3', undefined)).toBe('tavern theme')
  })
})
