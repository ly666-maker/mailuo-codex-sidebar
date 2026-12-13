import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createLock } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createCatalog } from '../src/server/catalog.mjs';
import { openDesktop } from '../src/server/desktop.mjs';
import { createFollower, desktopSelection } from '../src/server/follow.mjs';
import { secret } from '../src/server/http.mjs';
import { requestPanel } from '../src/server/launch.mjs';
import { dataDir, home, infoPath, readInfo, control } from '../src/server/runtime.mjs';

// CLI workers are not the desktop app. Do not bring Codex up at Windows login.
// One hidden, read-only process probe avoids spawning a new shell every poll.
function observeDesktop(report) {
  const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const command = `
    while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) {
      $app = Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 -and
          ($_.Path -match 'OpenAI\\.Codex[_\\\\]' -or $_.Name -eq 'Codex') } |
        Select-Object -First 1
      [Console]::WriteLine([int]$app.Id)
      Start-Sleep -Milliseconds 1200
    }`;
  let child, retry, stopped = false;
  function start() {
    child = spawn(shell,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',command],
      { windowsHide:true,stdio:['ignore','pipe','ignore'] });
    child.on('error', () => report(0));
    createInterface({input:child.stdout}).on('line', line => report(Number(line) || 0));
    child.once('close', () => {
      report(0);
      if (!stopped) retry = setTimeout(start,5000);
    });
  }
  start();
  return () => { stopped = true; clearTimeout(retry); child?.kill(); };
}

async function main() {
  if (process.platform !== 'win32') throw Error('自动侧栏仅支持 Windows。');
  const key = createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0,24);
  const lock = createLock(socket => socket.destroy());
  try {
    lock.listen('\\\\.\\pipe\\CodexMailuo-' + key);
    await once(lock,'listening');
  } catch (e) {
    if (e.code === 'EADDRINUSE') return;
    throw e;
  }
  const file = join(dataDir,'watcher.json');
  const admin = secret();
  let pid = 0, lastCheck = 0, catalog, selection, timer, stopping = false, state = 'waiting';
  const follower = createFollower({
    select: () => pid && !stopping && Date.now()-lastCheck < 4000 ? selection?.() : null,
    async presence({id,profile}) {
      const info = readInfo(infoPath(profile));
      if (!info || catalog?.panelOpen(id,info.port) === false) return 0;
      return (await control(info,'presence',{id}))?.visibleAt;
    },
    ticket:requestPanel, open:openDesktop
  });
  function reset() {
    follower.reset();
    catalog?.close();
    catalog = selection = undefined;
    state = 'waiting';
  }
  async function poll() {
    if (stopping) return;
    try {
      if (pid) {
        if (!catalog) {
          catalog = createCatalog(home);
          selection = desktopSelection(catalog);
        }
        state = await follower.tick();
      }
    } catch { reset(); }
    if (!stopping) timer = setTimeout(poll, pid && catalog ? 450 : 1300);
  }
  const stopProbe = observeDesktop(value => {
    lastCheck = Date.now();
    if (value !== pid) { reset(); pid = value; }
  });
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    stopProbe();
    reset();
    if (readInfo(file)?.admin === admin) unlinkSync(file);
    server.close();
    lock.close();
  }
  const server = createServer((req,res) => {
    res.setHeader('Content-Type','application/json');
    res.setHeader('Cache-Control','no-store');
    if (req.headers.host !== '127.0.0.1:'+server.address()?.port || req.headers.origin ||
        req.headers.authorization !== 'Bearer '+admin) {
      res.writeHead(403); return res.end();
    }
    if (req.method === 'GET' && req.url === '/status')
      return res.end(JSON.stringify({ok:true,desktop:!!pid,state}));
    if (req.method === 'POST' && req.url === '/stop') {
      res.end('{"ok":true}');
      return shutdown();
    }
    res.writeHead(404); res.end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  mkdirSync(dataDir,{recursive:true,mode:0o700});
  const tmp = file+'.'+process.pid;
  writeFileSync(tmp,JSON.stringify({port:server.address().port,pid:process.pid,admin}),{mode:0o600});
  renameSync(tmp,file);
  process.once('SIGTERM',shutdown);
  process.once('SIGINT',shutdown);
  await poll();
}

main().catch(error => { console.error(error.message); process.exit(1); });
