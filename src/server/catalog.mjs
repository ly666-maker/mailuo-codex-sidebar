import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const validId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

function connect(file) {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
  db.exec('PRAGMA query_only = ON');
  return db;
}

function parse(value, fallback = {}) {
  try { return JSON.parse(value) ?? fallback; } catch { return fallback; }
}

export function routeId(rawValue) {
  const value = parse(rawValue);
  const route = typeof value === 'string' ? value : value.route;
  const id = /^\/local\/([0-9a-f-]+)(?:[/?#]|$)/i.exec(route)?.[1];
  return validId(id) ? id : undefined;
}

function normal(raw = '') {
  const dir = (raw || '').replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  if (!dir) return '';
  return /^[a-z]:|^\\\\/i.test(dir) ? path.win32.normalize(dir).toLowerCase().replace(/\\$/, '') :
    path.posix.normalize(dir).replace(/\/$/, '');
}

function projectIndex(state, settings) {
  const projects = new Map();
  const roots = new Map();
  const assignments = settings['thread-project-assignments'] ?? {};
  const unassigned = new Set(settings['projectless-thread-ids'] ?? []);
  function add(id, name, dirs) {
    if (!id) return;
    projects.set(id, name);
    for (const dir of dirs) if (normal(dir)) roots.set(normal(dir), id);
  }
  try {
    for (const p of state.prepare('SELECT p.id, p.name, r.path FROM projects p LEFT JOIN project_roots r ON r.project_id = p.id').all())
      add(p.id, p.name, [p.path]);
  } catch { /* Early indexes have no projects. */ }
  for (const p of Object.values(settings['local-projects'] ?? {})) add(p.id, p.name, p.rootPaths || []);
  const byLength = [...roots].sort(([a],[b]) => b.length - a.length);
  return row => {
    const dir = normal(row.cwd);
    const standalone = () => ({ key: 'solo:' + row.id, name: '独立对话' });
    if (unassigned.has(row.id) && !assignments[row.id] && !row.project_id) return standalone();
    const explicit = assignments[row.id]?.projectId || row.project_id;
    const found = explicit || byLength.find(([root]) => dir === root || dir.startsWith(root + '\\') || dir.startsWith(root + '/'))?.[1];
    if (!dir && !found) return standalone();
    const fallback = (row.cwd || '').split(/[\\/]/).filter(Boolean).at(-1) || '未命名项目';
    return { key: found ? 'id:' + found : 'dir:' + dir, name: projects.get(found) || fallback };
  };
}

export function createCatalog(home) {
  const file = readdirSync(home).filter(n => /^state_\d+\.sqlite$/.test(n)).sort((a,b) =>
    b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!file) throw Error('找不到 Codex 本地索引，请先在桌面端打开一条本地对话。');
  const state = connect(path.join(home, file));
  const globalFile = path.join(home, '.codex-global-state.sqlite');
  const settings = existsSync(globalFile) ? connect(globalFile) : null;
  const cols = new Set(state.prepare('PRAGMA table_info(threads)').all().map(c => c.name));
  const fields = ['id','name','title','cwd','rollout_path','updated_at','updated_at_ms','project_id',
    'thread_source','source','agent_path','attached_thread_parent_id','creator_account_id','creator_user_id','archived'];
  const select = 'SELECT ' + fields.filter(k => cols.has(k)).join(',') + ' FROM threads';
  const available = r => r && !r.archived && validId(r.id) && !r.agent_path &&
    (!r.thread_source || ['user','agent_created_thread','composer_link'].includes(r.thread_source)) &&
    !/subagent/i.test(r.source ?? '');
  const one = state.prepare(select + ' WHERE id=?');
  const owners = ['creator_account_id','creator_user_id'].filter(k => cols.has(k));
  const list = state.prepare(select + ' WHERE ' + [...owners.map(k => k + ' IS ?'), cols.has('archived') ? 'archived=0' : '1'].join(' AND '));
  const owner = r => owners.map(k => r[k] ?? null);
  function routes() {
    try {
      return settings?.prepare("SELECT scope,value FROM settings WHERE key='desktop-last-route-v1' AND scope LIKE 'electron-owner-atoms:%'").all()
        .map(r => ({ scope:r.scope, id:routeId(r.value) })) ?? [];
    } catch { return []; }
  }
  function panelOpen(id, port) {
    // In the desktop browser, document.hidden can stay false for background
    // panels. Check the layout for this thread only. Missing data is unknown.
    if (!settings || !validId(id) || !Number.isInteger(port)) return;
    try {
      const rows = settings.prepare('SELECT value FROM settings WHERE key=?').all('thread-tab-routes-v1:' + id);
      if (rows.length !== 1) return;
      const layout = parse(rows[0].value);
      const right = layout.topology?.right;
      if (!right || !Array.isArray(layout.routes)) return;
      if (right.open === false || layout.topology.tabsHidden === true) return false;
      const tab = layout.routes.find(route => route.tabId === right.activeTabId);
      if (!tab || tab.kind !== 'browser') return false;
      if (tab.params?.restoreUrl) return tab.params.restoreUrl.startsWith('http://127.0.0.1:' + port + '/');
      return tab.tabId === 'mailuo-' + id;
    } catch { return undefined; }
  }
  function projectData() {
    if (settings) {
      try {
        const rows = settings.prepare("SELECT key,value FROM settings WHERE scope='global' AND key IN ('local-projects','thread-project-assignments','projectless-thread-ids')").all();
        if (rows.length) return Object.fromEntries(rows.map(r => [r.key,parse(r.value, null)]));
      } catch { /* Older desktop versions use JSON. */ }
    }
    try { return parse(readFileSync(path.join(home,'.codex-global-state.json'),'utf8')); } catch { return {}; }
  }
  function bind(id) {
    const all = routes();
    if (!id && all.length === 1) id = all[0].id;
    const r = validId(id) && one.get(id);
    if (!available(r)) throw Error('无法定位本地对话。请在需要查看的 Codex 对话里运行 $mailuo。');
    const scope = all.find(v => v.id === id)?.scope;
    const profile = createHash('sha256').update(JSON.stringify([home, ...owner(r)])).digest('hex').slice(0,24);
    return { id, scope, profile, values:owner(r) };
  }
  function snapshot(binding) {
    const all = routes();
    const active = (binding.scope ? all.find(v => v.scope === binding.scope) : all.length === 1 && all[0])?.id;
    const group = projectIndex(state,projectData());
    const entries = list.all(...binding.values).filter(available).map(r => {
      const project = group(r);
      const label = [r.name, r.title].find(t => t?.trim()) || '未命名对话';
      return {
        id:r.id, title:label.replace(/\s+/g,' ').trim().slice(0,100),
        project:project.name, group:project.key, cwd:r.cwd, rolloutPath:r.rollout_path,
        updatedAt:r.updated_at_ms || (r.updated_at || 0)*1000, parentId:r.attached_thread_parent_id || undefined
      };
    }).sort((a,b) => b.updatedAt - a.updatedAt);
    return { entries, active: entries.some(r => r.id === active) ? active : null };
  }
  return { bind,routes,panelOpen,snapshot,close() { settings?.close(); state.close(); } };
}
