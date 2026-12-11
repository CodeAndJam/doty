# Retrieval is text-first; the ranker's problem is what it reads

The eval settled this before we built anything expensive. On 26 labels over 50
pt-PT examples: **top-1 0/24, top-3 25%, precision@0.9 never reached**, and the
prefilter **offered 92% of the DM's picks**.

Two conclusions follow, and they point in opposite directions from where the
interesting technology is.

**Retrieval is not the bottleneck.** If 92% of the right answers were already
among the twenty candidates, a better retriever cannot move top-1. So the audio
half of EmbeddingGemma 2 — genuinely capable of embedding a track's sound — is
not the next change, however appealing it is.

**The description is the bottleneck.** Every option reads `Combat/Boss/The Enemy
— Music, 120 BPM, energy 1.0`. The `genre` column says `"Music"` on 24 tracks,
the tag table is empty, and nothing in the text says whether a track has singing,
brass, drums or a drone. The model is being asked to judge a soundtrack from a
filename.

Status: accepted

## Considered Options

- **Audio embeddings first** (`audio_encoder_q4.onnx`, 189 MB, shared space with
  text). Rejected for now, not forever: it improves *recall*, and recall was
  measured at 92%. It becomes the right change the moment a retrieval miss shows
  up in the eval, and the vector store already keys by model name, so switching
  is a re-index rather than a migration.
- **Enrich the description first** (loudness, onset rate, an instrumental flag,
  hand tags). Accepted. These are the attributes a DM actually hears, and they
  land directly in the text the ranker reads — the one input we know is thin.
- **Let the vector ordering decide.** Rejected: a chase query ranks *Ice Cavern*
  above *Heroics - Before The Storm* because the words match, while the ranker
  can see 120 BPM and energy 1.0. Cosine is for recall; the model is for
  judgement.

## Consequences

- The keyword/energy-band prefilter stays as the floor, and so does the band
  guarantee from ADR 0002 — a single mood word once hid every calm track.
- `describeTrack` now drops genre values that appear on everything (`"Music"`,
  `"Unknown"`), because a token that never varies costs budget and carries none.
- The next measurable milestone is beating **0/24 top-1** without losing the
  **92% offered**. Anything that does not move one of those two numbers is
  decoration.
- Audio embeddings remain on the board for retrieval with their trigger written
  down: a retrieval miss in the eval, not a hunch.

## Update (2026-11-15)

The audio encoder was validated and shipped for **classification**, not
retrieval, so this decision stands unchanged. The mel contract came from the
export's `preprocessor_config.json` (128 bins, 512-point FFT, 320/160
window/hop, semicausal padding) and matches `Gemma4AudioFeatureExtractor` frame
by frame. One track is two passes: `audio_encoder_q4` → `audio_features` → the
fused graph → 768-d, the same space as text.

It classifies music vs effect only in the 20–45 s band. On the real library it
is right on every confident decision at or below 45 s (5/5), wrong on eight long
ambience cues (a campfire sounds like an effect), and audio–audio similarity is
strong (0.92–0.96) while audio↔text is weak (~0.65 to both queries). That is why
it does not reorder retrieval: the cross-modal alignment is the fragile part.
See `test-results/audio-sfx.md`.

## Update (2026-11-17) — retrieval is now the search default

“Let the vector ordering decide” stays rejected for *recommendation*: the model judges which track
fits the moment, and cosine only decides what enters the candidate list. Browse search is a
different question — findability, not judgement — so the library's `search` answers semantically
when every track on the lane has a vector, and falls back to text when the index is incomplete or
the model is not installed. Exact name/tag matches stay pinned ahead of the ordering, because a
match is a fact and not an opinion.

The SFX index is built from names, categories and tags, never from the audio encoder: the
cross-modal alignment above (~0.65) is too weak to be a default. Folders remain in `describeTrack`
as scene taxonomy even though the lane is a label — the path still names the DM's own vocabulary.

## Update (2026-12-11) — cosine joins the suggestion list, never the judgement

The decider and the index were graded on the same 26 labelled rows, matched for
cost (`pnpm ranker:eval`). Cosine is **worse as a judge** — top-1 22.7% against
the model's 31.8%, and of the moments each was most sure about, 2 of 7 actions
were the DM's pick against 4 of 7 — and **better as a list**: its top-3 contains
the pick 50% of the time against 31.8%. So the model keeps the first card and the
judgement, and the index fills the cards after it; the DM's pick is on the first
screen 10 times in 26 instead of 7. See `docs/specs/embedding-suggestions.md`.

The prefilter stays keyword-first. Merging the index into its twenty slots was
measured too and lost recall (21/26 offered against 22/26), and every
slot-for-slot replacement did worse still. The union of the two lists offers all
26 picks, so the ceiling here is the twenty baked into the exported graph, not
the matcher: a re-export at 28–32 options is the change that would move recall,
and it should be judged on its own.

