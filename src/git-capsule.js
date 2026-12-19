import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { changePath, listChanges, readConfig, saveNewChange } from './store.js';

const BASE_CODE_PATHSPEC = ['.', ':(exclude).why/**'];
const MAX_GIT_BUFFER_BYTES = 64 * 1024 * 1024;

function codePathspec(root) {
  let excludes = [];
  try {
    excludes = readConfig(root).guardrails.excludePaths;
  } catch {
    excludes = [];
  }
  return [...BASE_CODE_PATHSPEC, ...excludes.map((pattern) => `:(exclude)${pattern}`)];
}

export function startTask(root, { goal, agent = 'unspecified' }) {
  if (!goal?.trim()) throw new Error('--goal is required');
  const baseCommit = gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const pathspec = codePathspec(root);
  const dirty = gitBuffer(root, ['diff', '--binary', 'HEAD', '--', ...pathspec]);
  const untracked = gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspec]);
  if (dirty.length || untracked.length) {
    throw new Error('start from a clean code worktree; commit or stash existing changes first (existing .why/ records are ignored)');
  }
  const active = readTaskManifests(root).find((task) => task.status === 'active');
  if (active) throw new Error(`task ${active.id} is already active in this worktree; use a separate Git worktree for parallel agents`);

  const createdAt = new Date().toISOString();
  const id = `T-${createdAt.replace(/[-:.]/g, '').replace('Z', '')}-${randomBytes(3).toString('hex')}`;
  const directory = taskDirectory(root, id);
  mkdirSync(path.join(directory, 'events'), { recursive: true });
  const task = { schemaVersion: 1, id, goal: goal.trim(), agent: agent.trim() || 'unspecified', baseCommit, createdAt, status: 'active' };
  writeFileSync(path.join(directory, 'manifest.json'), `${JSON.stringify(task, null, 2)}\n`, { flag: 'wx' });
  return task;
}

export function recordTaskEvent(root, id, options) {
  const task = readTask(root, id);
  if (task.status !== 'active') throw new Error(`task ${id} is already finished`);
  const { type } = options;
  if (!['request', 'decision', 'edit', 'test'].includes(type)) {
    throw new Error('--type must be request, decision, edit, or test');
  }
  const event = { schemaVersion: 1, taskId: id, type, createdAt: new Date().toISOString() };
  if (type === 'request' || type === 'decision') {
    if (!options.text?.trim()) throw new Error(`--text is required for ${type} events`);
    event.text = options.text.trim();
    if (type === 'decision' && options['decision-id']) event.decisionId = options['decision-id'];
  } else if (type === 'edit') {
    if (!options.path?.trim()) throw new Error('--path is required for edit events');
    const absolute = path.resolve(root, options.path);
    const relative = path.relative(root, absolute);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('--path must be inside the project');
    }
    event.path = relative.split(path.sep).join('/');
    event.tool = options.tool ?? 'unspecified';
    event.step = options.step ?? null;
    event.text = options.text?.trim() || null;
  } else {
    if (!options.command?.trim()) throw new Error('--command is required for test events');
    const exitCode = Number(options['exit-code']);
    if (!Number.isInteger(exitCode) || exitCode < 0) throw new Error('--exit-code must be a non-negative integer');
    event.command = options.command.trim();
    event.exitCode = exitCode;
    event.scope = options.scope?.trim() || null;
    event.resultKind = 'reported';
  }

  const directory = path.join(taskDirectory(root, id), 'events');
  const name = `${event.createdAt.replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}.json`;
  writeFileSync(path.join(directory, name), `${JSON.stringify(event, null, 2)}\n`, { flag: 'wx' });
  return event;
}

export function finishTask(root, id) {
  const task = readTask(root, id);
  if (task.status !== 'active') throw new Error(`task ${id} is already finished`);
  const head = gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head !== task.baseCommit) throw new Error('HEAD moved since `why start`; finish this task before committing or rebasing');
  const pathspec = codePathspec(root);
  const unstaged = gitBuffer(root, ['diff', '--binary', '--', ...pathspec]);
  const untracked = gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspec]);
  if (unstaged.length || untracked.length) {
    throw new Error('stage all intended code changes before `why finish`; unstaged and untracked code is not included');
  }
  const patch = gitBuffer(root, ['diff', '--cached', '--binary', '--no-ext-diff', task.baseCommit, '--', ...pathspec]);
  if (!patch.length) throw new Error('no staged code diff found since `why start`');
  const names = gitBuffer(root, ['diff', '--cached', '--name-only', '-z', task.baseCommit, '--', ...pathspec])
    .toString('utf8').split('\0').filter(Boolean).map((name) => name.split(path.sep).join('/'));
  if (!names.length) throw new Error('the staged diff contains no project files');

  const events = readTaskEvents(root, id);
  const requests = [task.goal, ...events.filter((event) => event.type === 'request').map((event) => event.text)];
  const editsByPath = new Map();
  for (const event of events.filter((item) => item.type === 'edit')) {
    const edits = editsByPath.get(event.path) ?? [];
    edits.push({
      tool: event.tool,
      sourceStep: event.step ?? 'task-event',
      request: null,
      agentRemark: event.text,
      added: 0,
      removed: 0,
      hunks: [],
    });
    editsByPath.set(event.path, edits);
  }

  const capturedAt = new Date().toISOString();
  const changeId = `C-${capturedAt.replace(/[-:.]/g, '').replace('Z', '')}-${randomBytes(3).toString('hex')}`;
  const patchSha256 = createHash('sha256').update(patch).digest('hex');
  const change = {
    schemaVersion: 1,
    id: changeId,
    sessionId: task.id,
    agent: task.agent,
    label: task.goal,
    capturedAt,
    source: { format: 'git-capsule', baseCommit: task.baseCommit, sha256: patchSha256 },
    requests: [...new Set(requests)],
    files: names.map((filePath) => ({
      path: filePath,
      edits: editsByPath.get(filePath) ?? [],
    })),
    capsule: {
      goal: task.goal,
      baseCommit: task.baseCommit,
      patchSha256,
      decisions: [...new Set(events.filter((event) => event.type === 'decision').map((event) => event.decisionId).filter(Boolean))],
      events,
      tests: events.filter((event) => event.type === 'test'),
    },
  };
  saveNewChange(root, change);
  task.status = 'finished';
  task.changeId = changeId;
  task.finishedAt = capturedAt;
  writeFileSync(path.join(taskDirectory(root, id), 'manifest.json'), `${JSON.stringify(task, null, 2)}\n`);
  return change;
}

export function abandonTask(root, id, reason) {
  if (!reason?.trim()) throw new Error('--reason is required');
  const task = readTask(root, id);
  if (task.status !== 'active') throw new Error(`task ${id} is already ${task.status}`);
  task.status = 'abandoned';
  task.abandonedAt = new Date().toISOString();
  task.abandonReason = reason.trim();
  writeFileSync(path.join(taskDirectory(root, id), 'manifest.json'), `${JSON.stringify(task, null, 2)}\n`);
}

export function verifyCapsule(root, changeId, linkedCommits) {
  const change = listChanges(root).find((item) => item.id === changeId);
  if (!change?.capsule) throw new Error(`${changeId} is not a Git change capsule`);
  const commits = linkedCommits ?? commitsForChange(root, changeId);
  const match = matchingPatch(root, change, commits);
  return { matches: !!match, ref: match?.ref ?? null, files: change.files.map((file) => file.path) };
}

export function capsuleDiff(root, changeId, linkedCommits) {
  const change = listChanges(root).find((item) => item.id === changeId);
  if (!change?.capsule) throw new Error(`${changeId} is not a Git change capsule`);
  const commits = linkedCommits ?? commitsForChange(root, changeId);
  const match = matchingPatch(root, change, commits);
  if (!match) throw new Error('Git diff no longer matches this capsule; inspect the linked commit and worktree manually');
  return match;
}

export function commitsForChange(root, changeId) {
  try {
    return gitText(root, ['log', '--all', '--format=%H', `--grep=^Why-Change: ${changeId}$`]).split(/\r?\n/).filter(Boolean);
  } catch (error) {
    if (error.message.includes('not a git repository') || error.code === 'ENOENT') return [];
    throw error;
  }
}

export function commitIndex(root) {
  const index = new Map();
  let raw;
  try {
    raw = gitBuffer(root, ['log', '--all', '--format=%H%x00%(trailers:key=Why-Change,valueonly,separator=%x1f)%x1e']).toString('utf8');
  } catch (error) {
    if (error.message.includes('not a git repository') || error.code === 'ENOENT') return index;
    throw error;
  }
  for (const record of raw.split('\x1e')) {
    const trimmed = record.replace(/^\r?\n/, '');
    if (!trimmed) continue;
    const [commit = '', trailerRaw = ''] = trimmed.split('\0');
    if (!commit || !trailerRaw) continue;
    const ids = new Set(trailerRaw.split('\x1f').map((item) => item.trim()).filter((item) => /^C-[A-Za-z0-9-]+$/.test(item)));
    for (const id of ids) {
      const list = index.get(id) ?? [];
      list.push(commit);
      index.set(id, list);
    }
  }
  return index;
}

export function resolveCommitChanges(root, ref) {
  const commit = gitText(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const subject = gitText(root, ['log', '-1', '--format=%s', commit]);
  const rawTrailers = gitText(root, ['log', '-1', '--format=%(trailers:key=Why-Change,valueonly,separator=%x1f)', commit]);
  const changeIds = [...new Set(rawTrailers.split('\x1f').map((item) => item.trim()).filter((item) => /^C-[A-Za-z0-9-]+$/.test(item)))];
  const changesById = new Map(listChanges(root).map((change) => [change.id, change]));
  const entries = changeIds.map((id) => {
    const change = changesById.get(id) ?? null;
    if (!change) return { id, change: null, status: 'missing' };
    if (!change.capsule) return { id, change, status: 'non-capsule' };
    const patch = gitBuffer(root, ['show', '--format=', '--binary', '--no-ext-diff', commit, '--', ...codePathspec(root)]);
    const matches = createHash('sha256').update(patch).digest('hex') === change.capsule.patchSha256;
    return { id, change, status: matches ? 'verified' : 'mismatch' };
  });
  return { commit, subject, entries };
}

export function auditCommits(root, range) {
  const args = ['log', '--format=%H%x00%s%x00%(trailers:key=Why-Change,valueonly,separator=%x1f)%x1e'];
  if (range) args.push(range);
  else args.push('-n', '20');
  const raw = gitBuffer(root, args).toString('utf8');
  const changesById = new Map(listChanges(root).map((change) => [change.id, change]));
  const results = [];
  for (const record of raw.split('\x1e')) {
    const trimmed = record.replace(/^\r?\n/, '');
    if (!trimmed) continue;
    const [commit = '', subject = '', trailerRaw = ''] = trimmed.split('\0');
    const changeIds = [...new Set(trailerRaw.split('\x1f').map((item) => item.trim()).filter((item) => /^C-[A-Za-z0-9-]+$/.test(item)))];
    if (!changeIds.length) {
      results.push({ commit, subject, status: 'unlinked', changeIds: [], details: [] });
      continue;
    }
    const patch = gitBuffer(root, ['show', '--format=', '--binary', '--no-ext-diff', commit, '--', ...codePathspec(root)]);
    const patchHash = createHash('sha256').update(patch).digest('hex');
    const details = changeIds.map((id) => {
      const change = changesById.get(id);
      if (!change) return { id, status: 'missing' };
      if (!change.capsule) return { id, status: 'non-capsule' };
      return { id, status: patchHash === change.capsule.patchSha256 ? 'verified' : 'mismatch' };
    });
    const status = details.some((item) => item.status === 'mismatch')
      ? 'mismatch'
      : details.some((item) => item.status === 'missing')
        ? 'missing'
        : details.some((item) => item.status === 'verified')
          ? 'verified'
          : 'non-capsule';
    results.push({ commit, subject, status, changeIds, details });
  }
  return results;
}

export function stagedCapsuleIds(root) {
  const names = gitBuffer(root, ['diff', '--cached', '--name-only', '--diff-filter=A', '-z', '--', '.why/changes/'])
    .toString('utf8').split('\0').filter(Boolean);
  const ids = [];
  for (const name of names) {
    const match = name.replaceAll('\\', '/').match(/^\.why\/changes\/(C-[A-Za-z0-9-]+)\.json$/);
    if (match) ids.push(match[1]);
  }
  return [...new Set(ids)].sort();
}

export function prepareCommitMessage(root, msgFile) {
  const ids = stagedCapsuleIds(root);
  if (!ids.length) return { added: [] };
  const current = readFileSync(msgFile, 'utf8');
  const existing = extractTrailerValues(current, 'Why-Change');
  const missing = ids.filter((id) => !existing.includes(id));
  if (!missing.length) return { added: [] };
  const trailerArgs = missing.flatMap((id) => ['--trailer', `Why-Change: ${id}`]);
  const updated = execFileSync('git', ['interpret-trailers', '--in-place', ...trailerArgs, msgFile], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  void updated;
  return { added: missing };
}

export function checkCommitMessage(root, msgFile) {
  const warnings = [];
  const ids = stagedCapsuleIds(root);
  if (!ids.length) return warnings;
  const current = readFileSync(msgFile, 'utf8');
  const trailers = extractTrailerValues(current, 'Why-Change');
  const changesById = new Map(listChanges(root).map((change) => [change.id, change]));
  for (const id of ids) {
    if (!trailers.includes(id)) {
      warnings.push(`staged capsule ${id} is missing a "Why-Change: ${id}" commit trailer`);
    }
    const change = changesById.get(id);
    if (!change?.capsule) continue;
    const patch = gitBuffer(root, ['diff', '--cached', '--binary', '--no-ext-diff', change.capsule.baseCommit, '--', ...codePathspec(root)]);
    const patchHash = createHash('sha256').update(patch).digest('hex');
    if (patchHash !== change.capsule.patchSha256) {
      warnings.push(`staged code diff does not match capsule ${id} patchSha256`);
    }
  }
  return warnings;
}

const HOOK_MARKER = '# why-managed-hook';
const MANAGED_HOOKS = ['prepare-commit-msg', 'commit-msg'];

export function hooksDirectory(root) {
  const raw = gitText(root, ['rev-parse', '--git-path', 'hooks']);
  return path.isAbsolute(raw) ? raw : path.resolve(root, raw);
}

export function installHooks(root, cliEntryPath) {
  const dir = hooksDirectory(root);
  mkdirSync(dir, { recursive: true });
  const results = [];
  const escapedCli = cliEntryPath.replaceAll('\\', '/').replaceAll('"', '\\"');
  for (const name of MANAGED_HOOKS) {
    const file = path.join(dir, name);
    if (existsSync(file)) {
      const existing = readFileSync(file, 'utf8');
      if (!existing.includes(HOOK_MARKER)) {
        results.push({ name, status: 'skipped-custom', file });
        continue;
      }
    }
    const script = [
      '#!/bin/sh',
      HOOK_MARKER,
      `node "${escapedCli}" hook ${name} "$1" || true`,
      '',
    ].join('\n');
    writeFileSync(file, script, 'utf8');
    try {
      chmodSync(file, 0o755);
    } catch {
      // chmod may be a no-op on Windows filesystems.
    }
    results.push({ name, status: 'installed', file });
  }
  return results;
}

export function hooksStatus(root) {
  const dir = hooksDirectory(root);
  return MANAGED_HOOKS.map((name) => {
    const file = path.join(dir, name);
    if (!existsSync(file)) return { name, status: 'not-installed', file };
    const content = readFileSync(file, 'utf8');
    return { name, status: content.includes(HOOK_MARKER) ? 'installed' : 'custom', file };
  });
}

function extractTrailerValues(message, key) {
  const output = execFileSync('git', ['interpret-trailers', '--parse'], {
    input: message,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const values = [];
  const prefix = `${key.toLowerCase()}:`;
  for (const line of output.split(/\r?\n/)) {
    if (line.toLowerCase().startsWith(prefix)) {
      values.push(line.slice(prefix.length).trim());
    }
  }
  return values;
}

export function listTasks(root) {
  return readTaskManifests(root);
}

export function blameLine(root, relativePath, lineNumber) {
  const line = Number(lineNumber);
  if (!Number.isInteger(line) || line < 1) throw new Error('line number must be a positive integer');
  const output = gitBuffer(root, ['blame', '-L', `${line},${line}`, '--porcelain', '--', relativePath]).toString('utf8');
  const lines = output.split(/\r?\n/);
  const commitMatch = lines[0]?.match(/^([0-9a-f]{40})\b/);
  if (!commitMatch) throw new Error(`could not parse git blame output for ${relativePath}:${line}`);
  const commit = commitMatch[1];
  const isUncommitted = /^0+$/.test(commit);
  let author = 'unknown';
  let summary = '';
  let content = '';
  for (const entry of lines.slice(1)) {
    if (entry.startsWith('author ')) author = entry.slice('author '.length).trim();
    else if (entry.startsWith('summary ')) summary = entry.slice('summary '.length).trim();
    else if (entry.startsWith('\t')) content = entry.slice(1);
  }
  if (isUncommitted) {
    return { commit, uncommitted: true, author, summary: 'Not Committed Yet', line, content, entries: [] };
  }
  const resolved = resolveCommitChanges(root, commit);
  return { commit, uncommitted: false, author, summary: summary || resolved.subject, line, content, entries: resolved.entries };
}

export function splitPatchByFile(patchText) {
  const map = new Map();
  if (!patchText) return map;
  const sections = patchText.split(/(?=^diff --git )/m).filter((part) => part.trim());
  for (const section of sections) {
    const header = section.split(/\r?\n/, 1)[0] ?? '';
    const match = header.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (!match) continue;
    const key = match[2] === '/dev/null' ? match[1] : match[2];
    map.set(key.replace(/^"|"$/g, ''), section.trimEnd());
  }
  return map;
}

export function readTask(root, id) {
  if (!/^T-[A-Za-z0-9-]+$/.test(id ?? '')) throw new Error(`invalid task ID: ${id}`);
  const file = path.join(taskDirectory(root, id), 'manifest.json');
  if (!existsSync(file)) throw new Error(`task not found: ${id}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readTaskManifests(root) {
  const directory = path.join(root, '.why', 'work');
  if (!existsSync(directory)) return [];
  return readdirSync(directory).map((id) => {
    const file = path.join(directory, id, 'manifest.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }).filter(Boolean);
}

function readTaskEvents(root, id) {
  const directory = path.join(taskDirectory(root, id), 'events');
  return readdirSync(directory).filter((name) => name.endsWith('.json')).sort()
    .map((name) => JSON.parse(readFileSync(path.join(directory, name), 'utf8')));
}

function matchingPatch(root, change, linkedCommits) {
  const pathspec = codePathspec(root);
  const candidates = [
    ...linkedCommits.map((commit) => ({ ref: commit, args: ['show', '--format=', '--binary', '--no-ext-diff', commit, '--', ...pathspec] })),
    { ref: 'staged changes', args: ['diff', '--cached', '--binary', '--no-ext-diff', change.capsule.baseCommit, '--', ...pathspec] },
    { ref: 'HEAD', args: ['diff', '--binary', '--no-ext-diff', change.capsule.baseCommit, 'HEAD', '--', ...pathspec] },
  ];
  for (const candidate of candidates) {
    try {
      const patch = gitBuffer(root, candidate.args);
      if (createHash('sha256').update(patch).digest('hex') === change.capsule.patchSha256) {
        return { ref: candidate.ref, patch };
      }
    } catch {
      if (candidate.ref === 'staged changes' || candidate.ref === 'HEAD') throw new Error(`could not compare capsule with ${candidate.ref}`);
    }
  }
  return null;
}

function taskDirectory(root, id) {
  if (!/^T-[A-Za-z0-9-]+$/.test(id ?? '')) throw new Error(`invalid task ID: ${id}`);
  return path.join(root, '.why', 'work', id);
}

function gitBuffer(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, maxBuffer: MAX_GIT_BUFFER_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const details = error.stderr?.toString().trim();
    const wrapped = new Error(`Git command failed${details ? `: ${details}` : ''}`);
    wrapped.code = error.code;
    throw wrapped;
  }
}

function gitText(root, args) {
  return gitBuffer(root, args).toString('utf8').trim();
}
