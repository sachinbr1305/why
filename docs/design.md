# Design notes: a why-layer beside Git

## What Git already does well

Git is the authority for source snapshots, diffs, branches, merges, and commit history. Its content-addressed commits are durable and shareable. `why` should not reproduce those jobs.

## The gap `why` addresses

Git can show a patch, who committed it, and a commit message. It does not consistently preserve the user's request, design decisions, or evidence around agent edits. Commit messages and pull-request descriptions are useful but tend to be coarse and detached from individual change evidence.

`why` associates four things:

1. **Intent** — task goal and recorded requests.
2. **Design** — human-authored decisions and alternatives.
3. **Evidence** — edit events and test outcomes, clearly marked as reported or observed.
4. **Code** — the exact staged Git diff, identified by SHA-256, and the changed file paths.

The capsule has no commit hash. The code commit contains a `Why-Change: <C-ID>` trailer, which points back to the capsule without a circular reference. `why verify` compares Git's diff to the fingerprint. The trailer survives rebases that preserve commit messages; squash merges must preserve it too.

## Git-inspired choices

- **Git is authoritative:** the capsule hashes the staged code diff; it does not pretend a model summary is the diff.
- **Fail closed on ambiguous scope:** task start requires a clean code worktree; task finish requires all intended code staged and no unstaged/untracked code. `.why/` metadata is excluded from the code diff.
- **One active task per worktree:** parallel agents should use separate Git worktrees so their changes cannot be mixed into one capsule.
- **Immutable capsules and append-only evidence:** review receipts and decision links do not rewrite captured change records. Transient task events live in ignored `.why/work/`.
- **Merge-friendly IDs:** decision IDs include a timestamp and random suffix instead of a branch-local sequence.
- **Freshness:** review acknowledgement records per-file hashes. Any byte change marks it stale and requires another acknowledgement.
- **No commit-hash pinning:** commit trailer lookup survives ordinary rebases. A rewritten commit message or squash that omits the trailer breaks discovery; the hash can still be checked manually.
- **Transcript fallback:** the importer remains for completed tasks not started with `why`, with content deduplication and clear format limitations.

## Failure modes and current guardrails

| Failure mode | Guardrail | Remaining limitation |
|---|---|---|
| An agent's explanation is mistaken for truth | Requests, decisions, edits, and test events are separate; unknown remains unknown. | Humans must verify claims against code and test results. |
| Unrelated dirty work is attributed to the agent | `why start` requires a clean code worktree; `why finish` rejects unstaged/untracked code. | A developer can bypass the workflow or stage unrelated code deliberately. |
| Acknowledged code changes later | Review receipts store per-file content hashes and become stale when hashes differ. | Any byte change, including formatting, conservatively requires re-review. |
| A commit's hash changes after rebase | The trailer is the stable link, not the hash. | Squash merges or rewritten commit messages must retain the trailer. |
| Task events or capsules cause avoidable merge conflicts | Active work logs are ignored; capsules are immutable; links/reviews are separate event files. | Git may still conflict if people edit the same decision or task metadata. |
| An agent does not record its events | The generic `why record` interface is simple to call from an agent adapter. | No automatic hooks are bundled; unreported events remain missing. |
| A test event is mistaken for verified output | Test events are explicitly labeled `reported`; `why` does not run tests. | Adapter-driven execution evidence is future work. |
| Transcript import misses edits | The Claude importer warns about shell/notebook calls and only captures supported `Edit`, `MultiEdit`, and `Write` patches. | Deletes, renames, shell edits, and other tools can be absent; compare with Git. |
| The request or transcript is incomplete or misleading | Source digests and evidence excerpts are stored; malformed or unsupported data is surfaced. | A digest proves byte identity, not author identity or truth. |
| Importing exposes private prompts or code | No server/model calls; only selected request/remark/patch evidence is copied. | Captured text can contain secrets; inspect before sharing `.why/`. |
| A reviewer assumes an acknowledgement proves identity or actual inspection | A receipt records time and file hashes only. | There is no identity, authorization, signature, or proof a human inspected files. |
| A transcript is huge | Imports are capped at 100 MiB. | Larger histories need a future streaming importer. |
| A symlink points outside the project | Existing symlinked path components are excluded. | This is not a filesystem sandbox and cannot eliminate every race. |

## Why not store everything?

Full transcripts and source snapshots would enlarge the repository and expose more sensitive material. Git already stores code history, and agent applications retain their conversations. `why` keeps the compact relation and evidence needed to navigate between them.

## Next steps, not current promises

1. Build opt-in adapters that call `why record` at agent request/edit/test boundaries.
2. Distinguish tool-observed test results from agent-reported results.
3. Add a non-blocking Git hook that warns when a capsule commit lacks its trailer or a task's diff cannot be verified.
4. Add incremental event IDs for long-running tasks.
5. Add team retention/redaction controls only after the local format is proven.
