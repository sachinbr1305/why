# Record format

The `.why/` store is plain files that can be inspected and versioned with Git:

```text
.why/
  config.json
  decisions/
    D-<timestamp>-<suffix>-bound-retries.md
  changes/
    C-<timestamp>-<suffix>.json
  links/
    C-<change-id>/
      <event-id>.json
  reviews/
    C-<change-id>/
      <event-id>.json
  work/
    T-<task-id>/
      manifest.json
      events/
        <event-id>.json
```

## Decisions

Decision records are Markdown with a small YAML-style header containing `id`, JSON-quoted `title`, `status`, and ISO-8601 `date`. The body uses Context, Decision, Rationale, Alternatives considered, and Consequences sections. Empty fields are rendered as “Not recorded.”

Statuses are `proposed`, `accepted`, `rejected`, and `superseded`. IDs include a timestamp and random suffix to reduce collisions when independent Git branches create decisions. Git can still conflict if branches edit the same decision file.

## Change evidence

Each captured change is immutable JSON with schema version, session and agent IDs, capture timestamp, optional label, source format and digest, requests, project-relative paths, edit events, and patch hunks. Git-native capsules additionally store the base commit, changed paths, and SHA-256 of the staged code diff. The capsule does not store a commit hash; the commit message trailer `Why-Change: <C-ID>` provides the reverse link without a circular reference.

An edit event's `request` is user-provided transcript text. `agentRemark` is nearby assistant text. Neither is trusted as a verified explanation. `added` and `removed` count lines in the captured edit hunks. If a session edits the same lines more than once, the counts describe the edit events, not the net working-tree diff. The Claude adapter currently supports `Edit`, `MultiEdit`, and `Write`; it does not capture shell edits, deletes, renames, or every possible agent tool.

## Review events

`why review mark` writes a separate immutable receipt with the current SHA-256 and existence state of each changed file. A later byte change or file deletion makes the latest acknowledgement stale. This is intentionally conservative: even a formatting-only or unrelated change in a touched file requires another look. The command records a self-attestation; it cannot prove that a person inspected the files. Review is not proof of correctness, test success, or release approval.

## Decision links and Git trailers

Decision links are separate append-only `link`/`unlink` events. A commit containing a capsule includes `Why-Change: <C-ID>` in its message. `why` searches Git history for this trailer and verifies the commit diff against the stored patch hash. A normal rebase preserves the commit message; a squash merge must preserve the trailer explicitly. `why` does not infer relationships from timestamps or patch similarity.

All review/link event files have unique names, so concurrent additions can usually merge without changing the captured record. Concurrent contradictory link operations may still require human resolution; Git's merge result must be inspected. `.why/work/` is local and ignored by `.why/.gitignore`; unfinished task event logs should not be committed.

## Agent-neutral import

The `why-jsonl` adapter accepts these newline-delimited objects:

- `{"type":"session","sessionId":"...","agent":"..."}`
- `{"type":"request","text":"..."}`
- `{"type":"edit","path":"src/file.js","tool":"...","sourceStep":"...","request":"optional","agentRemark":"optional","hunks":[...]}`

Hunks use `oldStart`, `oldLines`, `newStart`, `newLines`, and `lines`. Lines use unified-diff prefixes: space for context, `-` for removed, `+` for added. Paths must resolve inside the initialized project.

## Deduplication and limits

Identical source transcript bytes are deduplicated by SHA-256. A changed transcript for a session already captured is refused: the current importer is a one-shot import of completed sessions, not an incremental event stream. If no session ID exists, a local fallback ID is derived from the transcript path; pass `--session-id` for a stable identity across moves. Transcript imports are limited to 100 MiB. The source transcript is never stored, changed, or deleted.

Git task capsules start at a clean base commit. They finish only when all intended code changes are staged and there are no unstaged or untracked code files. The staged code diff excludes `.why/` metadata. Test events are explicitly reported by the caller and are not independently validated.

Path checks are lexical and symlink-aware for existing path components. This is a conservative safety guard, not a filesystem sandbox or a defense against every filesystem race.

## Compatibility and guardrails

`.why/config.json` and change records have `schemaVersion: 1`. An incompatible change must increment the schema version and provide a migration or a clear refusal to open unsupported records. Do not silently rewrite old records.

`.why/config.json` accepts an optional `guardrails` object (`maxFilesPerCapsule`, `maxPatchBytes`, `maxEventTextChars`, `excludePaths`, `warnOnPotentialSecrets`). Missing keys fall back to safe defaults so older `schemaVersion: 1` stores remain fully compatible. `excludePaths` entries must be relative and cannot contain `..`.
