import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './fixture.mjs';
import { desktopUrl } from '../src/server/desktop.mjs';
import { createFollower, desktopSelection } from '../src/server/follow.mjs';

function prepare(t) {
  const f = createFixture();
  t.after(f.close);
  return f;
}

test('auto selection uses desktop routes, waits for a new index, and ignores excluded records', t => {
  const { catalog, ids, activate, settings, state } = prepare(t);
  const select = desktopSelection(catalog);
  assert.equal(select().id, ids.main);
  for (const id of [ids.agent, ids.archived, 'new', null]) {
    activate(id);
    assert.equal(select(), null);
  }
  activate(ids.peer);
  assert.equal(select().id, ids.peer);
  state.prepare('UPDATE threads SET archived=1 WHERE id=?').run(ids.peer);
  assert.equal(select(), null);
  state.prepare('UPDATE threads SET archived=0 WHERE id=?').run(ids.peer);
  assert.equal(select().id, ids.peer);
  const change = settings.prepare("INSERT OR REPLACE INTO settings VALUES ('electron-owner-atoms:second','desktop-last-route-v1',?)");
  change.run(JSON.stringify('/local/'+ids.foreign));
  const restart = desktopSelection(catalog);
  assert.equal(restart(), null);
  activate(ids.other);
  assert.equal(restart().id, ids.other);
  change.run(JSON.stringify('/local/'+ids.otherUser));
  assert.equal(restart().id, ids.otherUser);
  assert.notEqual(restart().profile, catalog.bind(ids.other).profile);
});

test('desktop URL keeps the ticket inside the local URL, uses a stable tab, and rejects arbitrary links', t => {
  const { ids } = prepare(t);
  const panel = 'http://127.0.0.1:50001/#ticket='+'a'.repeat(43);
  const url = new URL(desktopUrl(ids.main, panel));
  assert.equal(url.protocol,'codex:');
  assert.equal(url.hostname,'threads');
  assert.equal(url.pathname,'/'+ids.main);
  assert.equal(url.searchParams.get('browserUrl'),panel);
  assert.equal(url.hash,'');
  assert.equal(url.searchParams.get('browserTabId'),'mailuo-'+ids.main);
  assert.equal(desktopUrl(ids.main),'codex://threads/'+ids.main);
  assert.throws(() => desktopUrl(ids.main+'?other'),RangeError);
  assert.throws(() => desktopUrl(ids.main,panel.replace('127.0.0.1','example.com')),RangeError);
  assert.throws(() => desktopUrl(ids.main,panel+'&x=1'),RangeError);
});

test('desktop layout distinguishes active, closed and hidden panels from stale browser heartbeats', t => {
  const { ids, catalog, settings } = prepare(t);
  const put = settings.prepare("INSERT OR REPLACE INTO settings VALUES('atom',?,?)");
  const id = ids.main;
  const tabId = 'mailuo-'+id;
  const right = {open:true,activeTabId:tabId};
  const data = {routes:[{kind:'browser',tabId,params:{restoreUrl:'http://127.0.0.1:50000/'}}],topology:{right}};
  const store = () => put.run('thread-tab-routes-v1:'+id, JSON.stringify(data));
  assert.equal(catalog.panelOpen(id,50000),undefined);
  store();
  assert.equal(catalog.panelOpen(id,50000),true);
  assert.equal(catalog.panelOpen(ids.peer,50000),undefined);
  assert.equal(catalog.panelOpen(id,50001),false);
  right.open = false;
  store();
  assert.equal(catalog.panelOpen(id,50000),false);
  right.open = true;
  right.activeTabId = 'another-tab';
  store();
  assert.equal(catalog.panelOpen(id,50000),false);
});

function runner(t) {
  const f = prepare(t);
  let now = 10000;
  const visible = new Map(), launches = [];
  const options = {
    select:desktopSelection(f.catalog),
    presence:async b => visible.get(b.id),
    ticket:async b => 'ticket-'+b.id,
    open:async (id,url) => launches.push([id,url]),
    now:() => now
  };
  const follower = createFollower(options);
  return {...f, visible, launches, options, follower,
    tick(ms=0) { now += ms; return follower.tick(); },
    show(id) { visible.set(id,now); } };
}

test('automatically opens new local conversations, reuses live panels, respects a manual close and resumes after restart', async t => {
  const { ids, tick, activate, show, visible, launches, follower } = runner(t);
  assert.equal(await tick(),'pending');
  assert.equal(await tick(700),'pending');
  assert.equal(await tick(100),'opening');
  show(ids.main);
  assert.equal(await tick(1100),'visible');
  visible.clear();
  await tick(60000);
  assert.deepEqual(launches,[[ids.main,'ticket-'+ids.main]]);
  activate(ids.peer);
  await tick();
  show(ids.peer);
  assert.equal(await tick(900),'visible');
  activate(ids.main);
  await tick();
  await tick(900);
  assert.equal(launches.length,2);
  follower.reset();
  await tick();
  await tick(900);
  assert.equal(launches.length,3);
  activate(ids.other);
  await tick();
  await tick(900);
  assert.equal(launches.at(-1)[0],ids.other);
});

test('quick switches, navigation during a slow ticket and shutdown do not launch superseded conversations', async t => {
  const { ids, activate, tick, launches, options } = runner(t);
  await tick();
  activate(ids.peer);
  await tick(700);
  activate(ids.extra);
  await tick(500);
  assert.equal(launches.length,0);
  const delayed = createFollower({...options, ticket() { activate(ids.peer); return 'outdated'; }});
  await delayed.tick();
  await tick(900);
  launches.length=0;
  assert.equal(await delayed.tick(),'waiting');
  assert.equal(launches.length,0);
  const stopped = createFollower({...options, ticket() { stopped.reset(); return 'outdated'; }});
  await stopped.tick();
  await tick(900);
  assert.equal(await stopped.tick(),'waiting');
  assert.equal(launches.length,0);
});

test('retries a missing panel once and never repeatedly reopens during one visit', async t => {
  const { tick, launches } = runner(t);
  await tick();
  await tick(900);
  await tick(1100);
  assert.equal(launches.length,1);
  await tick(5100);
  assert.equal(launches.length,2);
  assert.equal(await tick(6000),'unconfirmed');
  await tick(100000);
  assert.equal(launches.length,2);
});
