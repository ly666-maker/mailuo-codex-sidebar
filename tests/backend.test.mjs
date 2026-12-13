import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { createFixture } from './fixture.mjs';

function fixture(t) {
  const f = createFixture();
  t.after(f.close);
  return f;
}

test('filters account, user, archived and spawned threads; identifies a concrete shared edit', t => {
  const f = fixture(t);
  const { ids, catalog, workspace } = f;
  assert.equal(catalog.bind().id, ids.main);
  assert.notEqual(catalog.bind(ids.foreign).profile, f.binding.profile);
  assert.notEqual(catalog.bind(ids.otherUser).profile, f.binding.profile);
  assert.throws(() => catalog.bind(ids.agent));
  assert.throws(() => catalog.bind(ids.archived));
  const view = workspace.view({ id: ids.main });
  assert.deepEqual(Object.keys(view).sort(), ['active', 'connections', 'current']);
  assert.equal(view.current.project, '旅行手账');
  assert.equal(view.current.digest.timeline.length, 3);
  assert.match(view.current.digest.goal, /按日期导出成 PDF/);
  assert.match(view.current.digest.focus, /竖版长图/);
  assert.equal(view.current.fileCount, 3);
  assert.deepEqual(view.connections.map(c => c.id), [ids.peer, ids.extra]);
  assert.equal(view.connections[0].hint.kind, 'file');
  assert.deepEqual(view.connections[0].hint.evidence, ['src/export/layout.ts']);
  assert.equal(view.connections[1].hint, undefined);
  assert.doesNotMatch(JSON.stringify(view), /咖啡|测试专用内部数据|不可见的对话|item_json|rolloutPath|messages/);
  assert.ok(!JSON.stringify(view).includes(ids.other));
  for (const id of [ids.foreign, ids.otherUser, ids.agent, ids.archived]) {
    f.activate(id);
    assert.throws(() => workspace.view({ id }), RangeError);
  }
});

test('follows the active desktop route, isolates projects and ignores out-of-profile routes', t => {
  const f = fixture(t);
  const { ids, workspace } = f;
  const view = () => workspace.view({ id: ids.main });
  f.activate(ids.peer);
  assert.equal(view().current.id, ids.peer);
  f.activate(ids.other);
  assert.equal(view().current.project, '咖啡笔记');
  assert.deepEqual(view().connections, []);
  assert.doesNotMatch(JSON.stringify(view()), /旅行手账|导出|照片/);
  f.activate(ids.foreign);
  assert.equal(view().active, null);
  assert.equal(view().current.id, ids.main);
  f.activate(ids.extra);
  f.settings.prepare("INSERT INTO settings VALUES('electron-owner-atoms:secondary','desktop-last-route-v1',?)")
    .run(JSON.stringify({ route: '/local/' + ids.foreign }));
  assert.equal(view().current.id, ids.extra);
  assert.throws(() => f.catalog.bind(), /无法定位/);
});

test('a project reassignment takes priority over the old directory and ungrouped conversations stand alone', t => {
  const { ids, settings, workspace, activate } = fixture(t);
  const view = () => workspace.view({ id: ids.main });
  const set = settings.prepare("INSERT OR REPLACE INTO settings VALUES('global',?,?)");
  set.run('thread-project-assignments', JSON.stringify({ [ids.extra]: { projectId: 'coffee' } }));
  assert.deepEqual(view().connections.map(c => c.id), [ids.peer]);
  activate(ids.extra);
  assert.equal(view().current.project, '咖啡笔记');
  activate(ids.other);
  assert.deepEqual(view().connections.map(c => c.id), [ids.extra]);
  set.run('projectless-thread-ids', JSON.stringify([ids.peer]));
  activate(ids.peer);
  assert.equal(view().current.project, '独立对话');
  activate(ids.main);
  assert.deepEqual(view().connections, []);
});

test('the workspace has no write endpoint and only reads histories for the current project', async t => {
  const f = fixture(t);
  const { token } = await session(f);
  const versions = () => [f.state, f.logs, f.settings].map(db => db.prepare('PRAGMA data_version').get().data_version);
  const before = versions();
  const reads = t.mock.method(f.history, 'read');
  const data = await (await api(f, '/view?id=' + f.ids.main + '&follow=1', token)).json();
  assert.deepEqual(new Set(reads.mock.calls.map(call => call.arguments[0].id)),
    new Set([f.ids.main, f.ids.peer, f.ids.extra]));
  assert.ok(!('note' in data.current));
  assert.ok(data.connections.every(c => !('manual' in c)));
  assert.equal((await api(f, '/note', token, { id:f.ids.main, text:'测试' })).status, 404);
  assert.deepEqual(versions(), before);
});

function api(f, path, token, payload, headers = {}) {
  return fetch(f.baseUrl + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: {
      Origin: f.baseUrl,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...headers
    },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload)
  });
}

async function session(f) {
  const url = new URL(await f.ticket());
  const ticket = new URLSearchParams(url.hash.slice(1)).get('ticket');
  assert.ok(ticket && !url.search);
  const response = await api(f, '/session', null, { ticket });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.id, f.ids.main);
  assert.ok(data.session && data.session !== f.admin);
  return { token: data.session, ticket };
}

test('tickets are single use, short-lived and scoped to a profile; rejects foreign origins and hosts', async t => {
  const f = fixture(t);
  const { token, ticket } = await session(f);
  const path = '/view?id=' + f.ids.main;
  assert.equal((await api(f, '/session', null, { ticket })).status, 401);
  assert.equal((await api(f, '/ticket', f.admin, { id: f.ids.foreign })).status, 403);
  assert.notEqual((await api(f, '/ticket', token, { id: f.ids.main })).status, 200);
  for (const auth of [undefined, ticket, f.admin]) assert.equal((await api(f, path, auth)).status, 401);
  assert.equal((await api(f, path, token, undefined, { Origin: 'https://example.org' })).status, 403);
  assert.equal((await api(f, '/session', null, { ticket }, { Origin: 'null' })).status, 403);
  const denied = await new Promise((resolve, reject) => {
    get(f.baseUrl + path, { headers: { Host: 'example.org', Authorization: 'Bearer ' + token } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(denied, 403);
  const url = new URL(await f.ticket());
  const stale = new URLSearchParams(url.hash.slice(1)).get('ticket');
  const future = Date.now() + 121000;
  t.mock.method(Date, 'now', () => future);
  assert.equal((await api(f, '/session', null, { ticket: stale })).status, 401);
});

test('HTTP polling returns 304 until new content arrives and updates progress and active thread', async t => {
  const f = fixture(t);
  const { token } = await session(f);
  const path = '/view?id=' + f.ids.main + '&follow=1';
  const initial = await api(f, path, token);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.match(initial.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const tag = initial.headers.get('etag');
  assert.ok(tag);
  const { current } = await initial.json();
  assert.equal(current.status, 'working');
  assert.equal(current.digest.next.length, 1);
  const headers = { 'If-None-Match': tag };
  assert.equal((await api(f, path, token, undefined, headers)).status, 304);
  f.update();
  const updated = await api(f, path, token, undefined, headers);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.get('etag'), tag);
  const next = (await updated.json()).current;
  assert.equal(next.status, 'done');
  assert.match(next.digest.latest, /所有样例均通过/);
  assert.deepEqual(next.digest.next, []);
  f.activate(f.ids.peer);
  assert.equal((await (await api(f, path, token)).json()).current.id, f.ids.peer);
});

test('a session cannot request another ID even if a second ticket is redeemed', async t => {
  const f = fixture(t);
  const { token } = await session(f);
  const other = new URL(await f.ticket(f.ids.other));
  const ticket = new URLSearchParams(other.hash.slice(1)).get('ticket');
  const data = await (await api(f, '/session', null, { ticket })).json();
  assert.notEqual(data.session, token);
  assert.equal((await api(f, '/view?id=' + f.ids.other, token)).status, 401);
  assert.equal((await api(f, '/view?id=' + f.ids.main, data.session)).status, 401);
});

test('pinning a peer stays live across desktop switches and unpinning resumes follow', async t => {
  const f = fixture(t);
  const { ids } = f;
  const { token } = await session(f);
  const path = '/view?id=' + ids.main;
  const peer = path + '&pin=' + ids.peer;
  const initial = await api(f, path, token);
  const pin = await api(f, path + '&pin=' + ids.main, token, undefined,
    { 'If-None-Match': initial.headers.get('etag') });
  assert.equal((await pin.json()).pinned, true);
  const selected = await (await api(f, peer, token)).json();
  assert.equal(selected.pinned, true);
  assert.equal(selected.current.id, ids.peer);
  assert.equal(selected.active, ids.main);
  assert.equal(selected.connections.find(c => c.id === ids.main).status, 'working');
  f.activate(ids.other);
  const reads = t.mock.method(f.history, 'read');
  const switched = await api(f, peer, token);
  const data = await switched.json();
  assert.equal(data.active, ids.other);
  assert.equal(data.current.id, ids.peer);
  assert.ok(reads.mock.calls.every(call => call.arguments[0].id !== ids.other));
  const headers = { 'If-None-Match': switched.headers.get('etag') };
  assert.equal((await api(f, peer, token, undefined, headers)).status, 304);
  f.update();
  const updated = await (await api(f, peer, token, undefined, headers)).json();
  assert.equal(updated.connections.find(c => c.id === ids.main).status, 'done');
  assert.equal((await (await api(f, path + '&follow=1', token)).json()).current.id, ids.other);
});

test('only the panel that saw a different project can keep viewing it after navigation', async t => {
  const f = fixture(t);
  const { ids } = f;
  const { token } = await session(f);
  const second = await session(f);
  const path = '/view?id=' + ids.main;
  const view = async (query, key = token) => (await api(f, path + query, key)).json();
  f.activate(ids.other);
  assert.equal((await view('&follow=1')).current.id, ids.other);
  f.activate(ids.main);
  const pinned = await view('&pin=' + ids.other);
  assert.equal(pinned.current.id, ids.other);
  assert.equal(pinned.pinned, true);
  assert.equal((await view('&pin=' + ids.other, second.token)).pinned, false);
  const keep = '&follow=1&fallback=' + ids.other;
  assert.equal((await view(keep)).current.id, ids.main);
  f.activate(ids.foreign);
  const paused = await view(keep);
  assert.equal(paused.active, null);
  assert.equal(paused.current.id, ids.other);
  assert.equal((await view(keep, second.token)).current.id, ids.main);
});

test('unavailable pins fall back without reading excluded, archived or reassigned histories', async t => {
  const f = fixture(t);
  const { ids } = f;
  const { token } = await session(f);
  const path = '/view?id=' + ids.main + '&pin=';
  assert.equal((await (await api(f, path + ids.peer, token)).json()).pinned, true);
  f.state.prepare('UPDATE threads SET archived=1 WHERE id=?').run(ids.peer);
  f.settings.prepare("INSERT INTO settings VALUES('global','thread-project-assignments',?)")
    .run(JSON.stringify({ [ids.extra]: { projectId: 'coffee' } }));
  const reads = t.mock.method(f.history, 'read');
  for (const id of [ids.foreign, ids.otherUser, ids.agent, ids.archived, ids.other, ids.peer, ids.extra, 'invalid', '']) {
    const data = await (await api(f, path + id, token)).json();
    assert.equal(data.pinned, false);
    assert.equal(data.current.id, ids.main);
    assert.deepEqual(data.connections, []);
  }
  assert.ok(reads.mock.calls.every(call => call.arguments[0].id === ids.main));
});

test('invalid IDs, malformed payloads and unavailable history fail without disclosing local details', async t => {
  const f = fixture(t);
  const { token } = await session(f);
  assert.equal((await api(f, '/view?id=invalid', token)).status, 400);
  for (const id of [f.ids.foreign, f.ids.otherUser, f.ids.agent, f.ids.archived, f.ids.other]) {
    assert.equal((await api(f, '/view?id=' + id, token)).status, 401);
  }
  for (const body of ['{oops', 'x'.repeat(9000)]) {
    assert.equal((await api(f, '/session', null, body)).status, 400);
  }
  assert.equal((await api(f, '/missing', token)).status, 404);
  t.mock.method(f.workspace, 'view', () => { throw Error('测试路径 data.db'); });
  const unavailable = await api(f, '/view?id=' + f.ids.main, token);
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /测试路径|data\.db/);
});
