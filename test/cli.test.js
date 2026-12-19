import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { main } from '../src/cli.js';
import { commitsForChange, verifyCapsule } from '../src/git-capsule.js';

const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'why-test-'));
  roots.push(root);
  return root;
}

function captureOutput() {
  const output = [];
  return {
    output,
    io: { log: (line) => output.push(String(line)), error: (line) => output.push(String(line)) },
  };
}

function transcript(root, records) {
  const file = path.join(root, 'session.jsonl');
  writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  return file;
}

test('initializes a project and records a human-readable design decision', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  const result = captureOutput();
  await main(['decision', 'add', '--title', 'Use retries', '--decision', 'Retry transient failures'], result.io, root);
  const id = result.output[0].split(' ')[0];
  assert.match(id, /^D-\d{8}T\d{9}-[a-f0-9]{6}$/);
  const file = readdirSync(path.join(root, '.why', 'decisions')).find((name) => name.startsWith(id));
  const record = readFileSync(path.join(root, '.why', 'decisions', file), 'utf8');
  assert.match(record, /## Decision\n\nRetry transient failures/);
});

test('captures transcript evidence, links a decision, and marks acknowledgement', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  mkdirSync(path.join(root, 'src'));
  const source = transcript(root, [
    { uuid: 'u1', type: 'user', cwd: root, sessionId: 'session-1', message: { content: 'Add a retry to failed requests.' } },
    { uuid: 'a1', type: 'assistant', message: { content: [
      { type: 'text', text: 'I am adding a bounded retry for transient failures.' },
      { type: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: 'src/api.js' } },
    ] } },
    { uuid: 'u2', type: 'user', toolUseResult: { filePath: path.join(root, 'src', 'api.js'), structuredPatch: [
      { oldStart: 4, oldLines: 1, newStart: 4, newLines: 2, lines: ['-return fetch(url);', '+return fetchWithRetry(url);', '+// retries transient network failures'] },
    ] }, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] } },
  ]);
  const result = captureOutput();
  await main(['capture', source, '--label', 'API retry'], result.io, root);
  const id = result.output[0].split(' ')[0];
  const capturedFile = path.join(root, '.why', 'changes', `${id}.json`);
  const originalCapture = readFileSync(capturedFile, 'utf8');
  const duplicate = captureOutput();
  await main(['capture', source, '--label', 'API retry'], duplicate.io, root);
  assert.match(duplicate.output.join('\n'), /already captured/);
  assert.equal(readdirSync(path.join(root, '.why', 'changes')).length, 1);

  const decisionResult = captureOutput();
  await main(['decision', 'add', '--title', 'Bound retries'], decisionResult.io, root);
  const decisionId = decisionResult.output[0].split(' ')[0];
  await main(['link', decisionId, id], captureOutput().io, root);
  await main(['link', decisionId, id], captureOutput().io, root);
  const shown = captureOutput();
  await main(['show', id], shown.io, root);
  assert.match(shown.output.join('\n'), /Add a retry to failed requests/);
  assert.match(shown.output.join('\n'), /bounded retry for transient failures/);
  assert.match(shown.output.join('\n'), new RegExp(`Linked decisions: ${decisionId}`));
  assert.equal(readFileSync(capturedFile, 'utf8'), originalCapture);

  await main(['unlink', decisionId, id], captureOutput().io, root);
  const unlinked = captureOutput();
  await main(['show', id], unlinked.io, root);
  assert.doesNotMatch(unlinked.output.join('\n'), /Linked decisions:/);
  await main(['link', decisionId, id], captureOutput().io, root);

  writeFileSync(path.join(root, 'src', 'api.js'), 'return fetchWithRetry(url);\n');
  await main(['review', 'mark', id], captureOutput().io, root);
  const status = captureOutput();
  await main(['status'], status.io, root);
  assert.match(status.output.join('\n'), /0 change record\(s\) need review/);
  assert.equal(readFileSync(capturedFile, 'utf8'), originalCapture);

  writeFileSync(path.join(root, 'src', 'api.js'), 'return fetch(url);\n');
  const stale = captureOutput();
  await main(['review', id], stale.io, root);
  assert.match(stale.output.join('\n'), /needs re-review/);
  assert.match(stale.output.join('\n'), /src\/api.js/);
  const staleStatus = captureOutput();
  await main(['status'], staleStatus.io, root);
  assert.match(staleStatus.output.join('\n'), /1 change record\(s\) need review \(1 stale\)/);
  await main(['review', 'mark', id], captureOutput().io, root);
  const freshStatus = captureOutput();
  await main(['status'], freshStatus.io, root);
  assert.match(freshStatus.output.join('\n'), /0 change record\(s\) need review/);
});

test('imports agent-neutral why-jsonl edit evidence', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  mkdirSync(path.join(root, 'src'));
  const source = transcript(root, [
    { type: 'session', sessionId: 'session-generic', agent: 'Example Agent' },
    { type: 'request', text: 'Keep retries bounded.\u001b[31m fake terminal text \u001b[0m' },
    {
      type: 'edit',
      path: 'src/retry.js',
      tool: 'replace_file',
      sourceStep: 'edit-7',
      agentRemark: 'I am limiting retries to avoid unbounded waits.',
      hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ['-retry();', '+retry({ maxAttempts: 3 });'] }],
    },
  ]);
  const output = captureOutput();
  await main(['capture', source, '--format', 'why-jsonl'], output.io, root);
  assert.match(output.output.join('\n'), /captured from Example Agent/);
  const id = output.output[0].split(' ')[0];
  const shown = captureOutput();
  await main(['show', id], shown.io, root);
  assert.match(shown.output.join('\n'), /Keep retries bounded/);
  assert.match(shown.output.join('\n'), /edit-7/);
  assert.doesNotMatch(shown.output.join('\n'), /\u001b/);
});

test('excludes edits outside the initialized project and reports the exclusion', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  const outsidePath = path.join(os.tmpdir(), 'outside-project.js');
  const source = transcript(root, [
    { uuid: 'u1', type: 'user', cwd: root, message: { content: 'Change the external file' } },
    { uuid: 'a1', type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: outsidePath } },
      { type: 'tool_use', id: 'tool-2', name: 'Bash', input: { command: 'sed -i ...' } },
    ] } },
    { uuid: 'u2', type: 'user', toolUseResult: { filePath: outsidePath, structuredPatch: [{ lines: ['-old', '+new'] }] }, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] } },
  ]);
  const result = captureOutput();
  await main(['capture', source], result.io, root);
  assert.match(result.output.join('\n'), /outside the project were excluded/);
  assert.match(result.output.join('\n'), /shell\/notebook call\(s\) were not attributed/);
  assert.match(result.output.join('\n'), /No supported file edits/);
});

test('refuses changed snapshots of a previously captured session', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  const source = transcript(root, [
    { uuid: 'u1', type: 'user', cwd: root, sessionId: 'session-fixed', message: { content: 'Change a file' } },
    { uuid: 'a1', type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: 'file.js' } }] } },
    { uuid: 'u2', type: 'user', toolUseResult: { filePath: path.join(root, 'file.js'), structuredPatch: [{ lines: ['-old', '+new'] }] }, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] } },
  ]);
  await main(['capture', source], captureOutput().io, root);
  writeFileSync(source, `${readFileSync(source, 'utf8')}\n`);
  await assert.rejects(
    main(['capture', source], captureOutput().io, root),
    /already has a different transcript snapshot/,
  );
  assert.equal(readdirSync(path.join(root, '.why', 'changes')).length, 1);
});

test('rejects invalid decision status', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  await assert.rejects(
    main(['decision', 'add', '--title', 'Bad status', '--status', 'maybe'], captureOutput().io, root),
    /--status must be proposed, accepted, rejected, or superseded/,
  );
});

test('creates a Git-bound capsule from staged code and verifies it after commit', async (context) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    context.skip('Git is not installed');
    return;
  }
  const root = project();
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Why Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'why-test@example.invalid'], { cwd: root });
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'service.js'), 'export const limit = 2;\n');
  execFileSync('git', ['add', 'src/service.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: root });
  await main(['init', root], captureOutput().io);

  const start = captureOutput();
  await main(['start', '--goal', 'Bound service retries', '--agent', 'test-agent'], start.io, root);
  const taskId = start.output[0].split(' ')[0];
  await main(['record', taskId, '--type', 'request', '--text', 'Keep retries finite.'], captureOutput().io, root);
  await main(['record', taskId, '--type', 'edit', '--path', 'src/service.js', '--tool', 'replace', '--step', 'step-2', '--text', 'Set a safe retry bound.'], captureOutput().io, root);
  await main(['record', taskId, '--type', 'test', '--command', 'npm test', '--exit-code', '0', '--scope', 'unit tests'], captureOutput().io, root);
  writeFileSync(path.join(root, 'src', 'service.js'), 'export const limit = 3;\n');
  execFileSync('git', ['add', 'src/service.js'], { cwd: root });

  const finish = captureOutput();
  await main(['finish', taskId], finish.io, root);
  const changeId = finish.output[0].split(' ')[0];
  assert.match(changeId, /^C-/);
  assert.equal(verifyCapsule(root, changeId).matches, true);

  const shown = captureOutput();
  await main(['show', changeId], shown.io, root);
  assert.match(shown.output.join('\n'), /Bound service retries/);
  assert.match(shown.output.join('\n'), /Test reported: npm test \(exit 0, scope: unit tests\)/);
  const diff = captureOutput();
  await main(['diff', changeId], diff.io, root);
  assert.match(diff.output.join('\n'), /\+export const limit = 3/);

  execFileSync('git', ['add', '--', `.why/changes/${changeId}.json`], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', `Bound retries\n\nWhy-Change: ${changeId}`], { cwd: root });
  assert.equal(verifyCapsule(root, changeId).matches, true);
  assert.equal(commitsForChange(root, changeId).length, 1);

  const capsuleBranch = execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim();
  execFileSync('git', ['branch', 'upstream', 'HEAD^'], { cwd: root });
  execFileSync('git', ['checkout', '--quiet', 'upstream'], { cwd: root });
  writeFileSync(path.join(root, 'upstream.txt'), 'unrelated upstream change\n');
  execFileSync('git', ['add', 'upstream.txt'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Upstream change'], { cwd: root });
  execFileSync('git', ['checkout', '--quiet', capsuleBranch], { cwd: root });
  execFileSync('git', ['rebase', '--quiet', 'upstream'], { cwd: root });
  assert.equal(verifyCapsule(root, changeId).matches, true);
});
