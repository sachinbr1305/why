# Contributing

Thanks for helping make `why` useful to both people and coding agents.

## Principles

- Keep the core workflow local, inspectable, and low-friction.
- Preserve evidence as evidence. Never turn an agent's remark into a verified fact or fabricate missing intent.
- Keep Git authoritative for code state and diffs; this tool records provenance and design context.
- Keep captured change evidence immutable. Store review acknowledgements and decision links as separate events; associate Git commits using the `Why-Change: <C-ID>` trailer.
- Do not mark something reviewed automatically. Opening, parsing, or summarizing a record is not a human acknowledgement.
- Invalidate review freshness when any tracked file changes; do not infer hunk identity if the mapping is ambiguous.
- Be explicit about unsupported transcript data, skipped edits, and failures.
- Minimize captured data. Do not store whole transcripts, credentials, or unrelated files.
- Keep commands and records usable from both a terminal and an AI coding agent.
- Never infer test success from a review acknowledgement or capsule presence.
- Treat task test events as caller-reported unless a future adapter independently executes and captures the command.

## Change rules

1. Keep changes focused and dependency-free unless there is a clear need.
2. Update README/FORMAT documentation when command behavior or records change.
3. Add a focused `node:test` case for new behavior and edge cases.
4. Run `npm test` before submitting.
5. Never add real transcripts, project source, credentials, or private data to fixtures. Use synthetic examples.
6. Preserve backwards compatibility for `.why/` records or implement an explicit schema migration.
7. Prefer unique append-only event files over mutating shared records so parallel branches remain easier to merge.
8. Keep Git capsules tied to the staged diff and preserve their trailer when rewriting or squashing commits.
