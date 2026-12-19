import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);
const MAX_EVIDENCE_CHARS = 2000;
const MAX_TRANSCRIPT_BYTES = 100 * 1024 * 1024;

export function captureClaudeTranscript(root, transcriptPath, options = {}) {
  const { input, transcript } = readTranscript(transcriptPath);
  const lines = transcript.toString('utf8').split(/\r?\n/).filter((line) => line.trim());
  const pending = new Map();
  const files = new Map();
  const requests = [];
  const warnings = [];
  let request = '';
  let remarks = [];
  let sessionId = options.sessionId ?? null;
  let cwd = root;
  let malformed = 0;
  let outsideFiles = 0;
  let editsWithoutPatch = 0;
  let untrackedMutationCalls = 0;

  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      malformed++;
      continue;
    }
    if (!record || typeof record !== 'object' || record.isSidechain) continue;
    sessionId ??= record.sessionId ?? record.session_id ?? null;
    if (typeof record.cwd === 'string') cwd = record.cwd;

    const content = record.message?.content;
    if (record.type === 'assistant' && Array.isArray(content)) {
      content.forEach((block, index) => {
        const itemId = content.length > 1 ? `${record.uuid ?? 'assistant'}:${index}` : (record.uuid ?? 'assistant');
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          remarks = [...remarks, clip(block.text.trim())].slice(-3);
        } else if (block?.type === 'tool_use' && EDIT_TOOLS.has(block.name)) {
          pending.set(block.id, {
            name: block.name,
            itemId,
            note: remarks.at(-1) ?? null,
            path: typeof block.input?.file_path === 'string' ? block.input.file_path : null,
          });
        } else if (block?.type === 'tool_use' && ['Bash', 'NotebookEdit'].includes(block.name)) {
          untrackedMutationCalls++;
        }
      });
      continue;
    }

    if (record.type !== 'user' || record.isCompactSummary) continue;
    if (typeof content === 'string' || (Array.isArray(content) && !content.some((block) => block?.type === 'tool_result'))) {
      const text = typeof content === 'string'
        ? content
        : content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
      if (!record.isMeta && text.trim()) {
        request = clip(text.trim());
        addRequest(requests, request);
        remarks = [];
      }
      continue;
    }

    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== 'tool_result') continue;
      const call = pending.get(block.tool_use_id);
      if (!call) continue;
      pending.delete(block.tool_use_id);
      const result = record.toolUseResult;
      if (block.is_error || !result || typeof result !== 'object') continue;
      const rawPath = typeof result.filePath === 'string' ? result.filePath : call.path;
      if (!rawPath) continue;
      const filePath = projectPath(root, cwd, rawPath);
      if (filePath === null) {
        outsideFiles++;
        continue;
      }
      const hunks = normalizeHunks(result.structuredPatch);
      if (!hunks.length && call.name === 'Write' && typeof result.content === 'string') {
        hunks.push(...newFileHunks(result.content));
      }
      if (!hunks.length) {
        editsWithoutPatch++;
        continue;
      }
      addEdit(files, filePath, {
        tool: call.name,
        sourceStep: call.itemId,
        request: request || null,
        agentRemark: call.note,
        hunks,
      });
    }
  }

  if (malformed) warnings.push(`${malformed} malformed JSONL line(s) were skipped.`);
  if (outsideFiles) warnings.push(`${outsideFiles} edit(s) outside the project were excluded.`);
  if (editsWithoutPatch) warnings.push(`${editsWithoutPatch} edit(s) had no supported patch data and were skipped.`);
  if (untrackedMutationCalls) warnings.push(`${untrackedMutationCalls} shell/notebook call(s) were not attributed and may have changed files.`);
  return finishCapture(input, transcript, files, requests, {
    agent: 'Claude Code',
    format: 'claude-code-jsonl',
    label: options.label,
    sessionId,
  }, warnings);
}

/**
 * Agent-neutral JSONL import contract. Each line is a `session`, `request`, or `edit` event.
 * The event format deliberately contains evidence and patches, not model-generated conclusions.
 */
export function captureWhyJsonl(root, transcriptPath, options = {}) {
  const { input, transcript } = readTranscript(transcriptPath);
  const files = new Map();
  const requests = [];
  const warnings = [];
  let sessionId = options.sessionId ?? null;
  let agent = 'unspecified';
  let currentRequest = '';
  let malformed = 0;
  let outsideFiles = 0;
  let editsWithoutPatch = 0;
  const lines = transcript.toString('utf8').split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      malformed++;
      continue;
    }
    if (event?.type === 'session') {
      if (!sessionId && typeof event.sessionId === 'string') sessionId = event.sessionId;
      if (typeof event.agent === 'string') agent = clip(event.agent);
      continue;
    }
    if (event?.type === 'request') {
      if (typeof event.text !== 'string' || !event.text.trim()) continue;
      currentRequest = clip(event.text.trim());
      addRequest(requests, currentRequest);
      continue;
    }
    if (event?.type !== 'edit') continue;
    if (typeof event.path !== 'string' || !event.path.trim()) {
      editsWithoutPatch++;
      continue;
    }
    const filePath = projectPath(root, root, event.path);
    if (filePath === null) {
      outsideFiles++;
      continue;
    }
    const hunks = normalizeHunks(event.hunks);
    if (!hunks.length) {
      editsWithoutPatch++;
      continue;
    }
    const request = typeof event.request === 'string' ? clip(event.request.trim()) : currentRequest;
    addRequest(requests, request);
    addEdit(files, filePath, {
      tool: typeof event.tool === 'string' ? clip(event.tool) : 'edit',
      sourceStep: typeof event.sourceStep === 'string' ? clip(event.sourceStep) : `line-${index + 1}`,
      request: request || null,
      agentRemark: typeof event.agentRemark === 'string' ? clip(event.agentRemark.trim()) || null : null,
      hunks,
    });
  }

  if (malformed) warnings.push(`${malformed} malformed JSONL line(s) were skipped.`);
  if (outsideFiles) warnings.push(`${outsideFiles} edit(s) outside the project were excluded.`);
  if (editsWithoutPatch) warnings.push(`${editsWithoutPatch} edit event(s) were missing a path or patch and were skipped.`);
  return finishCapture(input, transcript, files, requests, {
    agent,
    format: 'why-jsonl',
    label: options.label,
    sessionId,
  }, warnings);
}

function readTranscript(transcriptPath) {
  const input = path.resolve(transcriptPath);
  if (statSync(input).size > MAX_TRANSCRIPT_BYTES) {
    throw new Error('transcript exceeds the 100 MiB safety limit; split or export a smaller completed session');
  }
  return { input, transcript: readFileSync(input) };
}

function finishCapture(input, transcript, files, requests, metadata, warnings) {
  const capturedFiles = [...files.values()];
  if (!capturedFiles.length) return { change: null, warnings };
  const capturedAt = new Date().toISOString();
  const id = `C-${capturedAt.replace(/[-:.]/g, '').replace('Z', '')}-${randomBytes(3).toString('hex')}`;
  return {
    change: {
      schemaVersion: 1,
      id,
      sessionId: metadata.sessionId ?? `local-${createHash('sha256').update(input).digest('hex').slice(0, 12)}`,
      agent: metadata.agent,
      label: metadata.label ?? null,
      capturedAt,
      source: {
        format: metadata.format,
        transcriptName: path.basename(input),
        sha256: createHash('sha256').update(transcript).digest('hex'),
      },
      requests,
      files: capturedFiles,
    },
    warnings,
  };
}

function projectPath(root, cwd, rawPath) {
  const absolute = path.resolve(cwd, rawPath);
  const relative = path.relative(root, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  if (containsSymlink(root, relative)) return null;
  return relative.split(path.sep).join('/');
}

function containsSymlink(root, relativePath) {
  let current = root;
  for (const segment of relativePath.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }
  return false;
}

function addRequest(requests, request) {
  if (request && !requests.includes(request)) requests.push(request);
}

function addEdit(files, filePath, edit) {
  let file = files.get(filePath);
  if (!file) {
    file = { path: filePath, edits: [] };
    files.set(filePath, file);
  }
  const counts = countHunkLines(edit.hunks);
  file.edits.push({ ...edit, added: counts.added, removed: counts.removed });
}

function normalizeHunks(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((hunk) => Array.isArray(hunk?.lines)).map((hunk) => ({
    oldStart: Number(hunk.oldStart) || 0,
    oldLines: Number(hunk.oldLines) || 0,
    newStart: Number(hunk.newStart) || 0,
    newLines: Number(hunk.newLines) || 0,
    lines: hunk.lines.map(String),
  }));
}

function newFileHunks(content) {
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) return [];
  return [{
    oldStart: 0,
    oldLines: 0,
    newStart: 1,
    newLines: lines.length,
    lines: lines.map((line) => `+${line}`),
  }];
}

function countHunkLines(hunks) {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) removed++;
    }
  }
  return { added, removed };
}

function clip(text) {
  return text.length > MAX_EVIDENCE_CHARS ? `${text.slice(0, MAX_EVIDENCE_CHARS)}…` : text;
}
