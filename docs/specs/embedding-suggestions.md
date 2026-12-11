# The suggestion list carries two orders, the model's and the index's

## Problem

The column the DM reads was one authority's opinion. `rankTracks` asked the
decision model once and used its order as the whole list; the retrieval index
that already backs the search box was never consulted, even though every track
has a vector and the query is the same transcript.

Measured on the 26 labelled rows (`pnpm ranker:eval`):

| order | DM's pick in the top five |
| --- | --- |
| model only | 7 / 26 |
| index only (cosine) | 10 / 26 |
| interleaved, model first | 10 / 26 |

The model is the better *judge* — asked which moments to act on, it was right
4 times out of 7 against cosine's 2 — but it is the worse *list*: its top-3 hit
rate is 31.8% against cosine's 50%. It commits to one answer and stops being
useful after it.

## Change

`rankTracks` gains an optional `similar` dependency: the index's order for the
same words, nearest first. When it answers, the displayed list alternates the
two orders, model first, with no duplicate. `useRanker` supplies it from
`librarySearch(text, 'music', INDEX_DEPTH)`.

What does not change:

- The first card is still the model's first pick, and `confidence` is still its
  probability, so the director's policy and the legacy autopilot read exactly
  what they read before.
- Probabilities stay the model's; an index-only card shows no share.
- A lane that is not fully embedded returns `mode: 'text'`, which is not a
  recall layer, so the list falls back to the model's order alone.
- An effect can never be a bed: index hits outside the playable list are dropped.

## Cost

The index lookup runs in `Promise.all` with the decision pass, so the added
wall clock is zero unless the index is the slower of the two, and it is queried
only when a model answer exists. It is one `embedQuery` plus a cosine over the
lane — the same work the search box does on every keystroke.

## Non-goals

- Replacing the decider with cosine. Measured worse: 22.7% top-1 against 31.8%,
  and 2 of 7 acted moments right against 4 of 7.
- Merging the index into the 20-slot *prefilter*. Measured worse: 21/26 offered
  against the keyword list's 22/26, and every slot-for-slot replacement lost
  recall. The union of both lists covers all 26 picks, but it needs more than 20
  slots, which is a re-export of the graph, not a prefilter change.

## Verification

`pnpm ranker:eval` grades both rankers on the same rows and prints the
first-screen table above. `src/test/lib/rankTracks.test.ts` covers the
alternation, the effect filter, and a failing or absent index.
