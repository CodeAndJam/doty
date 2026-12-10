# AGENTS.md — Doty Development Guide

## Commit Convention

This project uses [Conventional Commits](https://www.conventionalcommits.org/).
Every commit message **must** follow this format:

```
<type>(<scope>): <short description>

[optional body]

[optional footer: BREAKING CHANGE: ...]
```

### Types

| Type | When to use |
|---|---|
| `feat` | New feature (triggers minor version bump) |
| `fix` | Bug fix (triggers patch version bump) |
| `perf` | Performance improvement (triggers patch) |
| `refactor` | Code change that is neither a fix nor a feature |
| `chore` | Build process, tooling, dependency updates |
| `docs` | Documentation only |
| `test` | Adding or fixing tests |
| `ci` | CI/CD pipeline changes |
| `style` | Formatting, whitespace (no logic change) |

A `BREAKING CHANGE:` footer or `!` after the type (e.g. `feat!:`) triggers a **major** version bump.

### Examples

```
feat(soundboard): add keyboard shortcuts for playback
fix(asr): handle empty transcript from sherpa-onnx
chore(deps): bump sherpa-onnx-node to 1.13.0
feat!: replace sidecar with native sherpa-onnx-node

BREAKING CHANGE: Python sidecar is no longer required
```

## Branching

- `main` — production-ready code. Every merge triggers a release.
- Feature branches: `feat/<short-name>`
- Bug fix branches: `fix/<short-name>`
- Chore branches: `chore/<short-name>`

## Pull Requests

- PR titles must also follow Conventional Commits format (used as the squash commit message).
- Keep PRs focused — one logical change per PR.
- All checks must pass before merging.

## Release Process

Releases are **fully automated**. On every push/merge to `main`:

1. [`release-please`](https://github.com/googleapis/release-please) reads commit history and bumps the version in `package.json` following semver.
2. It opens (or updates) a Release PR with a generated `CHANGELOG.md`.
3. When the Release PR is merged, `release-please` creates a GitHub Release and tag.
4. The `build-dmg` workflow triggers on the new tag, builds the macOS DMG via `electron-builder`, and uploads it as a release asset.

**You never manually edit `CHANGELOG.md` or bump versions in `package.json`.**

## Task Tracking

Maintain a `TODO.md` file at the project root to track pending work, known issues, and planned features. Update it as tasks are completed or new ones are identified. This file serves as a lightweight project board for contributors and AI agents.

## Product Intent

**A DM should never have to touch Doty mid-session.** Music and SFX follow the
table on their own: the right mood, the right transition moment, no whiplash,
no vocals over narration, no silence between tracks. Every recommendation and
autopilot change is judged against that, not against "did the model run".

Concretely, when changing anything in the recommendation or playback path:

- **The DM's attention is the scarce resource.** A suggestion the DM has to act
  on, a track they have to skip, or a switch they have to time by hand is a
  defect, even when the model was correct.
- **Never embarrassing beats clever.** A confident wrong SFX, a vocal track over
  a monologue, or a mid-scene hard cut costs more than a missed opportunity.
  When unsure, keep playing.
- **Prefer changing at boundaries.** The next track is chosen before the current
  one ends. Mid-track changes are the exception, for categorical scene changes
  only, and need a higher bar than a boundary change.
- **Degrade, never block.** Missing model, missing metadata or an unfamiliar
  language must fall back to keyword/energy matching with the mode visible in
  the UI. Nothing in this path may stop playback or hide suggestions.
- **Measure the goal.** Overrides per session and time-to-first-manual-pick are
  the KPIs. Thresholds and heuristics change only against real session data (see
  `test-fixtures/` and the eval items in `TODO.md`), never on intuition.
- **Everything local.** No telemetry, no cloud calls; network use is model
  downloads, the release check (`docs/adr/0006-updates-without-a-developer-id.md`)
  and the DM's own Home Assistant on their own network — LAN or tailnet, never a
  public address (`docs/adr/0004-home-assistant-on-the-lan.md`).

## Contracts before you grep

- **An IPC channel is declared once** in `electron/ipc.ts`, with its argument
  shape in `electron/ipc-schema.ts`, and then appears in `electron/preload.ts`,
  `src/types.ts` and a handler in `electron/main.ts`. Five files, no exceptions.
  The schema file is main-only: it imports Effect, and the preload must not.
- **Every path names its space**: relative inside the music folder, absolute
  everywhere else (effects, sessions). Mixing the two is the defect behind most
  of the library bugs; `docs/ARCHITECTURE.md` has the diagram and the rules.
- **The architecture is written down** in `docs/ARCHITECTURE.md`: audio to
  transcript, transcript to a cue, library to search, and the data model.
- **Review reads `CODING_STANDARDS.md`** for the judgement calls a check cannot
  make.
- **A feature's spec is a file**, `docs/specs/<name>.md`, committed with the
  branch and linked from the PR. A handoff in a temp directory is not a spec:
  the next agent cannot find it.

## Local Development

Dependencies are held for **10 days** after publish before adoption
(`minimumReleaseAge` in `pnpm-workspace.yaml`). Bump a version only when it is
older than that; security fixes can be exempted with `minimumReleaseAgeExclude`.

`pnpm dev` in a git worktree uses its own profile (`~/.doty/profiles/<name>`),
so several checkouts can run at once; `DOTY_PROFILE=<name>` overrides it and
downloaded models stay shared in `~/.doty/models`. Worktrees live wherever they
were created (`~/Git/…` or the harness's own root): `git worktree list` is the
index, each has its own profile (`pnpm dev` derives one from the worktree path), and
`pnpm profile:prune` clears the test profiles that killed runs left behind. It
trusts the `.ephemeral` marker the harness writes, so a hand-named profile is
never deleted; profiles created before that marker are not collected.

Running the app yourself:

- **Launch with an isolated profile** — `DOTY_PROFILE=<name> pnpm dev`. The
  default profile belongs to the DM, and a second instance contends for it.
- **Signal only the process you started.** Stop it by pid or through the
  Playwright handle; a pattern kill ends the DM's session too.
- **Verify a UI slice with `pnpm test:e2e`.** Specs run one at a time (each
  launches its own app); `DOTY_E2E_HIDE_WINDOW=1` runs them without a window.
  Playback is muted by default so the suite is silent; `DOTY_E2E_MUTE=0` hears it.
  Copy the temp-profile harness in `e2e/library-search.spec.ts` for a new spec;
  one that touches the real profile must restore the folder/model in `finally`
  (`scripts/forbidden-apis.mjs` refuses a spec that does not).
- **Check the lights against a real Home Assistant** with
  `HA_LIVE=1 HA_URL=… HA_TOKEN=… npx vitest run electron/home-assistant-live.test.ts`.
  It picks the Area, writes one light and puts it back; `pnpm check` never runs it.
- **Measure resources with `pnpm footprint`** before touching the model path.
  It gates idle memory, CPU and decision latency against the last quiet run on
  the same Mac (`test-fixtures/footprint/baseline.json`, keyed by hardware);
  `pnpm footprint:baseline` re-records on a quiet Mac. A busy machine is
  measured but not gated.
- **`pnpm check` is the whole check**: lint, forbidden APIs, both typechecks,
  tests, then `build` and `verify:build` — the same sequence CI runs. A check
  that skips the build misses the failures only the bundle can show (a worker
  path under `chunks/`, a dependency that must not reach the preload).

```bash
# Install deps and rebuild native addons
npm install

# Run in dev mode
npm run dev

# Build production bundles
npm run build

# Package DMG locally (requires macOS)
npm run dist
```

## Native Addons

`better-sqlite3` is a native addon and is rebuilt against Electron's Node.js version by the `postinstall` script using `electron-rebuild`. `transcribe-cpp` ships prebuilt libraries instead: they are unpacked from the asar and resolved from `Resources/transcribe-cpp` at runtime, so nothing compiles for STT.

If you see a `NODE_MODULE_VERSION` mismatch error, run:

```bash
pnpm run rebuild
```

## Model Files

- Default STT: Cohere Transcribe 2 Nano GGUF Q8_0 (~528 MB, recommended in Settings); Cohere Transcribe 2 2B Q8_0 (~2.35 GB) is the larger-accuracy option. Parakeet Ultra (~740 MB) and Nemotron 3.5 Streaming (~716 MB, low-latency) remain selectable. Downloaded to `~/.doty/models/`. Requires transcribe-cpp ≥0.6.0 (`cohere_v2` family).
- Decision model: `d1-omni-600M` exported to ONNX (~1.4 GB), fetched once from the `models-v1` release and run in a worker thread, never on the Electron main thread.
- Embedder: EmbeddingGemma-2-300M (ONNX q4, ~380 MB) from `onnx-community/embeddinggemma-2-ONNX`, downloaded on first use. Semantic search and the audio lane verdict degrade to keywords/duration when it is absent.

These are never committed to the repository.
