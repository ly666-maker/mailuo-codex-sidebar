import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHistory } from '../src/server/history.mjs';

function fixture(t, sqlite = false) {
  const home = mkdtempSync(path.join(tmpdir(), 'mailuo-test-'));
  mkdirSync(path.join(home, 'sessions'));
  const history = createHistory(home);
  const meta = { id: 'current', cwd: '\\\\?\\C:\\project', updatedAt: 1000, rolloutPath: path.join(home, 'sessions', 'report.jsonl') };
  let db;
  t.after(() => {
    history.close();
    db?.close();
    rmSync(home, { recursive: true, force: true });
  });
  const read = (override = {}) => history.read({ ...meta, ...override });
  if (!sqlite) return { meta, home, read };
  db = new DatabaseSync(path.join(home, 'thread_history_11.sqlite'));
  db.exec("CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal,status,started_at,completed_at); " +
    "CREATE TABLE thread_items(thread_id,turn_id,rollout_ordinal,created_at_ms,item_type,item_json,updated_at_ordinal); " +
    "INSERT INTO thread_turns VALUES ('current','a',0,'inProgress',2,NULL)");
  const put = db.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?)');
  let ordinal = 0;
  function insert(item, tid = meta.id) {
    ordinal++;
    put.run(tid, 'a', ordinal, 2000 + ordinal, item.type, JSON.stringify(item), ordinal);
  }
  return { meta, read, db, insert };
}

const user = text => ({ type: 'userMessage', content: [{ type: 'text', text }, { type: 'image', url: 'hidden' }] });
const answer = (text, phase = 'final_answer') => ({ type: 'agentMessage', text, phase });
const event = (type, fields = {}) => JSON.stringify({
  timestamp: '2026-01-01T00:00:00.000Z', type: 'event_msg', payload: { type, ...fields }
}) + '\n';

test('only visible SQLite events are returned, with turn status and live changes', t => {
  const { read, db, insert, meta } = fixture(t, true);
  writeFileSync(meta.rolloutPath, event('user_message', { message: 'hidden' }));
  insert(user('hidden'), 'another-thread');
  insert(user('修复导出'));
  insert({ type: 'commandExecution', aggregatedOutput: 'hidden' });
  insert({ type: 'reasoning', text: 'hidden' });
  insert(answer('hidden', 'analysis'));
  insert(user('<environment_context>hidden</environment_context>'));
  insert(answer('已复现', 'commentary'));
  insert({
    type: 'fileChange', status: 'completed', changes: [
      { path: 'C:\\project\\src\\app.js', kind: { type: 'update' }, diff: 'hidden' },
      { path: 'C:\\project\\..\\other\\hidden', kind: { type: 'add' } },
      { path: 'D:\\hidden', kind: { type: 'add' } }
    ]
  });
  insert({ type: 'fileChange', status: 'failed', changes: [{ path: 'hidden' }] });
  const before = read();
  assert.equal(before.source, 'sqlite');
  assert.equal(before.status, 'working');
  assert.deepEqual(before.messages, [
    { text: '修复导出', at: 2002, turnId: 'a', role: 'user', phase: 'user' },
    { text: '已复现', at: 2007, turnId: 'a', role: 'assistant', phase: 'progress' }
  ]);
  assert.deepEqual(before.files, [{ path: 'src/app.js', at: 2008, action: 'update' }]);
  assert.doesNotMatch(JSON.stringify(before), /hidden/);
  assert.deepEqual(read(), before);
  insert(answer('导出已恢复'));
  assert.equal(read().messages.at(-1).phase, 'final');
  db.prepare('UPDATE thread_items SET item_json=?,updated_at_ordinal=12 WHERE rollout_ordinal=10')
    .run(JSON.stringify(answer('导出已恢复并验证')));
  assert.equal(read().messages.at(-1).text, '导出已恢复并验证');
  db.exec("UPDATE thread_turns SET status='completed', completed_at=6");
  assert.equal(read().status, 'done');
  assert.equal(read().updatedAt, 6000);
  db.exec("UPDATE thread_turns SET status='interrupted'");
  assert.equal(read().status, 'stopped');
  db.exec("UPDATE thread_turns SET status='failed'");
  assert.equal(read().status, 'failed');
});

test('caps long histories, keeping the original goal and newest messages', t => {
  const { read, insert, db } = fixture(t, true);
  db.exec('BEGIN');
  insert(user('初始目标'));
  for (let i = 0; i < 350; i++) insert(answer(String(i)));
  insert(answer('x'.repeat(50_000) + '完毕'));
  db.exec('COMMIT');
  const { messages, truncated } = read();
  assert.equal(truncated, true);
  assert.equal(messages.length, 321);
  assert.equal(messages[0].text, '初始目标');
  assert.equal(messages.at(-2).text, '349');
  assert.equal(messages.at(-1).text.length, 8000);
  assert.match(messages.at(-1).text, /完毕$/);
});

test('a long rollout retains the original goal and latest reply without loading the full log', t => {
  const { read, meta } = fixture(t);
  writeFileSync(meta.rolloutPath,
    JSON.stringify({ type: 'session_meta', payload: { id: meta.id } }) + '\n' +
    event('user_message', { message: '目标' }) +
    event('item_completed', { item: { type: 'CommandExecution', output: 'x'.repeat(5_000_000) } }) +
    event('agent_message', { message: '结果' }) +
    event('task_complete'));
  const data = read();
  assert.equal(data.truncated, true);
  assert.deepEqual(data.messages.map(m => m.text), ['目标', '结果']);
});

test('reads both older and current JSONL events, ignoring partial writes and internal items', t => {
  const { meta, read } = fixture(t);
  const chunk = event('task_complete');
  writeFileSync(meta.rolloutPath,
    JSON.stringify({ type: 'session_meta', payload: { id: meta.id } }) + '\n' +
    JSON.stringify({ type: 'response_item', payload: { role: 'user', content: 'hidden' } }) + '\n' +
    event('task_started', { turn_id: 'one' }) +
    event('user_message', { message: '旧版需求' }) +
    event('patch_apply_end', { success: true, changes: { 'one.txt': { type: 'add', content: 'hidden' } } }) +
    event('agent_message', { message: '已确认' }) +
    event('task_complete') +
    event('task_started', { turn_id: 'two' }) +
    event('item_completed', { item: { ...user('新版需求'), type: 'UserMessage' } }) +
    event('item_completed', { item: { type: 'Reasoning', text: 'hidden' } }) +
    event('item_completed', { item: { type: 'FileChange', status: 'completed', changes: { 'two.txt': { type: 'delete' } } } }) +
    event('item_completed', { item: { type: 'AgentMessage', content: [{ type: 'Text', text: '完成' }], phase: 'final_answer' } }) +
    chunk.slice(0, -4));
  const value = read();
  assert.equal(value.source, 'jsonl');
  assert.equal(value.status, 'working');
  assert.equal(value.truncated, true);
  assert.deepEqual(value.messages.map(m => m.text), ['旧版需求', '已确认', '新版需求', '完成']);
  assert.deepEqual(value.messages.map(m => m.turnId), ['one', 'one', 'two', 'two']);
  assert.deepEqual(value.files.map(f => f.action), ['add', 'delete']);
  assert.doesNotMatch(JSON.stringify(value), /hidden/);
  appendFileSync(meta.rolloutPath, chunk.slice(-4));
  assert.equal(read().status, 'done');
  assert.equal(read().truncated, false);
});

test('rejects paths outside sessions, directory links and foreign session metadata', t => {
  const { meta, read, home } = fixture(t);
  const outside = path.join(home, 'unrelated');
  mkdirSync(outside);
  const file = path.join(outside, 'record.jsonl');
  writeFileSync(file, event('user_message', { message: 'private' }));
  assert.equal(read({ rolloutPath: file }).source, 'none');
  const link = path.join(home, 'sessions', 'link');
  symlinkSync(outside, link, 'junction');
  assert.equal(read({ rolloutPath: path.join(link, 'record.jsonl') }).source, 'none');
  writeFileSync(meta.rolloutPath, JSON.stringify({ type: 'session_meta', payload: { id: 'other' } }) + '\n' +
    event('user_message', { message: 'private' }));
  assert.equal(read().source, 'none');
});
