import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { changePath, listChanges, saveNewChange } from './store.js';

const CODE_PATHSPEC = ['.', ':(exclude).why/**'];

export function startTask(root, { goal, agent = 'unspecified' }) {
  if (!goal?.trim()) throw new Error('--goal is required');
  const baseCommit = gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const dirty = gitBuffer(root, ['diff', '--binary', 'HEAD', '--', ...CODE_PATHSPEC]);
  const untracked = gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...CODE_PATHSPEC]);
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
  const unstaged = gitBuffer(root, ['diff', '--binary', '--', ...CODE_PATHSPEC]);
  const untracked = gitBuffer(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...CODE_PATHSPEC]);
  if (unstaged.length || untracked.length) {
    throw new Error('stage all intended code changes before `why finish`; unstaged and untracked code is not included');
  }
  const patch = gitBuffer(root, ['diff', '--cached', '--binary', '--no-ext-diff', task.baseCommit, '--', ...CODE_PATHSPEC]);
  if (!patch.length) throw new Error('no staged code diff found since `why start`');
  const names = gitBuffer(root, ['diff', '--cached', '--name-only', '-z', task.baseCommit, '--', ...CODE_PATHSPEC])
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
  const change = {
    schemaVersion: 1,
    id: changeId,
    sessionId: task.id,
    agent: task.agent,
    label: task.goal,
    capturedAt,
    source: { format: 'git-capsule', baseCommit: task.baseCommit, sha256: createHash('sha256').update(patch).digest('hex') },
    requests: [...new Set(requests)],
    files: names.map((filePath) => ({
      path: filePath,
      edits: editsByPath.get(filePath) ?? [],
    })),
    capsule: {
      goal: task.goal,
      baseCommit: task.baseCommit,
      patchSha256: createHash('sha256').update(patch).digest('hex'),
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
  const candidates = [
    ...linkedCommits.map((commit) => ({ ref: commit, args: ['show', '--format=', '--binary', '--no-ext-diff', commit, '--', ...CODE_PATHSPEC] })),
    { ref: 'staged changes', args: ['diff', '--cached', '--binary', '--no-ext-diff', change.capsule.baseCommit, '--', ...CODE_PATHSPEC] },
    { ref: 'HEAD', args: ['diff', '--binary', '--no-ext-diff', change.capsule.baseCommit, 'HEAD', '--', ...CODE_PATHSPEC] },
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
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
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
