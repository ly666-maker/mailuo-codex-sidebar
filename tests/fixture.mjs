// All records and credentials in this fixture are synthetic and live in an isolated temp directory.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createCatalog } from '../src/server/catalog.mjs';
import { createHistory } from '../src/server/history.mjs';
import { createWorkspace } from '../src/server/workspace.mjs';
import { makeServer, secret } from '../src/server/http.mjs';

export function createFixture({ navigate } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mailuo-sample-'));
  const home = join(root, 'codex');
  mkdirSync(home);
  const ids = Object.fromEntries(['main','peer','extra','other','agent','foreign','archived','otherUser']
    .map((key, index) => [key, '10000000-0000-4000-8000-00000000000' + (index + 1)]));
  const state = new DatabaseSync(join(home, 'state_5.sqlite'));
  const logs = new DatabaseSync(join(home, 'thread_history_1.sqlite'));
  const settings = new DatabaseSync(join(home, '.codex-global-state.sqlite'));
  for (const db of [state, logs, settings]) db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
  state.exec(`
    CREATE TABLE threads(id PRIMARY KEY, name, title, cwd, updated_at_ms, project_id, source,
      thread_source, agent_path, archived, creator_account_id, creator_user_id);
    CREATE TABLE projects(id PRIMARY KEY, name);
    CREATE TABLE project_roots(project_id, path);
    INSERT INTO projects VALUES ('journal', '旅行手账'), ('coffee', '咖啡笔记');
    INSERT INTO project_roots VALUES ('journal','C:\\demo\\journal'), ('coffee','C:\\demo\\coffee');
  `);
  settings.exec('CREATE TABLE settings(scope, key, value, PRIMARY KEY(scope,key))');
  logs.exec(`
    CREATE TABLE thread_items(thread_id, turn_id, rollout_ordinal, created_at_ms, item_type, item_json, updated_at_ordinal);
    CREATE TABLE thread_turns(thread_id, turn_id, rollout_ordinal, status, started_at, completed_at);
  `);
  function activate(id) {
    settings.prepare("INSERT OR REPLACE INTO settings VALUES ('electron-owner-atoms:demo','desktop-last-route-v1',?)")
      .run(JSON.stringify({ route: '/local/' + id }));
  }
  activate(ids.main);
  const journal = 'C:\\demo\\journal';
  const now = Date.now();
  const day = 86400000;
  const add = state.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  function conversation(key, title, ago, cwd = journal) {
    const agent = key === 'agent';
    add.run(ids[key], title, '未命名', cwd, now - ago, key === 'main' ? 'journal' : null,
      agent ? '{"subagent":{}}' : 'vscode', 'user', agent ? '/root/worker' : null,
      Number(key === 'archived'), key === 'foreign' ? 'other-account' : 'demo', key === 'otherUser' ? 'other-user' : 'demo');
  }
  conversation('main', '导出带照片的旅行手账', 60000, '\\\\?\\C:\\demo\\journal');
  conversation('peer', '优化照片排版', 2 * 3600000);
  conversation('extra', '离线地图缓存', day, 'C:\\demo\\journal\\map');
  conversation('other', '记录手冲咖啡参数', day, 'C:\\demo\\coffee');
  for (const key of ['agent','foreign','archived','otherUser']) conversation(key, '不可见的对话 ' + key, 1);
  let ordinal = 0;
  function item(id, turnId, at, payload) {
    logs.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?)')
      .run(id, turnId, ++ordinal, at, payload.type, JSON.stringify(payload), ordinal);
  }
  function round(id, turnId, ago, question, response, files = [], working = false) {
    const at = now - ago;
    logs.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?)').run(id, turnId, ++ordinal,
      working ? 'inProgress' : 'completed', Math.floor((at - 90000) / 1000), working ? null : Math.floor(at / 1000));
    item(id, turnId, at - 90000, { type: 'userMessage', content: [{ type: 'text', text: question }] });
    if (files.length) item(id, turnId, at - 5000, { type: 'fileChange', status: 'completed',
      changes: files.map(path => ({ path, kind: { type: 'update' }, diff: '测试专用内部数据' })) });
    item(id, turnId, at, { type: 'agentMessage', text: response, phase: working ? 'commentary' : 'final_answer' });
  }
  round(ids.main, 'a', 3 * day, '把旅行手账按日期导出成 PDF，保留照片和地点。', '已实现按日期分页，照片下方会显示拍摄地点。', ['src/export/pdf.ts']);
  round(ids.main, 'b', day, '封面加上路线和旅行日期。', '已在封面加入路线图和起止日期，缺少定位时只显示城市名。', ['src/export/cover.ts']);
  round(ids.main, 'c', 60000, '修复竖版长图在分页时被裁掉的问题。', '已修复长图跨页时底部被裁掉的问题，12 页样例预览正常。\n下一步：用横屏照片复测分页边界。', ['src/export/layout.ts'], true);
  round(ids.peer, 'p', 2 * 3600000, '优化横竖照片混排时的间距。', '已统一照片间距，横图独占一行，竖图并排显示。', ['src/export/layout.ts']);
  round(ids.extra, 'e', day, '让山区的徒步路线在断网时也能打开。', '已支持离线地图，缓存超过 500 MB 时会提示清理。', ['tiles.ts']);
  round(ids.other, 'o', day, '记录手冲咖啡的水温和粉水比。', '已增加水温和粉水比字段。');
  function addPeer(title, summary) {
    const key = randomUUID();
    ids[key] = key;
    conversation(key, title, day);
    round(key, key, day, title, summary);
    return key;
  }
  function update(text = '已验证横屏照片的分页效果，所有样例均通过。') {
    const at = Date.now();
    item(ids.main, 'c', at, { type: 'agentMessage', text, phase: 'final_answer' });
    logs.prepare("UPDATE thread_turns SET status='completed', completed_at=? WHERE turn_id='c'").run(Math.floor(at / 1000));
    state.prepare('UPDATE threads SET updated_at_ms=? WHERE id=?').run(at, ids.main);
  }
  const catalog = createCatalog(home);
  const history = createHistory(home);
  const binding = catalog.bind(ids.main);
  const workspace = createWorkspace({ catalog, history, binding });
  const admin = secret();
  const server = makeServer({
    workspace, admin, navigate,
    getThread(id) {
      const target = catalog.bind(id);
      return target.profile === binding.profile ? target.id : null;
    },
    shutdown() { server.close(); }
  });
  let baseUrl;
  async function listen() {
    if (!baseUrl) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      baseUrl = 'http://127.0.0.1:' + server.address().port;
    }
    return baseUrl;
  }
  async function ticket(id = ids.main) {
    const url = await listen();
    const res = await fetch(url + '/ticket', { method: 'POST', headers: { Authorization: 'Bearer ' + admin }, body: JSON.stringify({ id }) });
    if (!res.ok) throw Error('无法获取本地测试票据 ' + res.status);
    return (await res.json()).url;
  }
  async function close() {
    if (server.listening) {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    }
    history.close();
    catalog.close();
    for (const db of [state, logs, settings]) db.close();
    rmSync(root, { recursive: true, force: true });
  }
  return { home, ids, activate, update, round, addPeer, catalog, history, workspace, binding, state, logs, settings,
    admin, listen, get baseUrl() { return baseUrl; }, ticket, close };
}
