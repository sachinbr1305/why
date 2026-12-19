import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  STORE_DIR,
  appendLinkEvent,
  appendReviewEvent,
  changePath,
  changeReviewState,
  decisionPath,
  findProjectRoot,
  initProject,
  linkedDecisions,
  listChanges,
  listDecisions,
  newDecisionId,
  readChange,
  saveNewChange,
  writeDecision,
} from './store.js';
import { captureClaudeTranscript, captureWhyJsonl } from './transcript.js';
import { abandonTask, capsuleDiff, commitsForChange, finishTask, recordTaskEvent, startTask, verifyCapsule } from './git-capsule.js';

export async function main(argv, io = console, workingDirectory = process.cwd()) {
  io = terminalSafeIo(io);
  const [command, ...args] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    io.log(helpText());
    return;
  }

  if (command === 'init') {
    const directory = args[0] ?? workingDirectory;
    const root = initProject(directory);
    io.log(`Initialized ${path.join(root, STORE_DIR)}`);
    return;
  }

  if (command === 'decision') {
    const root = findProjectRoot(workingDirectory);
    const [action, ...rest] = args;
    if (action !== 'add') throw new Error('usage: why decision add --title "..." [--context "..."] [--decision "..."] [--rationale "..."]');
    const options = parseOptions(rest);
    if (!options.title?.trim()) throw new Error('--title is required');
    const status = options.status ?? 'accepted';
    if (!['proposed', 'accepted', 'rejected', 'superseded'].includes(status)) {
      throw new Error('--status must be proposed, accepted, rejected, or superseded');
    }
    const decision = {
      id: newDecisionId(),
      title: options.title.trim(),
      status,
      date: new Date().toISOString(),
      context: options.context ?? '',
      decision: options.decision ?? '',
      rationale: options.rationale ?? '',
      alternatives: options.alternatives ?? '',
      consequences: options.consequences ?? '',
    };
    decision.file = decisionPath(root, decision.id, decision.title);
    writeDecision(root, decision);
    io.log(`${decision.id} ${decision.title}`);
    io.log(path.relative(root, decision.file));
    return;
  }

  if (command === 'capture') {
    const [transcriptPath, ...rest] = args;
    if (!transcriptPath) throw new Error('usage: why capture <claude-code-transcript.jsonl> [--label "..."] [--session-id ID]');
    const root = findProjectRoot(workingDirectory);
    const options = parseOptions(rest);
    const format = options.format ?? 'claude-code';
    const capture = format === 'claude-code'
      ? captureClaudeTranscript
      : format === 'why-jsonl'
        ? captureWhyJsonl
        : null;
    if (!capture) throw new Error('--format must be claude-code or why-jsonl');
    const { change, warnings } = capture(root, transcriptPath, {
      label: options.label,
      sessionId: options['session-id'],
    });
    for (const warning of warnings) io.error(`Warning: ${warning}`);
    if (!change) {
      io.log('No supported file edits found in the transcript.');
      return;
    }
    const existing = listChanges(root);
    const duplicate = existing.find((item) => item.source.sha256 === change.source.sha256);
    if (duplicate) {
      io.log(`Transcript already captured as ${duplicate.id}; no duplicate was created.`);
      return;
    }
    const priorSnapshot = existing.find((item) => item.sessionId === change.sessionId && change.sessionId !== 'unknown');
    if (priorSnapshot) {
      throw new Error(
        `session ${change.sessionId} already has a different transcript snapshot (${priorSnapshot.id}); capture a completed transcript once to avoid duplicating earlier edits`,
      );
    }
    const file = changePath(root, change.id);
    mkdirSync(path.dirname(file), { recursive: true });
    saveNewChange(root, change);
    io.log(`${change.id} captured from ${change.agent}: ${change.files.length} file(s), ${change.requests.length} request(s)`);
    for (const item of change.files) io.log(`  ${item.path} (${item.edits.length} edit(s))`);
    return;
  }

  const root = findProjectRoot(workingDirectory);
  if (command === 'start') {
    const options = parseOptions(args);
    const task = startTask(root, { goal: options.goal, agent: options.agent });
    io.log(`${task.id} started from ${task.baseCommit}`);
    io.log(`Goal: ${task.goal}`);
    return;
  }

  if (command === 'record') {
    const [taskId, ...rest] = args;
    if (!taskId) throw new Error('usage: why record <T-ID> --type request|decision|edit|test ...');
    const options = parseOptions(rest);
    if (options['decision-id']) {
      const decision = listDecisions(root).find((item) => item.id === options['decision-id']);
      if (!decision) throw new Error(`decision not found: ${options['decision-id']}`);
    }
    const event = recordTaskEvent(root, taskId, options);
    io.log(`Recorded ${event.type} event for ${taskId}.`);
    return;
  }

  if (command === 'finish') {
    const taskId = args[0];
    if (!taskId || args.length > 1) throw new Error('usage: why finish <T-ID>');
    const change = finishTask(root, taskId);
    io.log(`${change.id} capsule created: ${change.files.length} file(s), patch ${change.capsule.patchSha256}`);
    io.log(`Stage the capsule and include this trailer in the code commit: Why-Change: ${change.id}`);
    io.log(`  git add -- .why/changes/${change.id}.json`);
    io.log(`  git commit -m "Describe the change" -m "Why-Change: ${change.id}"`);
    return;
  }

  if (command === 'abandon') {
    const [taskId, ...rest] = args;
    if (!taskId) throw new Error('usage: why abandon <T-ID> --reason "..."');
    const options = parseOptions(rest);
    abandonTask(root, taskId, options.reason);
    io.log(`Abandoned ${taskId}.`);
    return;
  }

  if (command === 'verify' || command === 'diff') {
    const changeId = args[0];
    if (!changeId || args.length > 1) throw new Error(`usage: why ${command} <C-ID>`);
    if (command === 'verify') {
      const result = verifyCapsule(root, changeId);
      if (!result.matches) throw new Error(`Git diff does not match the capsule hash. Files: ${result.files.join(', ')}`);
      io.log(`Verified ${changeId} against ${result.ref}.`);
      io.log(`Files: ${result.files.join(', ')}`);
      return;
    }
    const result = capsuleDiff(root, changeId);
    io.log(`Diff for ${changeId} matched against ${result.ref}:`);
    io.log(result.patch.toString('utf8'));
    return;
  }

  if (command === 'status') {
    const states = listChanges(root).map((change) => changeReviewState(root, change).state);
    const pending = states.filter((state) => state !== 'reviewed').length;
    const stale = states.filter((state) => state === 'stale').length;
    io.log(`${pending} change record(s) need review (${stale} stale); ${states.length - pending} currently acknowledged.`);
    return;
  }

  if (command === 'log') {
    const options = parseOptions(args);
    const limit = options.limit === undefined ? Infinity : Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
    const rows = [
      ...listDecisions(root).map((decision) => ({
        date: decision.date, id: decision.id, text: `${decision.title} [${decision.status}]`,
      })),
      ...listChanges(root).map((change) => {
        const state = changeReviewState(root, change).state;
        const commits = commitsForChange(root, change.id);
        return {
          date: change.capturedAt,
          id: change.id,
          text: `${change.label ?? 'Agent session'} — ${change.files.length} file(s) [${stateLabel(state)}]${commits.length ? ` · ${commits.length} commit(s)` : ''}`,
        };
      }),
    ].sort((a, b) => a.date.localeCompare(b.date)).slice(-limit);
    if (!rows.length) io.log('No decisions or captured changes yet.');
    for (const row of rows) io.log(`${row.date.slice(0, 10)}  ${row.id}  ${row.text}`);
    return;
  }

  if (command === 'show') {
    const id = args[0];
    if (!id) throw new Error('usage: why show <D-ID|C-ID>');
    const decision = listDecisions(root).find((item) => item.id === id);
    if (decision) {
      io.log(decision.text);
      return;
    }
    const file = changePath(root, id);
    if (!existsSync(file)) throw new Error(`record not found: ${id}`);
    const change = readChange(file);
    printChange(io, root, change);
    return;
  }

  if (command === 'review') {
    await reviewCommand(root, args, io);
    return;
  }

  if (command === 'link' || command === 'unlink') {
    const [decisionId, changeId] = args;
    if (!decisionId || !changeId) throw new Error(`usage: why ${command} <D-ID> <C-ID>`);
    const decision = listDecisions(root).find((item) => item.id === decisionId);
    if (!decision) throw new Error(`decision not found: ${decisionId}`);
    const file = changePath(root, changeId);
    if (!existsSync(file)) throw new Error(`change not found: ${changeId}`);
    const currentLinks = linkedDecisions(root, changeId);
    if (command === 'link' && currentLinks.includes(decisionId)) {
      io.log(`${decisionId} is already linked to ${changeId}.`);
      return;
    }
    if (command === 'unlink' && !currentLinks.includes(decisionId)) {
      io.log(`${decisionId} is not linked to ${changeId}.`);
      return;
    }
    appendLinkEvent(root, changeId, decisionId, command);
    io.log(`${command === 'link' ? 'Linked' : 'Unlinked'} ${decisionId} ${command === 'link' ? 'to' : 'from'} ${changeId}`);
    return;
  }

  if (command === 'blame') {
    const requestedPath = args[0];
    if (!requestedPath) throw new Error('usage: why blame <file>');
    const normalized = normalizeProjectPath(root, requestedPath);
    const matches = listChanges(root).flatMap((change) =>
      change.files.filter((file) => pathKey(file.path) === pathKey(normalized)).map((file) => ({ change, file })),
    );
    if (!matches.length) {
      io.log(`No captured agent edits for ${requestedPath}.`);
      return;
    }
    for (const { change, file } of matches) {
      const state = changeReviewState(root, change);
      io.log(`${change.id} ${change.capturedAt.slice(0, 10)} — ${change.label ?? 'Agent session'} [${stateLabel(state.state)}]`);
      for (const edit of file.edits) {
        io.log(`  ${edit.tool} at ${edit.sourceStep}: +${edit.added} −${edit.removed}`);
        if (edit.request) io.log(`    Request: ${edit.request}`);
        if (edit.agentRemark) io.log(`    Agent remark: ${edit.agentRemark}`);
      }
      const links = linkedDecisions(root, change.id);
      if (links.length) io.log(`  Decisions: ${links.join(', ')}`);
      const commits = commitsForChange(root, change.id);
      if (commits.length) io.log(`  Git commits: ${commits.join(', ')}`);
    }
    return;
  }

  throw new Error(`unknown command: ${command}\n\n${helpText()}`);
}

async function reviewCommand(root, args, io) {
  if (args[0] === 'mark') {
    const id = args[1];
    if (!id) throw new Error('usage: why review mark <C-ID>');
    const file = changePath(root, id);
    if (!existsSync(file)) throw new Error(`change not found: ${id}`);
    const event = appendReviewEvent(root, readChange(file));
    io.log(`Acknowledged ${id} against the current file snapshots (${event.createdAt}).`);
    return;
  }
  if (args.length > 1) throw new Error('usage: why review [C-ID] | why review mark <C-ID>');
  const allChanges = listChanges(root);
  const selected = args[0] ? allChanges.filter((change) => change.id === args[0]) : allChanges;
  if (args[0] && !selected.length) throw new Error(`change not found: ${args[0]}`);
  const pending = selected
    .map((change) => ({ change, review: changeReviewState(root, change) }))
    .filter(({ review }) => review.state !== 'reviewed');
  if (!pending.length) {
    io.log(args[0] ? `${args[0]} is currently acknowledged; no stale file changes detected.` : 'No changes awaiting review.');
    return;
  }
  for (const { change, review } of pending) {
    io.log(`${change.id} ${change.label ?? 'Agent session'} — ${change.files.length} file(s) [${stateLabel(review.state)}]`);
    for (const file of change.files) io.log(`  ${file.path} (${file.edits.length} edit(s))`);
    for (const request of change.requests) io.log(`  Asked: ${request}`);
    const links = linkedDecisions(root, change.id);
    if (links.length) io.log(`  Decisions: ${links.join(', ')}`);
    if (review.staleFiles.length) io.log(`  Changed since acknowledgement: ${review.staleFiles.join(', ')}`);
    io.log(`  Inspect: why show ${change.id}`);
    io.log(`  Acknowledge/re-acknowledge: why review mark ${change.id}`);
  }
}

function printChange(io, root, change) {
  const review = changeReviewState(root, change);
  io.log(`${change.id} — ${change.label ?? 'Agent session'} (${change.agent ?? 'unknown agent'})`);
  io.log(`Captured: ${change.capturedAt} | Session: ${change.sessionId} | Review: ${stateLabel(review.state)}`);
  if (review.reviewedAt) io.log(`Acknowledged: ${review.reviewedAt}`);
  if (review.staleFiles.length) io.log(`Changed since acknowledgement: ${review.staleFiles.join(', ')}`);
  if (change.capsule) {
    io.log(`\nGoal: ${change.capsule.goal}`);
    io.log(`Base commit: ${change.capsule.baseCommit}`);
    io.log(`Staged code-diff SHA-256: ${change.capsule.patchSha256}`);
    if (change.capsule.decisions.length) io.log(`Decision evidence: ${change.capsule.decisions.join(', ')}`);
    for (const test of change.capsule.tests) {
      io.log(`Test reported: ${test.command} (exit ${test.exitCode}, scope: ${test.scope ?? 'unknown'})`);
    }
    io.log(`Verify diff: why verify ${change.id}`);
    io.log(`View diff: why diff ${change.id}`);
  }
  for (const request of change.requests) io.log(`\nRequest: ${request}`);
  const links = linkedDecisions(root, change.id);
  if (links.length) io.log(`\nLinked decisions: ${links.join(', ')}`);
  const commits = commitsForChange(root, change.id);
  if (commits.length) io.log(`Git commits: ${commits.join(', ')}`);
  for (const file of change.files) {
    io.log(`\n## ${file.path}`);
    for (const edit of file.edits) {
      io.log(`${edit.tool} ${edit.sourceStep} (+${edit.added} −${edit.removed})`);
      if (edit.agentRemark) io.log(`Agent remark: ${edit.agentRemark}`);
      for (const hunk of edit.hunks) {
        io.log(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
        for (const line of hunk.lines) io.log(line);
      }
    }
  }
}

function normalizeProjectPath(root, requestedPath) {
  const absolute = path.resolve(root, requestedPath);
  const relative = path.relative(root, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`file is outside the initialized project: ${requestedPath}`);
  }
  return relative.split(path.sep).join('/');
}

function pathKey(filePath) {
  const normalized = filePath.replaceAll('\\', '/').replace(/^\.?\//, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function stateLabel(state) {
  if (state === 'reviewed') return 'acknowledged/current';
  if (state === 'stale') return 'needs re-review';
  return 'needs review';
}

function terminalSafeIo(io) {
  const clean = (value) => String(value)
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  return {
    log: (...values) => io.log(...values.map(clean)),
    error: (...values) => io.error(...values.map(clean)),
  };
}

function parseOptions(args) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const [name, inlineValue] = arg.slice(2).split(/=(.*)/s, 2);
    const value = inlineValue ?? args[++index];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for --${name}`);
    options[name] = value;
  }
  return options;
}

function helpText() {
  return `why — a local, evidence-linked record of why code changed

Commands:
  why init [directory]                         initialize a project
  why start --goal "..." [--agent "..."]       begin one task in this clean Git worktree
  why record <T-ID> --type ...                 append request/decision/edit/test evidence
  why finish <T-ID>                            capsule the exact staged code diff
  why abandon <T-ID> --reason "..."            close a task without a capsule
  why decision add --title "..." [--context "..."] [--decision "..."] [--rationale "..."]
  why capture <transcript.jsonl> [--format claude-code|why-jsonl] [--label "..."]
  why log [--limit N]                           decisions and captured changes
  why status                                    count changes needing review
  why show <D-ID|C-ID>                          inspect a record and its evidence
  why blame <file>                              show captured edits for a file
  why review [C-ID]                             list pending or stale changes
  why review mark <C-ID>                        acknowledge the current file snapshots
  why verify <C-ID>                             verify the current/linked Git diff hash
  why diff <C-ID>                                show the matching Git diff
  why link <D-ID> <C-ID>                        link a design decision to a change
  why unlink <D-ID> <C-ID>                      remove a decision link (recorded as an event)

Commit capsules with a Why-Change trailer; Git history lookup survives rebases.

Run commands inside an initialized project. Records are local files in .why/.`;
}
