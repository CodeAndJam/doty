/**
 * Ranker quality gate — does the ranker pick the track the DM would have picked?
 *
 *   pnpm ranker:eval                  # needs test-fixtures/ranker/{rows,labels}.json
 *   RANKER_UPDATE_BASELINE=1 pnpm ranker:eval
 *
 * Skips itself when the model, the rows or the labels are absent, so CI stays
 * green on a machine that has never run the app.
 *
 * Two rankers are graded on the same rows: the decision model, and plain cosine
 * over the descriptions in the retrieval index. The second one exists to answer
 * a product question, not a research one: the decider costs seconds per moment
 * and never clears its own action bar, so the honest alternative has to be
 * measured on the same labels rather than argued about.
 *
 * What the numbers mean:
 *   top1        the ranker's first choice matched the DM's
 *   top3        it was at least on the first screen of suggestions
 *   precision@.9 of the moments it claimed ≥0.9, how many were right — the only
 *               number that gates autopilot, because it is the risk of an
 *               unasked change being wrong
 *   acted       the k rows each ranker is most sure about, matched k for k, so
 *               a better-calibrated scale cannot win by being louder. Of those
 *               acted rows, how many were right.
 *
 * @vitest-environment node
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { beforeAll, describe, expect, it } from 'vitest'
import { interleave } from '../../src/lib/rankTracks'
import { D1Omni } from '../d1-omni'
import { EMBEDDING_MODEL, embedderAvailable, loadEmbedder, RETRIEVAL_KEY } from './embedder'
import { cosine } from './embedding'
import { type Grade, grade } from './grade'

const FIXTURES = join(__dirname, '..', '..', 'test-fixtures', 'ranker')
const ROWS = join(FIXTURES, 'rows.json')
const LABELS = join(FIXTURES, 'labels.json')
const BASELINE = join(FIXTURES, 'baseline.json')
const REPORT = join(__dirname, '..', '..', 'test-results', 'ranker-quality.md')
const MODELS = join(homedir(), '.doty', 'models')
const EMBEDDER = join(MODELS, 'embeddinggemma-2')
const APP_DB = join(homedir(), '.doty', 'doty.db')

interface Row {
  id: string
  transcript: string
  candidates: Array<{ path: string; description: string }>
}
interface Label {
  id: string
  picked: string | null
  rejects: string[]
  /** False when the DM picked a library track that was not among the twenty. */
  offered?: boolean
}

const hasModel = fs.existsSync(join(MODELS, 'd1-omni-text.onnx'))
const ready = fs.existsSync(ROWS) && fs.existsSync(LABELS) && hasModel

/** What one ranker did on the labelled rows, plus what it cost to ask. */
interface Scored {
  probabilities: Map<string, number[]>
  grade: Grade
  /** Mean milliseconds per moment, documents assumed already indexed. */
  msPerRow: number
}

/**
 * The rows each ranker was most sure about, matched k for k, and how many of
 * those it got right. Comparing at a fixed act count is the only fair way to
 * ask "would this switch on the right moments", because the two scales are not
 * comparable: a softmax over 20 options is not a cosine.
 */
function acted(gradeResult: Grade, k: number) {
  const rows = [...gradeResult.details].sort((a, b) => b.topProbability - a.topProbability).slice(0, k)
  const right = rows.filter((row) => row.pickedRank === 1).length
  return { acted: rows.length, right }
}

describe.skipIf(!ready)('ranker quality', () => {
  const rows: Row[] = ready ? JSON.parse(fs.readFileSync(ROWS, 'utf8')) : []
  const labels: Label[] = ready ? JSON.parse(fs.readFileSync(LABELS, 'utf8')) : []
  const byId = new Map(rows.map((row) => [row.id, row]))
  /** The model's order per row, kept for the suggestion-list measurement below. */
  const modelOrder = new Map<string, string[]>()
  let model: D1Omni

  beforeAll(async () => {
    model = await D1Omni.load(MODELS, 'd1-omni-text.onnx', ['cpu'])
  }, 300_000)

  /** One model pass per labelled row; the grading itself is pure and tested. */
  async function modelPasses(): Promise<Scored> {
    const probabilities = new Map<string, number[]>()
    const started = performance.now()
    let asked = 0
    for (const label of labels) {
      const row = byId.get(label.id)
      if (!row || label.picked === null) continue
      probabilities.set(
        label.id,
        await model.rank(
          row.transcript,
          'Qual destas músicas se adequa melhor ao momento atual da sessão?',
          row.candidates.map((c) => c.description),
        ),
      )
      modelOrder.set(
        label.id,
        row.candidates
          .map((c, i) => ({ path: c.path, p: probabilities.get(label.id)![i] }))
          .sort((a, b) => b.p - a.p)
          .map((entry) => entry.path),
      )
      asked++
    }
    return {
      probabilities,
      grade: grade({ rows, labels, probabilities }),
      msPerRow: asked === 0 ? 0 : (performance.now() - started) / asked,
    }
  }

  /**
   * The alternative: the same descriptions the model reads, embedded and
   * compared to the transcript. No judgement, no pass over twenty options —
   * exactly what the retrieval index already answers for the search box.
   */
  async function cosinePasses(): Promise<Scored> {
    const embedder = await loadEmbedder(EMBEDDER)
    const cache = new Map<string, Float32Array>()
    const probabilities = new Map<string, number[]>()
    const started = performance.now()
    let asked = 0
    for (const label of labels) {
      const row = byId.get(label.id)
      if (!row || label.picked === null) continue
      const missing = row.candidates.filter((c) => !cache.has(c.description)).map((c) => c.description)
      if (missing.length > 0) {
        const vectors = await embedder.embedDocuments(missing)
        for (const [i, text] of missing.entries()) cache.set(text, vectors[i])
      }
      const query = await embedder.embedQuery(row.transcript)
      probabilities.set(
        label.id,
        row.candidates.map((candidate) => cosine(query, cache.get(candidate.description)!)),
      )
      asked++
    }
    return {
      probabilities,
      grade: grade({ rows, labels, probabilities }),
      msPerRow: asked === 0 ? 0 : (performance.now() - started) / asked,
    }
  }

  /** Every track the labelled rows show: the pool the index is asked over. */
  function labelledPool(): Set<string> {
    const paths = new Set<string>()
    for (const row of rows) for (const candidate of row.candidates) paths.add(candidate.path)
    for (const label of labels) if (label.picked && label.picked !== 'none') paths.add(label.picked)
    return paths
  }

  /** The stored index vectors for every one of them. */
  function indexVectors(): Map<string, Float32Array> {
    const pool = labelledPool()
    const db = new Database(APP_DB, { readonly: true })
    const stored = db.prepare('select path, vector from track_vectors where model = ?').all(RETRIEVAL_KEY) as Array<{
      path: string
      vector: Buffer
    }>
    db.close()
    const vectors = new Map<string, Float32Array>()
    for (const entry of stored) {
      if (!pool.has(entry.path)) continue
      const copy = new Float32Array(entry.vector.byteLength / 4)
      entry.vector.copy(Buffer.from(copy.buffer))
      vectors.set(entry.path, copy)
    }
    return vectors
  }

  /**
   * How often the DM's pick is on the first screen — the five cards the column
   * shows — for the model's order alone and for the interleaved one the app now
   * ships. Uses the stored index vectors, which is what `librarySearch` reads.
   */
  async function suggestionCoverage(): Promise<{ model: number; interleaved: number; asked: number } | null> {
    if (!fs.existsSync(APP_DB) || !embedderAvailable(EMBEDDER)) return null
    const vectors = indexVectors()
    const embedder = await loadEmbedder(EMBEDDER)
    const hits = { model: 0, interleaved: 0, asked: 0 }
    for (const label of labels) {
      const row = byId.get(label.id)
      const order = modelOrder.get(label.id)
      if (!row || label.picked === null || label.picked === 'none' || !order) continue
      hits.asked++
      const query = await embedder.embedQuery(row.transcript)
      const nearest = [...vectors.entries()]
        .map(([path, vector]) => ({ path, score: cosine(query, vector) }))
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.path)
      if (order.slice(0, 5).includes(label.picked)) hits.model++
      if (interleave(order, nearest, 20).slice(0, 5).includes(label.picked)) hits.interleaved++
    }
    return hits
  }

  it('grades both rankers on the same rows', async () => {
    if (labels.every((l) => l.picked === null)) {
      console.log('[ranker] no usable labels yet')
      return
    }

    const fromModel = await modelPasses()
    const fromCosine = await cosinePasses()
    const pct = (v: number) => `${(v * 100).toFixed(1)}%`

    // The column the DM actually scans. The index is asked over every track the
    // labelled rows show, which is what `librarySearch` answers with, and the two
    // orders are interleaved exactly as `rankTracks` ships them.
    const coverage = await suggestionCoverage()

    // Matched act count: whichever ranker is surest of the same few moments.
    const actCount = Math.max(1, Math.round(fromModel.grade.ranking.n / 3))
    const modelActed = acted(fromModel.grade, actCount)
    const cosineActed = acted(fromCosine.grade, actCount)

    const table = (name: string, scored: Scored, act: { acted: number; right: number }, precision?: string) => [
      `| ${name} | ${pct(scored.grade.ranking.top1)} | ${pct(scored.grade.ranking.top3)} | ${precision ?? (scored.grade.ranking.precisionAt9 === null ? 'never' : pct(scored.grade.ranking.precisionAt9))} | ${scored.msPerRow.toFixed(0)} ms | ${act.right}/${act.acted} |`,
    ]

    const report = [
      '# Ranker quality',
      '',
      `Labelled rows: ${labels.filter((l) => l.picked !== null).length}`,
      '',
      '## Ranking — given the twenty, did it choose well?',
      '',
      'Both rankers see the same candidates and the same transcript. `acted` is',
      `the ${actCount} moments each one was most sure about, matched k for k, and how`,
      'many of those actions were the DM’s pick.',
      '',
      '| ranker | top-1 | top-3 | precision @ ≥0.9 | per moment | acted right |',
      '| --- | --- | --- | --- | --- | --- |',
      ...table('decision model', fromModel, modelActed),
      ...table('embeddings (cosine)', fromCosine, cosineActed, '—'),
      '',
      'A cosine is a distance, not a probability: the ≥0.9 column applies to the',
      'model only, and cosine is compared on order and on the matched act count.',
      '',
      coverage
        ? [
            '## The first screen — is the pick among the five cards?',
            '',
            '| order the column shows | pick in top-5 |',
            '| --- | --- |',
            `| model only | ${coverage.model}/${coverage.asked} |`,
            `| model + index, interleaved | ${coverage.interleaved}/${coverage.asked} |`,
            '',
            'This is what `rankTracks` ships: the judge keeps the first card, the index',
            'fills the ones after it, and autopilot still reads only the top entry.',
            '',
          ].join('\n')
        : '',
      '## Retrieval — were the twenty the right ones?',
      '',
      '| ranker | picks made | offered by the prefilter | recall misses |',
      '| --- | --- | --- | --- |',
      `| decision model | ${fromModel.grade.retrieval.n} | ${pct(fromModel.grade.retrieval.share)} | ${fromModel.grade.retrieval.misses} |`,
      `| embeddings (cosine) | ${fromCosine.grade.retrieval.n} | ${pct(fromCosine.grade.retrieval.share)} | ${fromCosine.grade.retrieval.misses} |`,
      '',
      'The prefilter runs before either ranker, so its misses are identical; they',
      'are listed once below. No ranking change can fix them.',
      '',
      fromModel.grade.retrieval.misses === 0
        ? 'No recall misses: every pick was among the twenty.'
        : `Never offered:\n${fromModel.grade.retrieval.missTracks.map((t) => `- ${t}`).join('\n')}`,
      '',
      '## Abstention — "nothing here fits"',
      '',
      `Decision model: ${fromModel.grade.abstention.n} rows at ${fromModel.grade.abstention.meanTop.toFixed(3)}`,
      '',
      `Embeddings: ${fromCosine.grade.abstention.n} rows at ${fromCosine.grade.abstention.meanTop.toFixed(3)}`,
      '',
      'A high mean here is the dangerous case: the ranker wanted to act on a',
      'scene where nothing in the library suited.',
      '',
      '## Per example',
      '',
      '| example | your pick ranked | model top pick | model p | cosine top pick | cosine p |',
      '| --- | --- | --- | --- | --- | --- |',
      ...fromModel.grade.details.map((d) => {
        const other = fromCosine.grade.details.find((c) => c.id === d.id)
        return `| ${d.id} | ${d.pickedRank === 0 ? 'not found' : `#${d.pickedRank}`} | ${d.topPath?.split('/').pop() ?? '—'} | ${(d.topProbability * 100).toFixed(0)}% | ${other?.topPath?.split('/').pop() ?? '—'} | ${other ? other.topProbability.toFixed(2) : '—'} |`
      }),
      '',
    ].join('\n')

    fs.mkdirSync(join(__dirname, '..', '..', 'test-results'), { recursive: true })
    fs.writeFileSync(REPORT, report)
    console.log(report)

    // The gate stays on the shipped ranker: a switch is a decision for a human
    // reading the table above, not something this test should enable on its own.
    if (process.env.RANKER_UPDATE_BASELINE === '1') {
      fs.writeFileSync(
        BASELINE,
        `${JSON.stringify({ top1: fromModel.grade.ranking.top1, top3: fromModel.grade.ranking.top3, recall: fromModel.grade.retrieval.share }, null, 2)}\n`,
      )
      return
    }
    if (!fs.existsSync(BASELINE)) return

    const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as { top1: number; recall: number }
    // A regression of more than five points is a change in behaviour, not noise.
    expect(fromModel.grade.ranking.top1).toBeGreaterThan(baseline.top1 - 0.05)
    expect(fromModel.grade.retrieval.share).toBeGreaterThan(baseline.recall - 0.05)
  }, 600_000)
})

if (!embedderAvailable(EMBEDDER)) {
  // Not a failure: the cosine half of the report needs the embedder installed.
  console.warn(`[ranker] ${EMBEDDING_MODEL} is not installed; cosine will not run`)
}
