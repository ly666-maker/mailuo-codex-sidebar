import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const windows = { skip:process.platform !== 'win32' };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "mailuo-安装 🚲 & 'test-"));
  const home = join(root, 'codex');
  const data = join(root, 'runtime');
  const startup = join(root, 'startup');
  const skill = join(home, 'skills', 'mailuo');
  const info = join(data, 'watcher.json');
  const watch = join(root, 'scripts', 'watch.mjs');
  const env = { ...process.env, CODEX_HOME:home, MAILUO_HOME:data, MAILUO_STARTUP_DIR:startup,
    APPDATA:root, LOCALAPPDATA:root };
  for (const folder of ['scripts', 'src/server', 'startup', 'runtime']) mkdirSync(join(root, folder), {recursive:true});
  for (const file of ['scripts/auto.mjs', 'scripts/skill.mjs', 'src/server/runtime.mjs']) {
    copyFileSync(new URL('../' + file, import.meta.url), join(root, file));
  }
  cpSync(new URL('../integration/mailuo/', import.meta.url), join(root, 'integration/mailuo'), { recursive:true });
  writeFileSync(join(root, 'scripts/open.mjs'), '// Mock skill launcher');
  writeFileSync(watch, `
    import { createServer } from 'node:http';
    import { writeFileSync, unlinkSync, appendFileSync } from 'node:fs';
    import { home, dataDir } from '../src/server/runtime.mjs';
    if (home !== ${JSON.stringify(home)} || dataDir !== ${JSON.stringify(data)}) process.exit(27);
    const file = ${JSON.stringify(info)};
    const admin = 'test-' + process.pid;
    const server = createServer((req, res) => {
      const stop = req.url === '/stop' && req.method === 'POST';
      if (req.headers.authorization !== 'Bearer ' + admin || (!stop && (req.url !== '/status' || req.method !== 'GET'))) {
        res.writeHead(403); return res.end();
      }
      res.end(JSON.stringify({ ok:true, admin }));
      if (stop) { unlinkSync(file); server.close(); }
    });
    server.listen(0, '127.0.0.1', () => {
      appendFileSync(file + '.starts', '*');
      writeFileSync(file, JSON.stringify({ admin, pid:process.pid, port:server.address().port }));
    });
    setTimeout(() => server.close(), 30000).unref();
  `);
  writeFileSync(join(root, 'stop.mjs'), "import {stopWatcher} from './scripts/auto.mjs'; console.log(await stopWatcher());");
  function run(...args) {
    const r = spawnSync(process.execPath, args, { env, cwd:root, encoding:'utf8', windowsHide:true, timeout:20000 });
    if (r.error) throw r.error;
    return r;
  }
  function ok(...args) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return r.stdout;
  }
  t.after(() => {
    if (existsSync(info)) run('stop.mjs');
    rmSync(root, { recursive:true, force:true, maxRetries:10, retryDelay:100 });
  });
  return { run, ok, root, env, startup, skill, info, watch, link:join(startup, '脉络 - Codex 自动侧栏.lnk') };
}

test('manual skill installation keeps standalone scripts intact and protects modified skills', t => {
  const { run, ok, root, startup, skill, info } = fixture(t);
  ok('scripts/skill.mjs', '--manual');
  ok('scripts/skill.mjs', '--manual');
  assert.deepEqual(readdirSync(startup), []);
  assert.ok(!existsSync(info));
  assert.match(readFileSync(join(skill, 'scripts/open.mjs'), 'utf8'), /file:.*scripts\/open\.mjs/);
  assert.match(readFileSync(join(root, 'integration/mailuo/scripts/open.mjs'), 'utf8'), /\.\.\/\.\.\/\.\.\/scripts\/open\.mjs/);
  writeFileSync(join(skill, 'SKILL.md'), '自定义技能');
  for (const option of ['--manual', '--remove']) assert.notEqual(run('scripts/skill.mjs', option).status, 0);
  assert.equal(readFileSync(join(skill, 'SKILL.md'), 'utf8'), '自定义技能');
});

test('automatic installation runs once, stops independently and the sandboxed login shortcut restarts it', windows, async t => {
  const { ok, env, root, startup, skill, info, link } = fixture(t);
  ok('scripts/skill.mjs');
  assert.ok(existsSync(skill) && existsSync(info));
  assert.deepEqual(readdirSync(startup), ['脉络 - Codex 自动侧栏.lnk']);
  const original = readFileSync(link);
  ok('scripts/auto.mjs', 'on');
  assert.deepEqual(readFileSync(link), original);
  assert.equal(readFileSync(info + '.starts', 'utf8'), '*');
  const status = ok('scripts/auto.mjs', 'status');
  assert.match(status, /已启用.*正在运行/);
  assert.ok(!status.includes(JSON.parse(readFileSync(info, 'utf8')).admin));
  assert.match(ok('stop.mjs'), /true/);
  assert.ok(!existsSync(info) && existsSync(link));
  assert.match(ok('scripts/auto.mjs', 'status'), /已启用.*未运行/);
  // Exercise the actual .lnk in the temporary directory, never a real Startup folder.
  const launch = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-Command', "$ErrorActionPreference='Stop'; Start-Process -WindowStyle Hidden -FilePath $env:TEST_SHORTCUT"],
    { cwd:root, windowsHide:true, encoding:'utf8', timeout:10000, env:{ ...env, TEST_SHORTCUT:link,
      CODEX_HOME:join(root,'other-codex'), MAILUO_HOME:join(root,'other-runtime') } });
  assert.equal(launch.status, 0, launch.stderr);
  for (let i=0; i<60 && !existsSync(info); ++i) await sleep(100);
  assert.ok(existsSync(info), 'temporary login shortcut did not start the mock watcher');
  assert.equal(readFileSync(info + '.starts', 'utf8'), '**');
  ok('scripts/auto.mjs', 'off');
  assert.ok(existsSync(skill) && !existsSync(info) && !existsSync(link));
  ok('scripts/skill.mjs');
  assert.ok(existsSync(info) && existsSync(link));
  ok('scripts/skill.mjs', '--remove');
  assert.ok(!existsSync(skill) && !existsSync(info) && !existsSync(link));
  ok('scripts/skill.mjs', '--remove');
});

test('a failed watcher leaves no new login entry; unrelated startup files are never overwritten or removed', windows, t => {
  const { run, watch, info, link, startup } = fixture(t);
  writeFileSync(watch, 'process.exit(3)');
  assert.notEqual(run('scripts/auto.mjs', 'on').status, 0);
  assert.deepEqual(readdirSync(startup), []);
  writeFileSync(link, 'unrelated software');
  for (const action of ['on','off']) {
    assert.notEqual(run('scripts/auto.mjs', action).status, 0);
    assert.equal(readFileSync(link, 'utf8'), 'unrelated software');
  }
  assert.ok(!existsSync(info));
});
