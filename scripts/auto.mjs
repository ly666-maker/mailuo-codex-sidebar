import { spawn, execFileSync } from 'node:child_process';
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dataDir, home, readInfo } from '../src/server/runtime.mjs';

const watcher = fileURLToPath(new URL('./watch.mjs', import.meta.url));
const root = dirname(dirname(watcher));
const infoFile = join(dataDir, 'watcher.json');
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const name = '脉络 - Codex 自动侧栏.lnk';
const stat = file => lstatSync(file, { throwIfNoEntry: false });

function shell(script, env = {}) {
  try {
    return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + script],
    { windowsHide:true, encoding:'utf8', timeout:10000, env:{ ...process.env, ...env }, stdio:['ignore','pipe','pipe'] }).trim();
  } catch (error) {
    const detail = error.stderr?.trim().split(/\r?\n/)[0] || error.code;
    throw Error('无法访问 Windows 启动快捷方式，请检查当前用户的权限及 Windows Script Host 是否可用。' +
      (detail ? '\n' + detail : ''), { cause:error });
  }
}

function startupFile() {
  if (process.platform !== 'win32') throw Error('自动侧栏仅支持 Windows。');
  const folder = process.env.MAILUO_STARTUP_DIR || shell("[Environment]::GetFolderPath('Startup')");
  if (!folder) throw Error('未找到当前用户的启动文件夹。');
  return resolve(folder, name);
}

// The shortcut is visible in the user's Startup folder. Only the two console windows are hidden.
function shortcut(file, create = false) {
  if (!create) {
    const existing = stat(file);
    if (!existing) return 'absent';
    if (!existing.isFile()) return 'conflict';
  }
  // PowerShell accepts curly single quotes as delimiters as well.
  const quote = text => "'" + text.replace(/['‘’‚‛]/g, '$&$&') + "'";
  const command = [
    '$env:CODEX_HOME=' + quote(home),
    '$env:MAILUO_HOME=' + quote(dataDir),
    'Start-Process -WindowStyle Hidden -FilePath ' + quote(process.execPath) +
      ' -ArgumentList ([string]::Concat([char]34,' + quote(watcher) + ',[char]34))'
  ].join('; ');
  const args = '-NoProfile -NonInteractive -WindowStyle Hidden -Command "' + command + '"';
  // WScript.Shell can corrupt Unicode paths and arguments. Use it only to
  // create a temporary link, then read and write its fields through ShellLink.
  return shell(`
    $folder = (New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($env:ML_LINK))
    $filename = [IO.Path]::GetFileName($env:ML_LINK)
    if ($env:ML_CREATE -eq '1') {
      $stub = (New-Object -ComObject WScript.Shell).CreateShortcut($env:ML_LINK)
      $stub.TargetPath = $env:ML_EXE
      $stub.Save()
      $link = $folder.ParseName($filename).GetLink
      $link.Path = $env:ML_EXE
      $link.Arguments = $env:ML_ARGS
      $link.Description = 'Codex Mailuo - automatic sidebar'
      $link.WorkingDirectory = $env:ML_ROOT
      $link.ShowCommand = 7
      $link.Save()
    }
    $item = $folder.ParseName($filename)
    $link = $item.GetLink
    # The ShellLink Arguments getter returns only the first 259 characters.
    $arguments = $item.ExtendedProperty('System.Link.Arguments')
    if ($link.Path -eq $env:ML_EXE -and $arguments -ceq $env:ML_ARGS -and
        $link.Description -ceq 'Codex Mailuo - automatic sidebar' -and
        $link.WorkingDirectory -eq $env:ML_ROOT -and $link.ShowCommand -eq 7) {
      'owned'
    } else {
      'conflict'
    }`, { ML_LINK:file, ML_ROOT:root, ML_EXE:powershell, ML_ARGS:args, ML_CREATE:create ? '1' : '0' });
}

function installShortcut(file) {
  const stage = mkdtempSync(join(tmpdir(), 'mailuo-link-'));
  const temp = join(stage, 'mailuo.lnk');
  try {
    if (shortcut(temp, true) !== 'owned') throw Error('启动快捷方式验证失败。');
    mkdirSync(dirname(file), {recursive:true});
    copyFileSync(temp, file, constants.COPYFILE_EXCL);
  } finally {
    if (stat(temp)) unlinkSync(temp);
    rmdirSync(stage);
  }
}

async function request(operation, info = readInfo(infoFile)) {
  if (!Number.isInteger(info?.port) || info.port < 1 || info.port > 65535 || !info.admin) return false;
  try {
    const response = await fetch('http://127.0.0.1:' + info.port + '/' + operation, {
      method:operation === 'stop' ? 'POST' : 'GET', redirect:'error',
      signal:AbortSignal.timeout(1500), headers:{ Authorization:'Bearer ' + info.admin }
    });
    return response.ok && (await response.json()).ok === true;
  } catch { return false; }
}

export async function stopWatcher() {
  const info = readInfo(infoFile);
  if (!await request('status', info)) return false;
  await request('stop', info);
  for (let i = 0; i < 30; i++) {
    if (!await request('status', info)) return true;
    await sleep(100);
  }
  throw Error('自动侧栏仍在运行，请稍后重试。');
}

async function startWatcher() {
  if (await request('status')) return;
  mkdirSync(dataDir, {recursive:true, mode:0o700});
  const child = spawn(process.execPath, [watcher], { cwd:root, windowsHide:true, detached:true,
    stdio:'ignore', env:{ ...process.env, CODEX_HOME:home, MAILUO_HOME:dataDir } });
  let error;
  child.on('error', err => { error = err; });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    if (error) throw error;
    if (await request('status')) return;
    if (child.exitCode !== null && i > 8) break;
  }
  throw Error('自动侧栏未能启动，请检查 Node.js 和项目路径。');
}

function checkedShortcut(file) {
  const state = shortcut(file);
  if (state === 'absent' || state === 'owned') return state;
  throw Error('同名启动项不属于当前安装或已修改，已保留 ' + file);
}

export async function enableAuto() {
  const file = startupFile();
  if (!stat(watcher)?.isFile()) throw Error('项目缺少 scripts/watch.mjs。');
  const fresh = checkedShortcut(file) === 'absent';
  if (fresh) installShortcut(file);
  try {
    await startWatcher();
  } catch (error) {
    if (fresh && checkedShortcut(file) === 'owned') unlinkSync(file);
    throw error;
  }
  console.log('脉络自动侧栏已运行。当前用户登录时将通过以下快捷方式启动。\n' + file);
}

export async function disableAuto() {
  const file = startupFile();
  if (checkedShortcut(file) === 'owned') unlinkSync(file);
  await stopWatcher();
  console.log('脉络自动侧栏已停止，登录自启动已关闭。');
}

export async function autoStatus() {
  const file = startupFile();
  return { file, enabled:checkedShortcut(file) === 'owned', running:await request('status') };
}

if (import.meta.main) {
  try {
    const [action, ...extra] = process.argv.slice(2);
    if (extra.length || !['on', 'off', 'status'].includes(action)) throw Error('用法为 node scripts/auto.mjs on|off|status');
    if (action === 'on') await enableAuto();
    else if (action === 'off') await disableAuto();
    else {
      const { file, enabled, running } = await autoStatus();
      console.log('登录自启动' + (enabled ? '已启用' : '未启用') + '，自动侧栏' + (running ? '正在运行' : '未运行') + '。\n' + file);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
