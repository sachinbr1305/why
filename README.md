<p align="center">
  <img src="./docs/why-logo.svg" alt="why logo" width="84" height="84" />
</p>

<h1 align="center">why</h1>

<p align="center"><strong>Git records what changed. <code>why</code> keeps the evidence for why it changed.</strong></p>

<p align="center">
  <a href="https://github.com/sachinbr1305/why/releases/latest"><img src="https://img.shields.io/github/v/release/sachinbr1305/why?color=34d399" alt="Latest release" /></a>
  <a href="https://github.com/sachinbr1305/why/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/sachinbr1305/why/ci.yml?branch=main&label=CI" alt="CI status" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-38bdf8" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-a78bfa" alt="Node 20+" />
</p>

`why` is a local-first CLI that connects design decisions to AI coding-agent edits. It records decisions in readable Markdown, captures structured task evidence, and fingerprints the actual staged Git diff in a change capsule.

> **Illustrative visuals** using synthetic sample data. This project is a CLI, not a graphical app.

![Animated why workflow demo]
https://github.com/user-attachments/assets/dea3435c-a16c-4e1f-9570-a1becb3ab035



![How why attaches provenance to Git](./docs/why-architecture.svg)

![Illustrative why Git-level CLI review preview in a terminal](./docs/why-cli-preview.svg)

### Narrated explainer video (2m 24s, 1080p, neural voice)

[![Animated preview of the 8-scene why explainer video — click for full video with neural voiceover](./docs/why-explainer.gif)](./docs/why-explainer.mp4)

> GitHub READMEs auto-play `.gif` and `.svg` inline, not raw `.mp4` files committed to a repo.
> **Click the animation above** (or [download `docs/why-explainer.mp4` — 6.9 MiB](./docs/why-explainer.mp4)) for the full 1080p narrated version, or [listen to audio only (`docs/why-explainer.mp3`, 1.1 MiB)](./docs/why-explainer.mp3).

<details>
<summary>Read transcript</summary>

> Meet `why`. AI coding agents can write hundreds of lines of code while you are away. Git diff tells you what changed, but understanding why those changes were made is a completely different problem. `why` is a local-first, zero-dependency CLI that sits right beside Git. It records your design decisions in readable Markdown, captures task requests and evidence, and fingerprints the exact staged Git diff with SHA-256. Each commit links back to its capsule with a standard `Why-Change` trailer, so provenance survives ordinary rebases and works with plain Git. With `why recap`, see what agents did while you were away. With `why blame`, jump straight from any line to its decision. With `why show --diff`, inspect a PR-ready net diff alongside its rationale. With `why search`, find why a concept exists across your whole history. And with `why audit` and `why doctor`, verify trailers and guardrails across any repository of any size. Git records what changed. `why` keeps the evidence for why.

</details>

`why` complements Git; it does not replace Git, code review, tests, or engineering judgment. An agent's explanation is evidence, not proof; a review acknowledgement is not test success or release approval.

## What Git does, and what `why` adds

| Git is authoritative for | `why` adds |
|---|---|
| File snapshots, diffs, branches, merges, and commit history | The task goal, requests, decisions, and edit evidence associated with a change |
| Commit identity and authorship | Lightweight design decisions, including rationale and alternatives |
| Reviewing source changes | A capsule hash of the staged diff and explicit review freshness checks |
| Sharing code history | A `Why-Change` commit trailer that connects code history to its capsule |

Use Git to answer **what is in the code and how it changed**. Use `why` to navigate **what was asked, what decisions were made, and which observed events relate to the diff**. Git remains authoritative for code.

## Requirements and install

- Node.js 20+
- Git for the task/capsule workflow. Transcript import and decision records also work without Git.

For development, from this repository:

```powershell
npm link
why --help
git why --help
```

Or run the cross-platform installer to register both `why` and **`git why`** directly with Git (like `git-lfs`):

```powershell
# Windows (PowerShell)
.\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh
```

Or run it without installing:

```powershell
node .\bin\why.js --help
```

## How `why` looks in your Git graph

```mermaid
flowchart LR
  M0["main: a1b2c3d (base)"] --> F1["feat/retries: e4f5a6b\n+ src/api.js\n+ .why/changes/C-101.json\nWhy-Change: C-101"]
  M0 --> F2["feat/auth: b7c8d9e\n+ src/auth.js\n+ .why/changes/C-202.json\nWhy-Change: C-202"]
  F1 --> R1["rebase onto main\nnew SHA: 99aa11b\nWhy-Change: C-101 kept"]
  F2 --> M1["PR / merge into main"]
  R1 --> M1
  M1 --> REV["human review receipt\n.why/reviews/C-101/r1.json\n(SHA-256 of src/api.js)"]
```

### Quick answers for first-time users

| Question a user asks | Direct answer / command |
|---|---|
| **Where does `why` actually live?** | Plain files in `.why/` (`decisions/`, `changes/`, `links/`, `reviews/`) plus a `Why-Change: <C-ID>` trailer on the Git commit message. Unfinished task logs stay in ignored `.why/work/`. |
| **How do I see what changed *and* why?** | Run `why show HEAD --diff` (or `--format md` to paste straight into a PR description). |
| **I'm staring at one weird line — why is it here?** | Run `why blame src/api.js:12`. It runs `git blame -L`, finds the commit's `Why-Change` trailer, and prints its goal & linked decisions. |
| **I just came back — what did agents do while I was away?** | Run `why recap --since 24h` to see recent changes, decisions, abandoned tasks, stale reviews, and audit issues. |
| **Where did we ever talk about retries / backoff?** | Run `why search "backoff"` across all decisions, goals, requests, file paths, remarks, and reported tests. |
| **What if a *new* agent edits a file without running `why`?** | Nothing is faked: the new commit shows `[no capsule]` in `why audit`, `why blame file:line` reports no trailer, and any earlier review receipt on that file flips to `stale` / `needs re-review`. |
| **How do I check everything with plain Git (no `why` CLI)?** | `git log --format="%h %s [%(trailers:key=Why-Change,valueonly,separator=,)]"` or `git log --grep="^Why-Change: C-" --oneline`. |
| **What if I want `.why/` kept private?** | Add `.why/` to your repo's `.gitignore` — everything still works locally on your machine with zero network calls. |

## Recommended Git-native workflow

Run inside a Git project with a clean code worktree:

```powershell
why init

$decisionOutput = why decision add --title "Bound retries" --context "Transient failures can hang a request." --decision "Retry a limited number of times with backoff." --rationale "Improve resilience without unbounded latency."
$decisionId = ($decisionOutput | Select-Object -First 1).Split(' ')[0]

$taskOutput = why start --goal "Implement bounded retries" --agent "Claude Code"
$taskId = ($taskOutput | Select-Object -First 1).Split(' ')[0]

# The agent or its adapter records these events as it works.
why record $taskId --type request --text "Keep retries bounded."
why record $taskId --type decision --decision-id $decisionId --text "Use exponential backoff with a fixed attempt limit."
why record $taskId --type edit --path "src/api.js" --tool "Edit" --step "tool-call-17" --text "Apply the bounded retry helper."

# After running tests, record their outcome; this is reported evidence, not independently verified.
why record $taskId --type test --command "npm test" --exit-code 0 --scope "unit suite"

# Stage intended code changes before finishing.
git add -- src/
$finishOutput = why finish $taskId
$changeId = ($finishOutput | Select-Object -First 1).Split(' ')[0]

# Commit the capsule alongside code; the trailer survives ordinary rebases.
git add -- .why/decisions/ .why/changes/$changeId.json
git commit -m "Add bounded retries" -m "Why-Change: $changeId"

why verify $changeId
why show $changeId
why diff $changeId

# After inspecting the code and checks:
why review mark $changeId
```

`why init` creates `.why/` in the current folder (or the optional directory argument). Other commands search the current directory and its parents. `why start` records the current commit and requires a clean code worktree. It refuses parallel active tasks in the same worktree; use a separate Git worktree for concurrent agents. `why finish` requires all intended code changes to be staged and no unstaged or untracked code, then fingerprints that exact staged diff.

The agent or an adapter must call `why record` for live task events; the CLI does not secretly observe every tool call. Use `why capture` as a fallback for completed sessions.

### Practical review loop

1. Record meaningful design choices with `why decision add`; small implementation details do not need an ADR.
2. Start a task and record requests, decisions, edits, and test runs as they happen.
3. Stage the final code diff and run `why finish`. Paths and the patch hash come from Git, not the agent's summary.
4. Commit the capsule with the `Why-Change: <C-ID>` trailer. `why verify` and `why log` find commits by that trailer, including after rebases that preserve commit messages.
5. Compare `why diff` with the code and inspect tests, then run `why review mark`. This self-attestation records hashes of current files; it cannot prove that a person inspected them or certify correctness.

## FAQ and design choices

### Does `why` replace Git?

No. Git remains authoritative for code, branches, merges, and commits. `why` adds a small record that connects intent and selected evidence to a fingerprinted Git patch.

### Why use a commit trailer instead of a Git note?

`Why-Change: <C-ID>` is a conventional key-value trailer in the commit message, so the change ID travels with the commit message and can be found with ordinary Git history searches. Git notes are also a valid alternative: they annotate Git objects without modifying them, but are stored in separate refs that teams need to distribute and merge. `why` chooses trailers for a straightforward, visible link; it does not claim trailers are universally better.

### Does the capsule prove the agent wrote every line or that the change is correct?

No. The SHA-256 fingerprint checks whether a Git patch matches the captured patch bytes. It does not prove authorship, intent, review, test execution, or correctness. Test outcomes entered with `why record` are caller-reported. Verify and review the code independently.

### Will verification always survive a rebase or squash?

The trailer can be found after a rebase if the commit message is preserved, and verification checks the commit's patch rather than assuming its old commit hash. The patch fingerprint is exact: conflict resolution or other patch changes can make verification fail even when the trailer remains. Preserve the trailer when squashing, then inspect the reported diff and resolve any mismatch deliberately.

### Does `why` capture every agent action or store full conversations?

No. Task events are recorded only when the agent or user calls `why record`. Transcript import is a manual fallback for supported Claude Code events or the documented JSONL format. The tool keeps selected evidence, not the full conversation; unsupported edits may be missing.

### Can several agents work at once?

Use a separate Git worktree for each active capsule. A worktree has one active task so staged changes cannot silently combine work from concurrent agents.

### Is this the same as agent observability?

No. Provider session tools can preserve conversational context within their supported surfaces, while OpenTelemetry's GenAI conventions define spans, metrics, and events for runtime telemetry. Those solve different problems and can complement `why`: this project focuses on a portable, repository-local link between selected intent/evidence and a Git patch. It is not a full transcript archive, tracing backend, or agent platform.

### What data leaves my machine?

Nothing is sent by this CLI: it makes no server or model calls. If `.why/` is committed or pushed, its selected requests, remarks, and patches become repository data. Review for secrets and sensitive content before sharing.

## Research and related approaches

This is a focused design comparison, not an exhaustive product survey (sources reviewed 2026-12-19):

| Approach | Strengths | Trade-offs / problems | How `why` relates |
|---|---|---|---|
| [Git commit trailers](https://git-scm.com/docs/git-interpret-trailers) | Travels automatically with `git push`/`pull` and rebases; zero daemons; searchable with plain Git. | Commit-level only by itself. | Used for `Why-Change: <C-ID>`, paired with `why blame file:line` and SHA-256 diff verification. |
| [Git notes (`git-ai`, `backstory`, `shift-log`)](https://git-scm.com/docs/git-notes) | Does not alter commit hashes; supports rich/line-level metadata under `refs/notes/*`. | Notes are **not** pushed/fetched by default, can be lost on server-side squash merges, and need sync hooks/daemons. | `why` avoids hidden refs for core links so provenance works with plain Git; keeps detailed records in `.why/`. |
| [SpecStory (`.specstory/history/`)](https://github.com/getspecstory/specstory) | Human-readable Markdown transcripts checked into Git; great for IDE/session history. | Full transcripts bloat repos, raise secret-exposure risk, and are not bound to the staged Git diff hash. | `why` stores compact selected evidence + patch SHA-256 + `why doctor` secret pattern warnings. |
| [Entire (`entire/checkpoints/v1` shadow branch)](https://github.com/entireio/cli) | Keeps `main` history clean while recording agent checkpoints on an isolated branch. | Requires syncing a separate branch and companion tooling; less visible in standard `git show`/`git log`. | `why` keeps one simple commit trailer visible in ordinary Git history and optional `excludePaths` guardrails. |
| [GitHub Copilot sessions](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) | Provider-managed conversation continuity across supported surfaces. | Tied to one vendor/surface. | `why` stays agent-neutral and repository-local. |
| [OpenTelemetry GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai) | Standardized runtime spans, metrics, and events for observability backends. | Runtime telemetry, not durable source-change review/provenance. | Complementary layer; `why` focuses on Git-linked intent, decisions, and review freshness. |

These sources support the design choices above; they do not establish that `why` is more secure or comprehensive than other tools.

## Commands

| Command | Purpose |
|---|---|
| `why init [directory]` | Initialize a project-local `.why/` store. |
| `why start --goal "..." [--agent "..."]` | Start one traceable task from the current Git commit. |
| `why record <T-ID> --type request\|decision\|edit\|test ...` | Append a structured event. Decisions accept `--decision-id`; edits accept `--path`, `--tool`, `--step`, and `--text`; tests accept `--command`, `--exit-code`, and optional `--scope`. |
| `why finish <T-ID>` | Require staged, clean code; write an immutable capsule containing the Git diff hash and changed paths. |
| `why abandon <T-ID> --reason "..."` | Close an unfinished task without creating a change capsule. |
| `why decision add --title "..." [--context "..."] [--decision "..."] [--rationale "..."]` | Record a design decision. Optional fields: `--alternatives`, `--consequences`, and `--status proposed\|accepted\|rejected\|superseded`. |
| `why capture <file.jsonl> [--format claude-code\|why-jsonl] [--label "..."] [--session-id ID]` | Import supported Claude Code evidence or agent-neutral `why-jsonl` events. |
| `why log [--limit N]` | Show decisions and captured changes in time order. |
| `why search <query> [--limit N]` | Search decisions, goals, requests, file paths, remarks, and reported tests to answer why something exists. |
| `why recap [--since 24h\|7d\|<date>]` | Summarize recent changes, decisions, abandoned tasks, review backlog, and commit audit status. |
| `why status` | Count changes needing review, including stale acknowledgements. |
| `why doctor` | Check store health, active guardrails, hooks status, task counts, and potential secret patterns across `.why/` (never prints matched values). |
| `why show <D-ID\|C-ID\|git-ref> [--diff] [--format text\|md]` | Inspect a decision, change, or Git commit. Pass `--diff` to pair each file's net Git diff with its remarks, and `--format md` for PR-ready Markdown. |
| `why blame <file[:line]>` | Show captured agent edits for a file, or resolve a single line via `git blame` to its `Why-Change` capsule. |
| `why review [C-ID]` | List changes awaiting review or re-review. |
| `why review mark <C-ID>` | Acknowledge the current snapshots of a change's files. |
| `why verify <C-ID>` / `why diff <C-ID>` | Verify or display the staged/committed Git diff against the capsule hash. |
| `why audit [rev-range] [--strict]` | Scan Git commits for `Why-Change` trailers and verify each linked capsule hash. |
| `why hooks [install\|status]` | Install or inspect non-blocking Git hooks that add and check `Why-Change` trailers. |
| `why link <D-ID> <C-ID>` / `why unlink <D-ID> <C-ID>` | Add or remove a decision link without rewriting captured evidence. |

Quote values that contain spaces. A decision field omitted on the command line is marked “Not recorded”; it is never generated.

## Agent-neutral JSONL fallback

For agents other than Claude Code, produce one JSON object per line and import it with `--format why-jsonl`:

```json
{"type":"session","sessionId":"session-123","agent":"Example Agent"}
{"type":"request","text":"Keep retries bounded."}
{"type":"edit","path":"src/retry.js","tool":"replace","sourceStep":"step-7","agentRemark":"I capped the retry count.","hunks":[{"oldStart":2,"oldLines":1,"newStart":2,"newLines":1,"lines":["-retry();","+retry({ maxAttempts: 3 });"]}]}
```

`path` should be relative to the initialized project. Edit events use unified-diff hunk fields. Unknown event types and malformed lines are skipped; unsupported edits and paths outside the project are reported. Do not send secrets or whole conversations when only relevant evidence is needed.

## Transcript fallback and current limits

`why capture` stores selected requests, nearby agent remarks, patch hunks, and a SHA-256 digest; it does not copy the full transcript. It excludes out-of-project and symlinked paths, caps transcript inputs at 100 MiB, deduplicates exact imports, and refuses changed snapshots of an already captured session to avoid duplicate history. Capture completed sessions once; incremental live imports are not implemented.

The Claude Code adapter supports `Edit`, `MultiEdit`, and `Write` results with `toolUseResult.structuredPatch`. It does not capture shell edits, deletes, renames, or every agent tool; compare with `git status` and `git diff`. Other agents can use the JSONL format, but no adapters are bundled yet.

Test events recorded by `why record` are explicitly **reported**, not independently executed or verified. The current CLI has no automatic agent-tool hooks, user identity, authorization, signatures, or policy enforcement. Git hooks installed by `why hooks install` are opt-in and non-blocking; they add missing `Why-Change` trailers for staged capsules and warn on mismatches without overwriting custom user hooks.

## When things can go wrong

| Risk | Current handling and remaining limit |
|---|---|
| An agent remark sounds convincing but is wrong | It is displayed as evidence, not fact; inspect code and tests. |
| A reviewed file changes later | Per-file SHA-256 snapshots mark the acknowledgement stale. Any byte change conservatively requires re-review. |
| Duplicate transcript import | Exact content hashes deduplicate; changed session snapshots are refused. |
| Parallel branches allocate the same decision ID | IDs include a timestamp and random suffix; edits to the same decision file can still conflict in Git. |
| A commit's hash changes after rebase | The `Why-Change` trailer is used instead of pinning one commit hash. A squash merge must preserve the trailer. |
| A commit contains unrelated changes | `why finish` fingerprints the staged diff, but the trailer cannot prove authorship of every hunk. Review the diff. |
| Shell commands or other tools changed files | The Claude importer is limited to supported edit tools. Compare against Git. |
| A test is assumed to have passed | Test events are reported evidence; `why` does not run or certify tests. |
| Prompt/code secrets are captured | Everything stays local; inspect records before committing or sharing `.why/`. |
| Acknowledgement is mistaken for identity or approval | Receipts record time and file hashes only; no identity, authorization, or release approval is implied. |

More trade-offs and follow-up ideas are in [docs/design.md](./docs/design.md).

## Configurable guardrails (any repo, any size)

`why init` writes optional `guardrails` defaults to `.why/config.json`. Existing `schemaVersion: 1` configs without a `guardrails` block continue to work with these same defaults:

```json
{
  "schemaVersion": 1,
  "createdAt": "2026-12-19T00:00:00.000Z",
  "guardrails": {
    "maxFilesPerCapsule": 100,
    "maxPatchBytes": 2097152,
    "maxEventTextChars": 2000,
    "excludePaths": ["dist/**", "coverage/**"],
    "warnOnPotentialSecrets": true
  }
}
```

- `excludePaths` keeps generated files, lockfiles, or unrelated monorepo paths out of capsule cleanliness checks and diff hashes (paths with `..` or absolute paths are ignored).
- `maxFilesPerCapsule`, `maxPatchBytes`, and `maxEventTextChars` are soft warning thresholds; Git diff execution uses a 64 MiB buffer so large diffs don't crash.
- `warnOnPotentialSecrets` warns during `why record` and `why doctor` when common token/key patterns appear — it prints pattern names and file paths only, never matched values.

## Scale, concurrency & corner cases (1,000+ developers / large repos)

| Scenario / corner case | How `why` handles it | Honest limit at extreme scale |
|---|---|---|
| **1,000+ developers / parallel agents** | IDs use timestamp + random hex (`D-`, `C-`, `T-`); capsules are immutable; link/review receipts are unique append-only files. Concurrent tasks in one clone use separate Git worktrees. | Simultaneous edits to the same `D-...md` decision file can still conflict in Git; contradictory `link`/`unlink` events need human resolution. |
| **Large repos & big diffs** | Git subprocesses use a **64 MiB** buffer (avoiding Node's 1 MiB `ENOBUFS` crash). `why log`, `why search`, and `why blame` use a single-pass `commitIndex` instead of N+1 `git log` calls. | Very large flat `.why/changes/` directories (10,000+ capsules) will eventually benefit from yearly sharding or an opt-in local index cache. |
| **Generated / vendored / lockfile noise** | Set `guardrails.excludePaths` in `.why/config.json` (e.g. `["dist/**", "coverage/**"]`) to keep generated paths out of cleanliness checks and diff hashes. | `why init` manages one store root; multi-team monorepos share one config unless split into separate repos. |
| **Rebase, amend, & squash drift** | `Why-Change: <C-ID>` travels with the commit message. `why audit --strict` re-hashes the code diff (excluding `.why/**`) and flags `[mismatch]` if a rebase/conflict/amend changed a byte, or `[missing capsule]` if the file is absent. | Server-side squash merges must preserve the trailer; squashing multiple capsules into one commit will report a mismatch against individual patch hashes. |
| **Agent skips `why` / edits via shell** | No fake provenance is invented: commits show `[no capsule]`, `why blame file:line` reports no trailer, and prior acknowledgements on touched files turn `stale`. | Claude Code fallback import only supports `Edit`, `MultiEdit`, and `Write` patches (not shell/delete/rename edits). |
| **Secrets, symlinks, & path traversal** | Out-of-project and existing symlinked paths are excluded; transcript imports are capped at 100 MiB; ANSI/control escapes are stripped from CLI output; `why doctor` flags common secret patterns without printing values. | Regex secret scanning is best-effort, not full DLP. Inspect `.why/` before pushing to a public repo. |
| **False test claims / review fatigue** | Task test events are labeled `reported` (never certified). Review receipts track per-file SHA-256 so any byte change conservatively triggers `needs re-review`. | Formatting-only edits on hot files mark prior acknowledgements stale until re-acknowledged. |

## Privacy and versioning

- Records are local plain files in `.why/`; there is no server, account, model call, or telemetry.
- Requests, remarks, and patches can contain sensitive project material. Inspect them before committing or sharing.
- Git-version `.why/` if the team should share traceability. Add `.why/` to the project's `.gitignore` if records must remain local.
- `.why/work/` is ignored locally by `.why/.gitignore`; it contains unfinished task event logs and should not be committed.
- Terminal control sequences in imported text are removed from CLI display.

## Desktop GUI (Rust)

![Illustrative preview of the native Rust desktop GUI for why](./docs/why-gui-preview.svg)

An optional native desktop companion built in Rust (`eframe`/`egui`) lives in [gui/](./gui/). It wraps the exact same `why` CLI and `.why/` `schemaVersion: 1` format in a calm, split-pane dark interface:

- **Sidebar views:** `Recap`, `Git Audit` (with Strict Check), `History`, `Search`, `Line Blame`, and `Doctor & Hooks` (with one-click `Install Hooks`).
- **Inspector pane:** inspect `HEAD`, any `C-ID`, `D-ID`, or commit SHA with syntax-colored net Git diff, `Verify`, `Mark Reviewed`, and `PR Markdown` buttons.

Build and run locally (requires Rust stable):

```powershell
cargo run --manifest-path gui/Cargo.toml --release
```

### Releases & Downloads

Prebuilt native binaries and Git-integrated installers are published automatically on [GitHub Releases](https://github.com/sachinbr1305/why/releases/latest) by [.github/workflows/release-gui.yml](./.github/workflows/release-gui.yml):

| Asset | Platform | What it does |
|---|---|---|
| `why-gui-windows-x86_64.exe` | Windows (x64) | Native Rust desktop GUI |
| `why-gui-macos-arm64` | macOS (Apple Silicon) | Native Rust desktop GUI |
| `why-gui-linux-x86_64` | Linux (x64) | Native Rust desktop GUI |
| `why-cli-portable.zip` | Cross-platform | Zero-dependency CLI + installers |
| `why-install.ps1` | Windows (PowerShell) | Installs `why` & **`git why`** directly into Git |
| `why-install.sh` | macOS / Linux | Installs `why` & **`git why`** directly into Git |

## Project layout

```text
bin/why.js                 executable CLI entry point
src/cli.js                 commands and terminal output
src/store.js               project store and immutable review/link events
src/git-capsule.js         staged diff fingerprinting and trailer lookup
src/transcript.js          Claude Code and agent-neutral JSONL importers
test/                      synthetic, offline node:test cases
docs/design.md             Git comparison, threat boundaries, and failure modes
gui/                       optional native Rust (eframe/egui) desktop GUI
docs/why-gui-preview.svg    illustrative Rust desktop GUI preview
docs/why-logo.svg           project logo (SVG)
docs/why-demo.svg           animated workflow demo (SVG)
docs/why-architecture.svg   Git-level provenance flow diagram
docs/why-cli-preview.svg   illustrative terminal preview
docs/why-explainer.gif      inline looping GitHub README preview GIF
docs/why-explainer.mp3      2m24s neural-voice audio explainer
docs/why-explainer.mp4      2m24s 8-scene narrated 1080p explainer video
docs/why-explainer-poster.jpg  poster thumbnail for explainer video
```

## Development

```powershell
npm test
```

## License

MIT — see [LICENSE](./LICENSE). Contributions are welcome; see [CONTRIBUTING.md](./CONTRIBUTING.md), [SECURITY.md](./SECURITY.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [AGENTS.md](./AGENTS.md).

### Use the standard, don't reinvent it

If you're solving AI coding-agent traceability in your own tool or team, please consider using `why` directly or building an adapter for the documented [FORMAT.md](./FORMAT.md) (`schemaVersion: 1` capsules + `Why-Change:` trailers) instead of creating an incompatible fork. Keeping one shared, open format means every agent, hook, and Git repo works together out of the box.

- **Code license:** MIT (you are free to use, modify, and distribute with attribution).
- **Name & logo:** Forks and modified versions must clearly distinguish themselves from the official `why` / `@why-trace/cli` project and logo.
- **Want to collaborate or integrate a new agent?** Open an issue or PR — adapter contributions for Codex, Cursor, Windsurf, Copilot, and others are welcome.
