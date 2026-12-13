import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_ITEMS = 320;
const MAX_TEXT = 8_000;
const MAX_TAIL = 4 * 1024 * 1024;
const statuses = new Map([
  ['completed', 'done'], ['inProgress', 'working'], ['in_progress', 'working'],
  ['failed', 'failed'], ['interrupted', 'stopped'], ['aborted', 'stopped']
]);

function empty(source) {
  return { messages: [], files: [], status: 'unknown', updatedAt: 0, source, truncated: false };
}

// Historical Windows records can mix the extended path prefix and ordinary paths.
function projectPath(cwd, value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || !cwd) return null;
  const impl = /^(?:[A-Za-z]:|\\\\)/.test(cwd) ? path.win32 : path;
  const plain = p => p.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  const base = plain(cwd);
  const local = impl.relative(base, impl.resolve(base, plain(value)));
  if (!local || impl.isAbsolute(local) || local === '..' || local.startsWith('..' + impl.sep)) return null;
  return local.replaceAll('\\', '/');
}

function changes(result, cwd, item, at) {
  if (item.success === false || (item.status && item.status.toLowerCase() !== 'completed')) return;
  const list = Array.isArray(item.changes) ? item.changes :
    Object.entries(item.changes ?? {}).map(([path, kind]) => ({ path, kind }));
  // SQLite is consumed in descending order, then the whole result is reversed.
  if (result.source === 'sqlite') list.reverse();
  for (const change of list) {
    const kind = change?.kind;
    const move = kind?.move_path ?? kind?.movePath;
    const file = projectPath(cwd, move || change?.path);
    if (!file) continue;
    const type = String(kind?.type ?? kind).toLowerCase();
    const action = move ? 'move' : ['add', 'delete'].includes(type) ? type : 'update';
    result.files.push({ path: file, at, action });
  }
}

function visibleItem(result, meta, item, at, turnId) {
  const type = item?.type?.toLowerCase();
  if (type === 'filechange' || type === 'patch_apply_end') {
    changes(result, meta.cwd, item, at);
    return;
  }
  const user = type === 'usermessage' || type === 'user_message';
  if (!user && type !== 'agentmessage' && type !== 'agent_message') return;
  if (!user && item.phase && !['commentary', 'final_answer', 'final'].includes(item.phase)) return;
  const body = item.text ?? item.message ?? (Array.isArray(item.content) ? item.content
    .filter(part => part?.type?.toLowerCase() === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n') : '');
  if (typeof body !== 'string') return;
  let text = body.trim();
  if (!text || /^<(?:environment_context|user_instructions|subagent_notification|turn_aborted|permissions|collaboration_mode)\b/i.test(text)
    || /^# AGENTS\.md instructions for /i.test(text)) return;
  if (text.length > MAX_TEXT) {
    text = text.slice(0, MAX_TEXT - 1001) + '…' + text.slice(-1000);
    result.truncated = true;
  }
  result.messages.push({
    role: user ? 'user' : 'assistant', text, at, turnId,
    phase: user ? 'user' : item.phase === 'commentary' ? 'progress' : 'final'
  });
}

function finish(result) {
  if (result.messages.length > MAX_ITEMS) {
    const first = result.messages.find(m => m.role === 'user');
    result.messages = result.messages.slice(-MAX_ITEMS);
    if (first && !result.messages.includes(first)) result.messages.unshift(first);
    result.truncated = true;
  }
  if (result.files.length > MAX_ITEMS) {
    result.files = result.files.slice(-MAX_ITEMS);
    result.truncated = true;
  }
  if (result.status === 'unknown' && result.messages.at(-1)?.phase === 'final') result.status = 'done';
  return result;
}

function openProjection(home) {
  const names = readdirSync(home).filter(name => /^thread_history_\d+\.sqlite$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const name of names) {
    let db;
    try {
      const filename = path.join(home, name);
      if (!lstatSync(filename).isFile()) continue;
      db = new DatabaseSync(filename, { readOnly: true, timeout: 80 });
      db.exec('PRAGMA query_only = ON');
      const visible = "FROM thread_items WHERE thread_id = ? AND item_type IN ('agentMessage','userMessage','fileChange')";
      const cols = 'turn_id, rollout_ordinal, created_at_ms';
      // Never hydrate tool output, images, or reasoning rows. Iterate large changes one at a time.
      const select = `SELECT ${cols}, CASE WHEN length(CAST(item_json AS BLOB)) <= 16777216 THEN item_json END AS data`;
      const recent = db.prepare(`${select} ${visible} ORDER BY rollout_ordinal DESC LIMIT ${MAX_ITEMS + 1}`);
      const updated = db.prepare('PRAGMA table_info(thread_items)').all().some(c => c.name === 'updated_at_ordinal');
      const head = db.prepare(`SELECT ${cols} ${updated ? ', updated_at_ordinal' : ''} ${visible} ORDER BY rollout_ordinal DESC LIMIT 1`);
      const first = db.prepare(`${select} FROM thread_items WHERE thread_id = ? AND item_type = 'userMessage' ORDER BY rollout_ordinal LIMIT 1`);
      const hasTurns = db.prepare("SELECT 1 FROM sqlite_master WHERE name='thread_turns'").get();
      const turn = hasTurns && db.prepare('SELECT turn_id,status,started_at,completed_at FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1');
      return { db, recent, head, first, turn };
    } catch {
      db?.close();
    }
  }
}

function readProjection(projection, meta, cached) {
  const { head, recent, turn, first } = projection;
  const row = head.get(meta.id);
  if (!row) return;
  const last = turn?.get(meta.id);
  const key = JSON.stringify([meta.cwd, row, last]);
  if (cached?.key === key) return cached;
  const result = empty('sqlite');
  result.status = statuses.get(last?.status) ?? 'unknown';
  result.updatedAt = Math.max(row.created_at_ms || 0, (last?.completed_at || last?.started_at || 0) * 1000);
  function add(item) {
    if (!item.data) { result.truncated = true; return; }
    try {
      visibleItem(result, meta, JSON.parse(item.data), item.created_at_ms, item.turn_id);
    } catch {
      result.truncated = true;
    }
  }
  let count = 0;
  let firstOrdinal;
  for (const item of recent.iterate(meta.id)) {
    if (++count > MAX_ITEMS) {
      result.truncated = true;
      const start = first.get(meta.id);
      if (start && start.rollout_ordinal < firstOrdinal) add(start);
      break;
    }
    firstOrdinal = item.rollout_ordinal;
    add(item);
  }
  // Rows were read newest first to avoid scanning every tool event in old sessions.
  result.messages.reverse();
  result.files.reverse();
  return { key, value: finish(result) };
}

function sessionPath(home, rolloutPath) {
  if (!rolloutPath || !rolloutPath.endsWith('.jsonl')) return;
  const file = path.resolve(home, rolloutPath);
  function allowed(candidate) {
    const relative = path.relative(home, candidate);
    return /^(?:sessions|archived_sessions)[\\/]/.test(relative) && !path.isAbsolute(relative);
  }
  if (!allowed(file) || !lstatSync(file).isFile()) return;
  const real = realpathSync.native(file);
  if (allowed(real)) return real;
}

function readRange(fd, start, count) {
  const buffer = Buffer.alloc(count);
  const n = readSync(fd, buffer, 0, count, start);
  return buffer.toString('utf8', 0, n);
}

function readRollout(home, meta, cached) {
  const file = sessionPath(home, meta.rolloutPath);
  if (!file) return;
  const stats = statSync(file);
  const key = JSON.stringify([meta.cwd, file, stats.size, stats.mtimeMs]);
  if (cached?.key === key) return cached;
  const fd = openSync(file, 'r');
  const result = empty('jsonl');
  let lines;
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, size - MAX_TAIL);
    lines = readRange(fd, start, size - start).split('\n');
    if (start) {
      result.truncated = true;
      lines.shift();
      // Recover the initial request even when the intervening tools produced megabytes.
      const prefix = readRange(fd, 0, Math.min(start, 256 * 1024)).split('\n');
      prefix.pop();
      const first = prefix.find(line => /"type"\s*:\s*"(UserMessage|user_message|userMessage)"/.test(line));
      lines.unshift(prefix[0], ...(first ? [first] : []));
    }
  } finally {
    closeSync(fd);
  }
  let turnId = '';
  for (const line of lines) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      const p = entry.payload;
      if (entry.type === 'session_meta' && p.id && p.id !== meta.id) return;
      // response_item can include system context disguised as a user message.
      if (entry.type !== 'event_msg' || !p || (p.thread_id && p.thread_id !== meta.id)) continue;
      const at = Number(p.completed_at_ms) || Date.parse(entry.timestamp) || 0;
      turnId = p.turn_id || turnId;
      switch (p.type) {
        case 'task_started': case 'turn_started': result.status = 'working'; break;
        case 'task_complete': case 'turn_completed': result.status = 'done'; break;
        case 'turn_aborted': result.status = 'stopped'; break;
        case 'turn_failed': result.status = 'failed'; break;
        case 'item_completed': case 'agent_message': case 'user_message': case 'patch_apply_end':
          visibleItem(result, meta, p.item ?? p, at, turnId);
          break;
        default: continue;
      }
      result.updatedAt = Math.max(result.updatedAt, at);
    } catch {
      // A writer can be in the middle of its last JSON line.
      result.truncated = true;
    }
  }
  return { key, value: finish(result) };
}

/** A read-only, in-memory view of selected Codex threads. Callers own project/account selection. */
export function createHistory(codexHome) {
  const home = path.resolve(codexHome);
  const cache = new Map();
  let projection;
  let retryAfter = 0;
  return {
    read(meta) {
      const cached = cache.get(meta.id);
      let record;
      try {
        if (!projection && Date.now() >= retryAfter) {
          projection = openProjection(home);
          retryAfter = Date.now() + 5000;
        }
        if (projection) record = readProjection(projection, meta, cached);
      } catch {
        projection?.db.close();
        projection = undefined;
      }
      if (!record) {
        try { record = readRollout(home, meta, cached); } catch { /* Missing or inaccessible rollout. */ }
      }
      if (record) {
        cache.delete(meta.id);
        cache.set(meta.id, record);
        if (cache.size > 64) cache.delete(cache.keys().next().value);
      }
      const value = record?.value ?? empty('none');
      return { ...value, updatedAt: Math.max(value.updatedAt, meta.updatedAt || 0) };
    },
    close() {
      projection?.db.close();
      projection = undefined;
      cache.clear();
    }
  };
}
