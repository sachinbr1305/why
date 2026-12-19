import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const STORE_DIR = '.why';
export const SCHEMA_VERSION = 1;
export const DEFAULT_GUARDRAILS = {
  maxFilesPerCapsule: 100,
  maxPatchBytes: 2 * 1024 * 1024,
  maxEventTextChars: 2000,
  excludePaths: [],
  warnOnPotentialSecrets: true,
};
const ID_PATTERN = /^([DC])-[A-Za-z0-9-]+$/;

const SECRET_PATTERNS = [
  { name: 'private-key', regex: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  { name: 'aws-access-key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'github-token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'slack-token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'generic-api-key', regex: /\b(?:api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9_\-.]{16,}/i },
];

export function initProject(directory) {
  const root = path.resolve(directory);
  const store = path.join(root, STORE_DIR);
  if (existsSync(store)) throw new Error(`already initialized: ${store}`);

  for (const name of ['decisions', 'changes', 'links', 'reviews', 'work']) mkdirSync(path.join(store, name), { recursive: true });
  writeFileSync(path.join(store, '.gitignore'), '/work/\n', { flag: 'wx' });
  writeFileSync(
    path.join(store, 'config.json'),
    `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, createdAt: new Date().toISOString(), guardrails: DEFAULT_GUARDRAILS }, null, 2)}\n`,
    { flag: 'wx' },
  );
  return root;
}

export function readConfig(root) {
  const configPath = path.join(root, STORE_DIR, 'config.json');
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  const custom = raw.guardrails && typeof raw.guardrails === 'object' ? raw.guardrails : {};
  const positiveInt = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
  const excludePaths = Array.isArray(custom.excludePaths)
    ? custom.excludePaths.filter((item) => typeof item === 'string' && item.trim() && !item.includes('..') && !path.isAbsolute(item)).map((item) => item.trim())
    : [];
  return {
    ...raw,
    guardrails: {
      maxFilesPerCapsule: positiveInt(custom.maxFilesPerCapsule, DEFAULT_GUARDRAILS.maxFilesPerCapsule),
      maxPatchBytes: positiveInt(custom.maxPatchBytes, DEFAULT_GUARDRAILS.maxPatchBytes),
      maxEventTextChars: positiveInt(custom.maxEventTextChars, DEFAULT_GUARDRAILS.maxEventTextChars),
      excludePaths,
      warnOnPotentialSecrets: typeof custom.warnOnPotentialSecrets === 'boolean'
        ? custom.warnOnPotentialSecrets
        : DEFAULT_GUARDRAILS.warnOnPotentialSecrets,
    },
  };
}

export function detectPotentialSecrets(text) {
  if (!text || typeof text !== 'string') return [];
  return SECRET_PATTERNS.filter((pattern) => pattern.regex.test(text)).map((pattern) => pattern.name);
}

export function storeStats(root) {
  const store = path.join(root, STORE_DIR);
  let totalBytes = 0;
  let fileCount = 0;
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        fileCount++;
        try {
          totalBytes += readFileSync(full).length;
        } catch {
          // Ignore unreadable transient files.
        }
      }
    }
  };
  walk(store);
  return { totalBytes, fileCount };
}

export function findProjectRoot(start = process.cwd()) {
  let directory = path.resolve(start);
  while (true) {
    const configPath = path.join(directory, STORE_DIR, 'config.json');
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      if (config.schemaVersion !== SCHEMA_VERSION) {
        throw new Error(`unsupported .why schema version: ${config.schemaVersion ?? 'missing'} (this CLI supports ${SCHEMA_VERSION})`);
      }
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error('not inside a why-enabled project; run `why init` first');
    directory = parent;
  }
}

export function listChanges(root) {
  const directory = path.join(root, STORE_DIR, 'changes');
  return readJsonDirectory(directory)
    .map((file) => readChange(file))
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

export function readChange(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function changePath(root, id) {
  assertId(id, 'C');
  return path.join(root, STORE_DIR, 'changes', `${id}.json`);
}

export function saveNewChange(root, change) {
  writeFileSync(changePath(root, change.id), `${JSON.stringify(change, null, 2)}\n`, { flag: 'wx' });
}

export function listDecisions(root) {
  const directory = path.join(root, STORE_DIR, 'decisions');
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => readDecision(path.join(directory, name)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function readDecision(file) {
  const text = readFileSync(file, 'utf8');
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!frontmatter) throw new Error(`invalid decision record: ${file}`);
  const fields = Object.fromEntries(
    frontmatter[1].split(/\r?\n/).map((line) => {
      const separator = line.indexOf(':');
      return separator < 0 ? [line, ''] : [line.slice(0, separator), line.slice(separator + 1).trim()];
    }),
  );
  return {
    id: fields.id,
    title: JSON.parse(fields.title),
    status: fields.status,
    date: fields.date,
    file,
    text,
  };
}

export function newDecisionId() {
  const time = new Date().toISOString().replace(/[-:.]/g, '').replace('Z', '');
  return `D-${time}-${randomBytes(3).toString('hex')}`;
}

export function decisionPath(root, id, title) {
  assertId(id, 'D');
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'decision';
  return path.join(root, STORE_DIR, 'decisions', `${id}-${slug}.md`);
}

export function writeDecision(root, decision) {
  const title = JSON.stringify(decision.title);
  const sections = [
    ['Context', decision.context],
    ['Decision', decision.decision],
    ['Rationale', decision.rationale],
    ['Alternatives considered', decision.alternatives],
    ['Consequences', decision.consequences],
  ];
  const body = sections.map(([heading, content]) => `## ${heading}\n\n${content?.trim() || '_Not recorded._'}`).join('\n\n');
  const text = `---\nid: ${decision.id}\ntitle: ${title}\nstatus: ${decision.status}\ndate: ${decision.date}\n---\n\n${body}\n`;
  writeFileSync(decision.file, text, { flag: 'wx' });
}

export function appendLinkEvent(root, changeId, decisionId, action) {
  assertId(changeId, 'C');
  assertId(decisionId, 'D');
  if (!['link', 'unlink'].includes(action)) throw new Error(`invalid link action: ${action}`);
  const createdAt = new Date().toISOString();
  const event = { schemaVersion: SCHEMA_VERSION, action, changeId, decisionId, createdAt };
  const directory = path.join(root, STORE_DIR, 'links', changeId);
  mkdirSync(directory, { recursive: true });
  const name = `${createdAt.replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}.json`;
  writeFileSync(path.join(directory, name), `${JSON.stringify(event, null, 2)}\n`, { flag: 'wx' });
}

export function linkedDecisions(root, changeId) {
  assertId(changeId, 'C');
  const directory = path.join(root, STORE_DIR, 'links', changeId);
  if (!existsSync(directory)) return [];
  const latest = new Map();
  for (const file of readJsonDirectory(directory)) {
    const event = JSON.parse(readFileSync(file, 'utf8'));
    latest.set(event.decisionId, event);
  }
  return [...latest.values()]
    .filter((event) => event.action === 'link')
    .map((event) => event.decisionId)
    .sort();
}

export function appendReviewEvent(root, change) {
  assertId(change.id, 'C');
  const createdAt = new Date().toISOString();
  const fileStates = change.files.map((file) => currentFileState(root, file.path));
  const event = { schemaVersion: SCHEMA_VERSION, changeId: change.id, createdAt, fileStates };
  const directory = path.join(root, STORE_DIR, 'reviews', change.id);
  mkdirSync(directory, { recursive: true });
  const name = `${createdAt.replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}.json`;
  writeFileSync(path.join(directory, name), `${JSON.stringify(event, null, 2)}\n`, { flag: 'wx' });
  return event;
}

export function changeReviewState(root, change) {
  assertId(change.id, 'C');
  const directory = path.join(root, STORE_DIR, 'reviews', change.id);
  if (!existsSync(directory)) return { state: 'pending', reviewedAt: null, staleFiles: [] };
  const events = readJsonDirectory(directory)
    .map((file) => JSON.parse(readFileSync(file, 'utf8')))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latest = events.at(-1);
  if (!latest?.fileStates) return { state: 'stale', reviewedAt: latest?.createdAt ?? null, staleFiles: change.files.map((file) => file.path) };
  const staleFiles = latest.fileStates
    .filter((saved) => !sameFileState(saved, currentFileState(root, saved.path)))
    .map((saved) => saved.path);
  return {
    state: staleFiles.length ? 'stale' : 'reviewed',
    reviewedAt: latest.createdAt,
    staleFiles,
  };
}

function currentFileState(root, relativePath) {
  const absolute = path.resolve(root, relativePath);
  const relative = path.relative(root, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`record contains a path outside the project: ${relativePath}`);
  }
  if (containsSymlink(root, relative)) {
    throw new Error(`refusing to fingerprint a symlinked project path: ${relativePath}`);
  }
  let descriptor;
  try {
    descriptor = openSync(absolute, 'r');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead;
    while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return {
      path: relative.split(path.sep).join('/'),
      exists: true,
      sha256: hash.digest('hex'),
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { path: relative.split(path.sep).join('/'), exists: false, sha256: null };
    throw error;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function sameFileState(left, right) {
  return left.path === right.path && left.exists === right.exists && left.sha256 === right.sha256;
}

function readJsonDirectory(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => path.join(directory, name));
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

function assertId(id, prefix) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id) || !id.startsWith(`${prefix}-`)) {
    throw new Error(`invalid ${prefix === 'C' ? 'change' : 'decision'} ID: ${id}`);
  }
}
