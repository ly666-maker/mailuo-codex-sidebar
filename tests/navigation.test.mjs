import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createFixture } from './fixture.mjs';

// Run the real HTTP server and isolated Codex indexes. Only the OS deep link
// is replaced. Every panel receives a separate ticket and browser session.
function setup(t) {
  const calls = [];
  const f = createFixture({ navigate(target) {
    calls.push(target);
    f.activate(target);
  } });
  t.after(f.close);
  const post = (path, token, data) => fetch(f.baseUrl + path, {
    method:'POST', headers:{ Origin:f.baseUrl, Authorization:'Bearer ' + token }, body:JSON.stringify(data)
  });
  async function panel(id) {
    const ticket = new URLSearchParams(new URL(await f.ticket(id)).hash.slice(1)).get('ticket');
    const { session } = await (await post('/session', '', { ticket })).json();
    assert.ok(session);
    const poll = (visible = true, etag) => fetch(f.baseUrl + '/view?id=' + id + '&visible=' + Number(visible), {
      headers:{ Authorization:'Bearer ' + session, ...(etag && { 'If-None-Match':etag }) }
    });
    return {
      session, poll,
      view: async visible => (await poll(visible)).json(),
      go: target => post('/navigate', session, { id, target })
    };
  }
  return { ...f, calls, panel, post };
}

test('current string and older object desktop routes resolve the same thread for the reader and width command', t => {
  const { ids, home, catalog, settings, binding } = setup(t);
  const set = settings.prepare("UPDATE settings SET value=? WHERE key='desktop-last-route-v1'");
  for (const route of ['/local/' + ids.peer + '?view=review', { route:'/local/' + ids.peer + '#details' }]) {
    set.run(JSON.stringify(route));
    assert.equal(catalog.snapshot(binding).active, ids.peer);
    assert.equal(catalog.bind().id, ids.peer);
    const check = spawnSync(process.execPath, ['scripts/width.mjs', '--check'], {
      env:{ ...process.env, CODEX_HOME:home, MAILUO_HOME:home, CODEX_THREAD_ID:ids.peer },
      windowsHide:true, encoding:'utf8'
    });
    assert.equal(check.status, 0, check.stderr);
  }
  for (const raw of ['{bad', 'null', '"/settings"', '"/local/not-a-thread"']) {
    set.run(raw);
    assert.equal(catalog.snapshot(binding).active, null);
  }
});

test('navigation requires a valid panel and one of its currently listed, still eligible targets', async t => {
  const { ids, panel, calls, state, settings, addPeer, post, admin } = setup(t);
  const first = await panel(ids.main);
  const second = await panel(ids.main);
  assert.notEqual(first.session, second.session);
  assert.equal((await first.go(ids.peer)).status, 403);
  await first.view();
  assert.equal((await second.go(ids.peer)).status, 403);
  assert.equal((await post('/navigate', admin, {id:ids.main, target:ids.peer})).status, 401);
  assert.equal((await post('/navigate', first.session, {id:ids.peer, target:ids.extra})).status, 403);
  assert.equal((await first.go('codex://threads/' + ids.peer)).status, 400);
  const unseen = addPeer('整理照片日期', '已校对拍摄日期。');
  for (const target of [unseen, ids.main, ids.foreign, ids.otherUser, ids.agent, ids.archived, ids.other]) {
    assert.equal((await first.go(target)).status, 403);
  }
  state.prepare('UPDATE threads SET archived=1 WHERE id=?').run(ids.peer);
  settings.prepare("INSERT INTO settings VALUES('global','thread-project-assignments',?)")
    .run(JSON.stringify({ [ids.extra]:{projectId:'coffee'} }));
  assert.equal((await first.go(ids.peer)).status, 403);
  assert.equal((await first.go(ids.extra)).status, 403);
  await first.view();
  state.prepare("UPDATE threads SET creator_account_id='other-account' WHERE id=?").run(unseen);
  assert.equal((await first.go(unseen)).status, 403);
  assert.deepEqual(calls, []);
});

test('presence is admin-only, per panel origin and kept up-to-date even on 304 responses', async t => {
  const { ids, panel, post, admin } = setup(t);
  const a = await panel(ids.main);
  const duplicate = await panel(ids.main);
  const presence = async id => (await (await post('/presence', admin, { id })).json()).visibleAt;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  assert.equal((await post('/presence', a.session, { id:ids.main })).ok, false);
  assert.equal((await post('/presence', admin, { id:'invalid' })).status, 400);
  assert.equal(await presence(ids.main), 0);
  const initial = await a.poll();
  await initial.json();
  const tag = initial.headers.get('etag');
  assert.equal(await presence(ids.main), now);
  assert.equal(await presence(ids.peer), 0);
  now += 2000;
  assert.equal((await a.poll(true, tag)).status, 304);
  assert.equal(await presence(ids.main), now);
  now += 2000;
  await duplicate.view();
  assert.equal((await a.poll(false, tag)).status, 304);
  assert.equal(await presence(ids.main), now);
  await duplicate.view(false);
  assert.equal(await presence(ids.main), 0);
});

test('A → B → C → B → A across distinct desktop panels keeps a single project history', async t => {
  const { ids, panel, calls } = setup(t);
  const a = await panel(ids.main);
  assert.equal((await a.view()).back, undefined);
  assert.equal((await a.go(ids.peer)).status, 200);
  const b = await panel(ids.peer);
  const bView = await b.view();
  assert.equal(bView.current.id, ids.peer);
  assert.equal(bView.back.id, ids.main);
  // A background poll from the original panel must not add a duplicate entry.
  await a.view(false);
  assert.equal((await b.go(ids.extra)).status, 200);
  const c = await panel(ids.extra);
  const cView = await c.view();
  assert.equal(cView.current.id, ids.extra);
  assert.equal(cView.back.id, ids.peer);
  assert.equal((await c.go(cView.back.id)).status, 200);
  const returned = await b.view();
  assert.equal(returned.current.id, ids.peer);
  assert.equal(returned.back.id, ids.main);
  assert.equal((await b.go(returned.back.id)).status, 200);
  const original = await a.view();
  assert.equal(original.current.id, ids.main);
  assert.equal(original.back, undefined);
  assert.deepEqual(calls, [ids.peer, ids.extra, ids.peer, ids.main]);
});

test('following a different project clears old navigation grants and prevents cross-project back links', async t => {
  const { ids, panel, activate, calls } = setup(t);
  const a = await panel(ids.main);
  await a.view();
  assert.equal((await a.go(ids.peer)).status, 200);
  const b = await panel(ids.peer);
  assert.equal((await b.view()).back.id, ids.main);
  activate(ids.other);
  const other = await panel(ids.other);
  for (const active of [other, a, b]) {
    const data = await active.view();
    assert.equal(data.current.id, ids.other);
    assert.equal(data.back, undefined);
    assert.deepEqual(data.connections, []);
    assert.doesNotMatch(JSON.stringify(data), /旅行手账|照片|离线地图/);
    assert.equal((await active.go(ids.main)).status, 403);
  }
  activate(ids.main);
  assert.equal((await a.view()).back, undefined);
  assert.equal((await a.go(ids.other)).status, 403);
  assert.deepEqual(calls, [ids.peer]);
});
