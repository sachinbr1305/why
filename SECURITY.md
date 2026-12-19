# Security Policy

## Reporting a vulnerability

If you discover a security issue (for example path traversal, symlink handling, command injection, or terminal-escape injection), please **do not** open a public issue with exploit details.

Instead, report it privately via GitHub Security Advisories on this repository or by contacting the maintainer directly with:

- A concise description of the issue and potential impact
- Steps or a minimal synthetic reproduction (no real secrets or private transcripts)
- Affected version / commit SHA

## Scope and data hygiene

- `why` is a local-first CLI with **no network calls, servers, or telemetry**.
- `.why/` stores selected requests, remarks, decision records, and diff hashes. If you commit `.why/`, treat it as shared repository content.
- Never commit API keys, tokens, credentials, or full private transcripts. Run `why doctor` to scan `.why/` records for common secret patterns (it prints file paths and pattern names only, never matched values).
- Captured evidence, agent remarks, and caller-reported test events are **untrusted evidence**, not proof of authorship, security, or correctness.
