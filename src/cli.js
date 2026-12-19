import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STORE_DIR,
  appendLinkEvent,
  appendReviewEvent,
  changePath,
  changeReviewState,
  decisionPath,
  detectPotentialSecrets,
  findProjectRoot,
  initProject,
  linkedDecisions,
  listChanges,
  listDecisions,
  newDecisionId,
  readChange,
  readConfig,
  saveNewChange,
  storeStats,
  writeDecision,
} from './store.js';
import { captureClaudeTranscript, captureWhyJsonl } from './transcript.js';
import {
  abandonTask,
  auditCommits,
  blameLine,
  capsuleDiff,
  checkCommitMessage,
  commitIndex,
  commitsForChange,
  finishTask,
  hooksStatus,
  installHooks,
  listTasks,
  prepareCommitMessage,
  recordTaskEvent,
  resolveCommitChanges,
  splitPatchByFile,
  startTask,
  verifyCapsule,
} from './git-capsule.js';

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
    const guardrails = readConfig(root).guardrails;
    if (guardrails.warnOnPotentialSecrets) {
      const secretHits = detectPotentialSecrets(options.text ?? options.command ?? '');
      if (secretHits.length) {
        io.error(`Warning: potential secret pattern(s) detected (${secretHits.join(', ')}); inspect before sharing .why/.`);
      }
    }
    if (typeof options.text === 'string' && options.text.length > guardrails.maxEventTextChars) {
      io.error(`Warning: event text exceeds guardrails.maxEventTextChars (${guardrails.maxEventTextChars}).`);
    }
    io.log(`Recorded ${event.type} event for ${taskId}.`);
    return;
  }

  if (command === 'finish') {
    const taskId = args[0];
    if (!taskId || args.length > 1) throw new Error('usage: why finish <T-ID>');
    const change = finishTask(root, taskId);
    const guardrails = readConfig(root).guardrails;
    if (change.files.length > guardrails.maxFilesPerCapsule) {
      io.error(`Warning: capsule touches ${change.files.length} file(s), above guardrails.maxFilesPerCapsule (${guardrails.maxFilesPerCapsule}). Consider splitting large changes.`);
    }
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

  if (command === 'doctor') {
    const config = readConfig(root);
    const stats = storeStats(root);
    const decisions = listDecisions(root);
    const changes = listChanges(root);
    const states = changes.map((change) => changeReviewState(root, change).state);
    const pending = states.filter((state) => state !== 'reviewed').length;
    const stale = states.filter((state) => state === 'stale').length;
    let tasks = [];
    try {
      tasks = listTasks(root);
    } catch {
      tasks = [];
    }
    const activeTasks = tasks.filter((task) => task.status === 'active').length;
    const abandonedTasks = tasks.filter((task) => task.status === 'abandoned').length;
    let hookStates = [];
    try {
      hookStates = hooksStatus(root);
    } catch {
      hookStates = [];
    }
    const secretFiles = [];
    if (config.guardrails.warnOnPotentialSecrets) {
      for (const decision of decisions) {
        const hits = detectPotentialSecrets(decision.text);
        if (hits.length) secretFiles.push(`${path.relative(root, decision.file)} (${hits.join(', ')})`);
      }
      for (const change of changes) {
        const file = changePath(root, change.id);
        const hits = detectPotentialSecrets(readFileSync(file, 'utf8'));
        if (hits.length) secretFiles.push(`${path.relative(root, file)} (${hits.join(', ')})`);
      }
    }
    io.log(`why doctor — ${root}`);
    io.log(`Schema: v${config.schemaVersion} | Store: ${stats.fileCount} file(s), ${formatBytes(stats.totalBytes)}`);
    io.log(`Records: ${decisions.length} decision(s), ${changes.length} change(s) (${pending} needing review, ${stale} stale)`);
    io.log(`Worktree tasks: ${activeTasks} active, ${abandonedTasks} abandoned`);
    io.log(`Guardrails: maxFiles=${config.guardrails.maxFilesPerCapsule}, maxPatch=${formatBytes(config.guardrails.maxPatchBytes)}, maxEventChars=${config.guardrails.maxEventTextChars}, secretScan=${config.guardrails.warnOnPotentialSecrets ? 'on' : 'off'}`);
    if (config.guardrails.excludePaths.length) {
      io.log(`Excluded paths: ${config.guardrails.excludePaths.join(', ')}`);
    }
    if (hookStates.length) {
      io.log(`Git hooks: ${hookStates.map((item) => `${item.name}=${item.status}`).join(', ')}`);
    } else {
      io.log('Git hooks: unavailable (not a Git repository)');
    }
    if (secretFiles.length) {
      io.error(`Potential secret warning in ${secretFiles.length} record(s) (values not printed):`);
      for (const item of secretFiles) io.error(`  ${item}`);
    } else {
      io.log('Secret scan: no known secret patterns found.');
    }
    return;
  }

  if (command === 'status') {
    const states = listChanges(root).map((change) => changeReviewState(root, change).state);
    const pending = states.filter((state) => state !== 'reviewed').length;
    const stale = states.filter((state) => state === 'stale').length;
    io.log(`${pending} change record(s) need review (${stale} stale); ${states.length - pending} currently acknowledged.`);
    return;
  }

  if (command === 'search') {
    const query = args[0];
    if (!query || query.startsWith('--')) throw new Error('usage: why search <query> [--limit N]');
    const options = parseOptions(args.slice(1));
    const limit = options.limit === undefined ? 20 : Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
    const needle = query.toLowerCase();
    const hits = [];

    for (const decision of listDecisions(root)) {
      const haystack = `${decision.id}\n${decision.title}\n${decision.text}`;
      if (haystack.toLowerCase().includes(needle)) {
        hits.push({
          kind: 'decision',
          date: decision.date,
          id: decision.id,
          header: `${decision.id}  [decision · ${decision.status}]  ${decision.title}`,
          snippet: matchingLine(decision.text, needle) ?? decision.title,
        });
      }
    }

    const commitsByChange = commitIndex(root);
    for (const change of listChanges(root)) {
      const fields = [
        change.id,
        change.label ?? '',
        change.capsule?.goal ?? '',
        ...change.requests,
        ...change.files.flatMap((file) => [
          file.path,
          ...file.edits.flatMap((edit) => [edit.request ?? '', edit.agentRemark ?? '']),
        ]),
        ...(change.capsule?.tests ?? []).map((test) => `${test.command} ${test.scope ?? ''}`),
      ].filter(Boolean);
      const matched = fields.find((field) => field.toLowerCase().includes(needle));
      if (matched) {
        const state = changeReviewState(root, change).state;
        const commits = commitsByChange.get(change.id) ?? [];
        hits.push({
          kind: 'change',
          date: change.capturedAt,
          id: change.id,
          header: `${change.id}  [change · ${stateLabel(state)}]  ${change.label ?? 'Agent session'}${commits.length ? ` · ${commits[0].slice(0, 7)}` : ''}`,
          snippet: matchingLine(matched, needle) ?? matched.slice(0, 140),
        });
      }
    }

    hits.sort((a, b) => b.date.localeCompare(a.date));
    const shown = hits.slice(0, limit);
    if (!shown.length) {
      io.log(`No decisions or change records matching "${query}".`);
      return;
    }
    for (const hit of shown) {
      io.log(hit.header);
      if (hit.snippet) io.log(`  ${hit.snippet}`);
    }
    if (hits.length > shown.length) {
      io.log(`Showing ${shown.length} of ${hits.length} match(es); pass --limit ${hits.length} to see all.`);
    }
    return;
  }

  if (command === 'log') {
    const options = parseOptions(args);
    const limit = options.limit === undefined ? Infinity : Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
    const commitsByChange = commitIndex(root);
    const rows = [
      ...listDecisions(root).map((decision) => ({
        date: decision.date, id: decision.id, text: `${decision.title} [${decision.status}]`,
      })),
      ...listChanges(root).map((change) => {
        const state = changeReviewState(root, change).state;
        const commits = commitsByChange.get(change.id) ?? [];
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

  if (command === 'audit') {
    let range = null;
    const optionArgs = [];
    for (const arg of args) {
      if (!arg.startsWith('--') && range === null) range = arg;
      else optionArgs.push(arg);
    }
    const strict = optionArgs.includes('--strict');
    const unknown = optionArgs.filter((arg) => arg !== '--strict');
    if (unknown.length) throw new Error(`unexpected argument: ${unknown[0]}`);
    const results = auditCommits(root, range);
    if (!results.length) {
      io.log('No commits found in range.');
      return;
    }
    let verified = 0;
    let mismatches = 0;
    let missing = 0;
    let unlinked = 0;
    for (const entry of results) {
      const short = entry.commit.slice(0, 7);
      if (entry.status === 'unlinked') {
        unlinked++;
        io.log(`${short}  [no capsule]       ${entry.subject}`);
      } else if (entry.status === 'verified') {
        verified++;
        io.log(`${short}  [verified]         ${entry.subject} (${entry.changeIds.join(', ')})`);
      } else if (entry.status === 'mismatch') {
        mismatches++;
        io.log(`${short}  [mismatch]         ${entry.subject} (${entry.details.map((item) => `${item.id}:${item.status}`).join(', ')})`);
      } else if (entry.status === 'missing') {
        missing++;
        io.log(`${short}  [missing capsule]  ${entry.subject} (${entry.changeIds.join(', ')})`);
      } else {
        io.log(`${short}  [non-capsule]      ${entry.subject} (${entry.changeIds.join(', ')})`);
      }
    }
    io.log(`Audit summary: ${verified} verified, ${mismatches} mismatch(es), ${missing} missing, ${unlinked} unlinked.`);
    if (strict && (mismatches || missing)) {
      throw new Error(`audit failed: ${mismatches} mismatch(es), ${missing} missing capsule(s)`);
    }
    return;
  }

  if (command === 'hooks') {
    const action = args[0] ?? 'status';
    if (action === 'install') {
      const cliEntry = fileURLToPath(new URL('../bin/why.js', import.meta.url));
      const results = installHooks(root, cliEntry);
      for (const result of results) {
        io.log(`${result.name}: ${result.status} (${result.file})`);
      }
      return;
    }
    if (action === 'status') {
      for (const item of hooksStatus(root)) {
        io.log(`${item.name}: ${item.status} (${item.file})`);
      }
      return;
    }
    throw new Error('usage: why hooks [install|status]');
  }

  if (command === 'hook') {
    const [hookName, msgFile] = args;
    if (!msgFile || !['prepare-commit-msg', 'commit-msg'].includes(hookName)) {
      throw new Error('usage: why hook prepare-commit-msg|commit-msg <commit-msg-file>');
    }
    if (hookName === 'prepare-commit-msg') {
      const result = prepareCommitMessage(root, msgFile);
      if (result.added.length) {
        io.log(`Added trailer(s): ${result.added.map((id) => `Why-Change: ${id}`).join(', ')}`);
      }
      return;
    }
    const warnings = checkCommitMessage(root, msgFile);
    for (const warning of warnings) io.error(`why warning: ${warning}`);
    return;
  }

  if (command === 'recap') {
    const options = parseOptions(args);
    const sinceSpec = options.since ?? '24h';
    const sinceMs = parseSinceTimestamp(sinceSpec);
    const sinceIso = new Date(sinceMs).toISOString();
    const decisions = listDecisions(root).filter((item) => Date.parse(item.date) >= sinceMs);
    const changes = listChanges(root).map((change) => ({ change, review: changeReviewState(root, change) }));
    const recentChanges = changes.filter(({ change }) => Date.parse(change.capturedAt) >= sinceMs);
    const needsReview = changes.filter(({ review }) => review.state !== 'reviewed');
    const stale = needsReview.filter(({ review }) => review.state === 'stale');
    let tasks = [];
    try {
      tasks = listTasks(root);
    } catch {
      tasks = [];
    }
    const abandoned = tasks.filter((task) => task.status === 'abandoned' && Date.parse(task.abandonedAt ?? task.createdAt) >= sinceMs);
    const active = tasks.filter((task) => task.status === 'active');

    let auditEntries = [];
    try {
      auditEntries = auditCommits(root, null);
    } catch {
      auditEntries = [];
    }
    const auditIssues = auditEntries.filter((item) => item.status === 'mismatch' || item.status === 'missing');
    const auditVerified = auditEntries.filter((item) => item.status === 'verified');

    io.log(`Recap since ${sinceIso.slice(0, 19).replace('T', ' ')}Z (${sinceSpec})`);
    io.log(`\nChanges captured in window: ${recentChanges.length}`);
    for (const { change, review } of recentChanges) {
      io.log(`  ${change.id}  ${change.label ?? 'Agent session'} — ${change.files.length} file(s) [${stateLabel(review.state)}]`);
    }
    io.log(`\nDecisions recorded in window: ${decisions.length}`);
    for (const decision of decisions) {
      io.log(`  ${decision.id}  ${decision.title} [${decision.status}]`);
    }
    if (abandoned.length) {
      io.log(`\nAbandoned tasks in window: ${abandoned.length}`);
      for (const task of abandoned) {
        io.log(`  ${task.id}  ${task.goal} — ${task.abandonReason ?? 'no reason recorded'}`);
      }
    }
    if (active.length) {
      io.log(`\nActive task(s): ${active.length}`);
      for (const task of active) io.log(`  ${task.id}  ${task.goal}`);
    }
    io.log(`\nAttention needed: ${needsReview.length} change(s) awaiting review (${stale.length} stale), ${auditIssues.length} commit audit issue(s), ${auditVerified.length} verified recent commit(s).`);
    for (const { change, review } of needsReview) {
      io.log(`  review: why show ${change.id} --diff  [${stateLabel(review.state)}]`);
    }
    for (const issue of auditIssues) {
      io.log(`  audit:  ${issue.commit.slice(0, 7)} [${issue.status}] ${issue.subject} (${issue.changeIds.join(', ')})`);
    }
    return;
  }

  if (command === 'show') {
    const id = args[0];
    if (!id) throw new Error('usage: why show <D-ID|C-ID|git-ref> [--diff] [--format text|md]');
    const rest = args.slice(1);
    const includeDiff = rest.includes('--diff');
    const filtered = rest.filter((arg) => arg !== '--diff');
    const options = parseOptions(filtered);
    const format = options.format ?? 'text';
    if (!['text', 'md'].includes(format)) throw new Error('--format must be text or md');
    if (/^D-[A-Za-z0-9-]+$/.test(id)) {
      const decision = listDecisions(root).find((item) => item.id === id);
      if (!decision) throw new Error(`record not found: ${id}`);
      io.log(decision.text);
      return;
    }
    if (/^C-[A-Za-z0-9-]+$/.test(id)) {
      const file = changePath(root, id);
      if (!existsSync(file)) throw new Error(`record not found: ${id}`);
      const change = readChange(file);
      printChange(io, root, change, { includeDiff, format });
      return;
    }
    let resolved;
    try {
      resolved = resolveCommitChanges(root, id);
    } catch {
      throw new Error(`record not found: ${id}`);
    }
    if (format === 'md') {
      io.log(`### Commit \`${resolved.commit.slice(0, 7)}\` — ${resolved.subject}`);
    } else {
      io.log(`Commit ${resolved.commit.slice(0, 7)} — ${resolved.subject}`);
    }
    if (!resolved.entries.length) {
      io.log('No Why-Change trailer found on this commit.');
      return;
    }
    for (const entry of resolved.entries) {
      io.log(format === 'md'
        ? `\n**Trailer:** \`Why-Change: ${entry.id}\` (${entry.status})`
        : `\nTrailer: Why-Change: ${entry.id} [${entry.status}]`);
      if (entry.change) printChange(io, root, entry.change, { includeDiff, format });
      else io.log(`Capsule ${entry.id} was not found in .why/changes/.`);
    }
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
    if (!requestedPath) throw new Error('usage: why blame <file[:line]>');
    const lineMatch = requestedPath.match(/^(.*):(\d+)$/);
    if (lineMatch && lineMatch[1]) {
      const normalized = normalizeProjectPath(root, lineMatch[1]);
      const result = blameLine(root, normalized, Number(lineMatch[2]));
      io.log(`${normalized}:${result.line}  ${result.uncommitted ? '(uncommitted)' : result.commit.slice(0, 7)}  ${result.author} — ${result.summary}`);
      io.log(`  Line: ${result.content}`);
      if (result.uncommitted) return;
      if (!result.entries.length) {
        io.log('  No Why-Change trailer found on this commit.');
        return;
      }
      for (const entry of result.entries) {
        io.log(`  Why-Change: ${entry.id} [${entry.status}]`);
        if (entry.change) {
          io.log(`    Goal: ${entry.change.label ?? 'Agent session'}`);
          const links = linkedDecisions(root, entry.id);
          if (links.length) io.log(`    Decisions: ${links.join(', ')}`);
          io.log(`    Inspect: why show ${entry.id} --diff`);
        }
      }
      return;
    }
    const normalized = normalizeProjectPath(root, requestedPath);
    const matches = listChanges(root).flatMap((change) =>
      change.files.filter((file) => pathKey(file.path) === pathKey(normalized)).map((file) => ({ change, file })),
    );
    if (!matches.length) {
      io.log(`No captured agent edits for ${requestedPath}.`);
      return;
    }
    const commitsByChange = commitIndex(root);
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
      const commits = commitsByChange.get(change.id) ?? [];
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

function printChange(io, root, change, { includeDiff = false, format = 'text' } = {}) {
  const review = changeReviewState(root, change);
  const links = linkedDecisions(root, change.id);
  const commits = commitsForChange(root, change.id);
  let diffByFile = new Map();
  let diffWarning = null;
  let diffRef = null;
  if (includeDiff && change.capsule) {
    try {
      const match = capsuleDiff(root, change.id, commits);
      diffRef = match.ref;
      diffByFile = splitPatchByFile(match.patch.toString('utf8'));
    } catch (error) {
      diffWarning = error.message;
    }
  }

  if (format === 'md') {
    io.log(`## ${change.id} — ${change.label ?? 'Agent session'}`);
    io.log(`- **Agent:** ${change.agent ?? 'unknown agent'} | **Review:** ${stateLabel(review.state)} | **Captured:** ${change.capturedAt}`);
    if (change.capsule) {
      io.log(`- **Goal:** ${change.capsule.goal}`);
      io.log(`- **Patch SHA-256:** \`${change.capsule.patchSha256}\`${diffRef ? ` (matched \`${diffRef}\`)` : ''}`);
      if (links.length) io.log(`- **Linked decisions:** ${links.map((d) => `\`${d}\``).join(', ')}`);
      if (commits.length) io.log(`- **Git commits:** ${commits.map((c) => `\`${c.slice(0, 7)}\``).join(', ')}`);
      for (const test of change.capsule.tests) {
        io.log(`- **Test reported:** \`${test.command}\` (exit ${test.exitCode}, scope: ${test.scope ?? 'unknown'})`);
      }
    } else if (links.length) {
      io.log(`- **Linked decisions:** ${links.map((d) => `\`${d}\``).join(', ')}`);
    }
    if (review.staleFiles.length) io.log(`- **Stale files:** ${review.staleFiles.map((f) => `\`${f}\``).join(', ')}`);
    if (change.requests.length) {
      io.log('\n### Requests');
      for (const request of change.requests) io.log(`- ${request}`);
    }
    if (diffWarning) io.log(`\n> Diff unavailable: ${diffWarning}`);
    for (const file of change.files) {
      io.log(`\n### \`${file.path}\``);
      for (const edit of file.edits) {
        if (edit.agentRemark) io.log(`- **Remark (${edit.tool} · \`${edit.sourceStep}\`):** ${edit.agentRemark}`);
      }
      const fileDiff = diffByFile.get(file.path);
      if (fileDiff) {
        io.log('\n```diff');
        io.log(fileDiff);
        io.log('```');
      } else if (!includeDiff) {
        for (const edit of file.edits) {
          for (const hunk of edit.hunks) {
            io.log(`\`\`\`diff\n@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
            for (const line of hunk.lines) io.log(line);
            io.log('```');
          }
        }
      }
    }
    return;
  }

  io.log(`${change.id} — ${change.label ?? 'Agent session'} (${change.agent ?? 'unknown agent'})`);
  io.log(`Captured: ${change.capturedAt} | Session: ${change.sessionId} | Review: ${stateLabel(review.state)}`);
  if (review.reviewedAt) io.log(`Acknowledged: ${review.reviewedAt}`);
  if (review.staleFiles.length) io.log(`Changed since acknowledgement: ${review.staleFiles.join(', ')}`);
  if (change.capsule) {
    io.log(`\nGoal: ${change.capsule.goal}`);
    io.log(`Base commit: ${change.capsule.baseCommit}`);
    io.log(`Staged code-diff SHA-256: ${change.capsule.patchSha256}${diffRef ? ` (matched ${diffRef})` : ''}`);
    if (change.capsule.decisions.length) io.log(`Decision evidence: ${change.capsule.decisions.join(', ')}`);
    for (const test of change.capsule.tests) {
      io.log(`Test reported: ${test.command} (exit ${test.exitCode}, scope: ${test.scope ?? 'unknown'})`);
    }
    io.log(`Verify diff: why verify ${change.id}`);
    io.log(`View diff: why diff ${change.id}`);
  }
  for (const request of change.requests) io.log(`\nRequest: ${request}`);
  if (links.length) io.log(`\nLinked decisions: ${links.join(', ')}`);
  if (commits.length) io.log(`Git commits: ${commits.join(', ')}`);
  if (diffWarning) io.log(`\nDiff unavailable: ${diffWarning}`);
  for (const file of change.files) {
    io.log(`\n## ${file.path}`);
    for (const edit of file.edits) {
      io.log(`${edit.tool} ${edit.sourceStep} (+${edit.added} −${edit.removed})`);
      if (edit.agentRemark) io.log(`Agent remark: ${edit.agentRemark}`);
      if (!includeDiff) {
        for (const hunk of edit.hunks) {
          io.log(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
          for (const line of hunk.lines) io.log(line);
        }
      }
    }
    const fileDiff = diffByFile.get(file.path);
    if (fileDiff) io.log(fileDiff);
  }
}

function matchingLine(text, needle) {
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && trimmed.toLowerCase().includes(needle)) {
      return trimmed.length > 140 ? `${trimmed.slice(0, 140)}…` : trimmed;
    }
  }
  return null;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function parseSinceTimestamp(spec) {
  const rel = String(spec).trim().match(/^(\d+)([mhd])$/i);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const factor = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
    return Date.now() - amount * factor;
  }
  const parsed = Date.parse(spec);
  if (Number.isNaN(parsed)) throw new Error(`invalid --since value: ${spec} (use e.g. 24h, 7d, or an ISO-8601 date)`);
  return parsed;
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
  why search <query> [--limit N]                find why something exists across decisions and changes
  why recap [--since 24h|7d|<date>]             summarize recent agent activity and attention items
  why status                                    count changes needing review
  why doctor                                    check store health, guardrails, hooks, and secret patterns
  why show <D-ID|C-ID|git-ref> [--diff] [--format text|md]  inspect a record or commit with net diff
  why blame <file[:line]>                       show captured edits or Git-line provenance
  why review [C-ID]                             list pending or stale changes
  why review mark <C-ID>                        acknowledge the current file snapshots
  why verify <C-ID>                             verify the current/linked Git diff hash
  why diff <C-ID>                               show the matching Git diff
  why audit [rev-range] [--strict]              verify Why-Change trailers across Git commits
  why hooks [install|status]                    manage non-blocking Git trailer hooks
  why link <D-ID> <C-ID>                        link a design decision to a change
  why unlink <D-ID> <C-ID>                      remove a decision link (recorded as an event)

Commit capsules with a Why-Change trailer; Git history lookup survives rebases.

Run commands inside an initialized project. Records are local files in .why/.`;
}
