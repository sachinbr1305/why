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

  const headShown = captureOutput();
  await main(['show', 'HEAD'], headShown.io, root);
  assert.match(headShown.output.join('\n'), new RegExp(`Why-Change: ${changeId} \\[verified\\]`));
  assert.match(headShown.output.join('\n'), /Bound service retries/);

  const audit = captureOutput();
  await main(['audit', '--strict'], audit.io, root);
  assert.match(audit.output.join('\n'), /\[verified\]/);
  assert.match(audit.output.join('\n'), /\[no capsule\]/);
  assert.match(audit.output.join('\n'), /1 verified, 0 mismatch\(es\), 0 missing/);
});

test('audits mismatched and missing capsule trailers strictly', async (context) => {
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
  writeFileSync(path.join(root, 'app.js'), 'export const a = 1;\n');
  execFileSync('git', ['add', 'app.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: root });
  await main(['init', root], captureOutput().io);

  const start = captureOutput();
  await main(['start', '--goal', 'Update app'], start.io, root);
  const taskId = start.output[0].split(' ')[0];
  writeFileSync(path.join(root, 'app.js'), 'export const a = 2;\n');
  execFileSync('git', ['add', 'app.js'], { cwd: root });
  const finish = captureOutput();
  await main(['finish', taskId], finish.io, root);
  const changeId = finish.output[0].split(' ')[0];

  // Modify code after finish so the committed diff drifts from the capsule hash.
  writeFileSync(path.join(root, 'app.js'), 'export const a = 999;\n');
  execFileSync('git', ['add', 'app.js', `.why/changes/${changeId}.json`], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', `Drifted change\n\nWhy-Change: ${changeId}`], { cwd: root });

  writeFileSync(path.join(root, 'app.js'), 'export const a = 1000;\n');
  execFileSync('git', ['add', 'app.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Missing ref\n\nWhy-Change: C-20260101T000000000-000000'], { cwd: root });

  const audit = captureOutput();
  await main(['audit'], audit.io, root);
  assert.match(audit.output.join('\n'), /\[mismatch\]/);
  assert.match(audit.output.join('\n'), /\[missing capsule\]/);
  assert.match(audit.output.join('\n'), /0 verified, 1 mismatch\(es\), 1 missing, 1 unlinked/);
  await assert.rejects(main(['audit', '--strict'], captureOutput().io, root), /audit failed/);
});

test('installs non-blocking Git hooks without overwriting custom hooks and prepares trailers', async (context) => {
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
  writeFileSync(path.join(root, 'index.js'), 'export const ok = true;\n');
  execFileSync('git', ['add', 'index.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: root });
  await main(['init', root], captureOutput().io);

  // Place a custom commit-msg hook to confirm install never overwrites it.
  const hooksDir = path.join(root, '.git', 'hooks');
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(path.join(hooksDir, 'commit-msg'), '#!/bin/sh\n# custom user hook\n');

  const install = captureOutput();
  await main(['hooks', 'install'], install.io, root);
  assert.match(install.output.join('\n'), /prepare-commit-msg: installed/);
  assert.match(install.output.join('\n'), /commit-msg: skipped-custom/);
  assert.match(readFileSync(path.join(hooksDir, 'commit-msg'), 'utf8'), /custom user hook/);

  const status = captureOutput();
  await main(['hooks', 'status'], status.io, root);
  assert.match(status.output.join('\n'), /prepare-commit-msg: installed/);
  assert.match(status.output.join('\n'), /commit-msg: custom/);

  const start = captureOutput();
  await main(['start', '--goal', 'Toggle ok'], start.io, root);
  const taskId = start.output[0].split(' ')[0];
  writeFileSync(path.join(root, 'index.js'), 'export const ok = false;\n');
  execFileSync('git', ['add', 'index.js'], { cwd: root });
  const finish = captureOutput();
  await main(['finish', taskId], finish.io, root);
  const changeId = finish.output[0].split(' ')[0];
  execFileSync('git', ['add', '--', `.why/changes/${changeId}.json`], { cwd: root });

  const msgFile = path.join(root, 'COMMIT_EDITMSG');
  writeFileSync(msgFile, 'Toggle ok flag\n');
  const warnMissing = captureOutput();
  await main(['hook', 'commit-msg', msgFile], warnMissing.io, root);
  assert.match(warnMissing.output.join('\n'), /missing a "Why-Change:/);

  const prepared = captureOutput();
  await main(['hook', 'prepare-commit-msg', msgFile], prepared.io, root);
  assert.match(prepared.output.join('\n'), new RegExp(`Why-Change: ${changeId}`));
  assert.match(readFileSync(msgFile, 'utf8'), new RegExp(`Why-Change: ${changeId}`));

  // Calling prepare-commit-msg again should be idempotent.
  const preparedAgain = captureOutput();
  await main(['hook', 'prepare-commit-msg', msgFile], preparedAgain.io, root);
  assert.equal(preparedAgain.output.length, 0);

  const noWarn = captureOutput();
  await main(['hook', 'commit-msg', msgFile], noWarn.io, root);
  assert.equal(noWarn.output.length, 0);
});

test('supports PR-style show --diff (text and md), line-level blame, and recap', async (context) => {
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
  writeFileSync(path.join(root, 'src', 'retry.js'), 'export const attempts = 1;\n');
  execFileSync('git', ['add', 'src/retry.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: root });
  await main(['init', root], captureOutput().io);

  const decisionOut = captureOutput();
  await main(['decision', 'add', '--title', 'Cap retries at 3', '--decision', 'Use 3 attempts max.'], decisionOut.io, root);
  const decisionId = decisionOut.output[0].split(' ')[0];

  const abandonedOut = captureOutput();
  await main(['start', '--goal', 'Abandoned experiment'], abandonedOut.io, root);
  const abandonedTaskId = abandonedOut.output[0].split(' ')[0];
  await main(['abandon', abandonedTaskId, '--reason', 'Superseded by simpler design'], captureOutput().io, root);

  const startOut = captureOutput();
  await main(['start', '--goal', 'Cap retry attempts', '--agent', 'test-agent'], startOut.io, root);
  const taskId = startOut.output[0].split(' ')[0];
  await main(['record', taskId, '--type', 'edit', '--path', 'src/retry.js', '--tool', 'Edit', '--step', 'step-1', '--text', 'Raised cap from 1 to 3.'], captureOutput().io, root);
  await main(['record', taskId, '--type', 'test', '--command', 'node --test', '--exit-code', '0', '--scope', 'unit'], captureOutput().io, root);
  writeFileSync(path.join(root, 'src', 'retry.js'), 'export const attempts = 3;\n');
  execFileSync('git', ['add', 'src/retry.js'], { cwd: root });

  const finishOut = captureOutput();
  await main(['finish', taskId], finishOut.io, root);
  const changeId = finishOut.output[0].split(' ')[0];
  await main(['link', decisionId, changeId], captureOutput().io, root);

  execFileSync('git', ['add', '--', '.why/decisions/', `.why/changes/${changeId}.json`, `.why/links/${changeId}/`], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', `Cap retries\n\nWhy-Change: ${changeId}`], { cwd: root });

  const showDiffText = captureOutput();
  await main(['show', changeId, '--diff'], showDiffText.io, root);
  assert.match(showDiffText.output.join('\n'), /Raised cap from 1 to 3\./);
  assert.match(showDiffText.output.join('\n'), /diff --git a\/src\/retry\.js b\/src\/retry\.js/);
  assert.match(showDiffText.output.join('\n'), /\+export const attempts = 3;/);

  const showDiffMd = captureOutput();
  await main(['show', 'HEAD', '--diff', '--format', 'md'], showDiffMd.io, root);
  assert.match(showDiffMd.output.join('\n'), /### Commit `/);
  assert.match(showDiffMd.output.join('\n'), /```diff/);
  assert.match(showDiffMd.output.join('\n'), new RegExp(decisionId));

  const blameOut = captureOutput();
  await main(['blame', 'src/retry.js:1'], blameOut.io, root);
  assert.match(blameOut.output.join('\n'), /src\/retry\.js:1/);
  assert.match(blameOut.output.join('\n'), /export const attempts = 3;/);
  assert.match(blameOut.output.join('\n'), new RegExp(`Why-Change: ${changeId} \\[verified\\]`));
  assert.match(blameOut.output.join('\n'), new RegExp(`Decisions: ${decisionId}`));

  const recapOut = captureOutput();
  await main(['recap', '--since', '24h'], recapOut.io, root);
  assert.match(recapOut.output.join('\n'), /Changes captured in window: 1/);
  assert.match(recapOut.output.join('\n'), /Decisions recorded in window: 1/);
  assert.match(recapOut.output.join('\n'), /Abandoned tasks in window: 1/);
  assert.match(recapOut.output.join('\n'), /Superseded by simpler design/);
  assert.match(recapOut.output.join('\n'), /1 change\(s\) awaiting review/);
  assert.match(recapOut.output.join('\n'), /1 verified recent commit\(s\)/);
});

test('enforces configurable guardrails, excludePaths, secret warnings, and why doctor', async (context) => {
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
  mkdirSync(path.join(root, 'dist'));
  writeFileSync(path.join(root, 'src', 'index.js'), 'export const v = 1;\n');
  execFileSync('git', ['add', 'src/index.js'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'base'], { cwd: root });
  await main(['init', root], captureOutput().io);

  // Configure monorepo-friendly excludePaths and a tight maxFilesPerCapsule guardrail.
  const configFile = path.join(root, '.why', 'config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  config.guardrails.excludePaths = ['dist/**'];
  config.guardrails.maxFilesPerCapsule = 1;
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

  // Dirty generated output under excluded path should not block start/finish.
  writeFileSync(path.join(root, 'dist', 'bundle.js'), '/* generated */\n');
  const startOut = captureOutput();
  await main(['start', '--goal', 'Guardrail check'], startOut.io, root);
  const taskId = startOut.output[0].split(' ')[0];

  // Synthetic fake token string built dynamically so scanners never confuse it with a real credential.
  const fakeToken = ['ghp', '_', 'A'.repeat(24)].join('');
  const recordOut = captureOutput();
  await main(['record', taskId, '--type', 'request', '--text', `Avoid hardcoding ${fakeToken}`], recordOut.io, root);
  assert.match(recordOut.output.join('\n'), /potential secret pattern\(s\) detected \(github-token\)/);
  assert.doesNotMatch(recordOut.output.join('\n'), new RegExp(fakeToken));

  writeFileSync(path.join(root, 'src', 'index.js'), 'export const v = 2;\n');
  writeFileSync(path.join(root, 'src', 'extra.js'), 'export const x = 1;\n');
  execFileSync('git', ['add', 'src/index.js', 'src/extra.js'], { cwd: root });
  const finishOut = captureOutput();
  await main(['finish', taskId], finishOut.io, root);
  assert.match(finishOut.output.join('\n'), /above guardrails\.maxFilesPerCapsule \(1\)/);

  const doctorOut = captureOutput();
  await main(['doctor'], doctorOut.io, root);
  const doctorText = doctorOut.output.join('\n');
  assert.match(doctorText, /Excluded paths: dist\/\*\*/);
  assert.match(doctorText, /Potential secret warning in 1 record\(s\) \(values not printed\)/);
  assert.match(doctorText, /github-token/);
  assert.doesNotMatch(doctorText, new RegExp(fakeToken));
});

test('searches decisions and captured changes to answer why something exists', async () => {
  const root = project();
  await main(['init', root], captureOutput().io);
  const decisionOut = captureOutput();
  await main(['decision', 'add', '--title', 'Use exponential backoff', '--rationale', 'Avoid thundering herds during outages.'], decisionOut.io, root);
  const decisionId = decisionOut.output[0].split(' ')[0];

  const source = transcript(root, [
    { type: 'session', sessionId: 'session-search', agent: 'Example Agent' },
    { type: 'request', text: 'Prevent thundering herds on retry.' },
    {
      type: 'edit',
      path: 'src/backoff.js',
      tool: 'replace',
      sourceStep: 'step-3',
      agentRemark: 'Added jittered backoff cap.',
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-retry();', '+retryWithBackoff();'] }],
    },
  ]);
  const capOut = captureOutput();
  await main(['capture', source, '--format', 'why-jsonl', '--label', 'Retry jitter'], capOut.io, root);
  const changeId = capOut.output[0].split(' ')[0];

  const found = captureOutput();
  await main(['search', 'thundering'], found.io, root);
  const text = found.output.join('\n');
  assert.match(text, new RegExp(decisionId));
  assert.match(text, new RegExp(changeId));
  assert.match(text, /thundering herds/i);

  const missing = captureOutput();
  await main(['search', 'nonexistent-term-xyz'], missing.io, root);
  assert.match(missing.output.join('\n'), /No decisions or change records matching/);
});
