import { spawn } from 'node:child_process';
import { createCatalog } from '../src/server/catalog.mjs';
import { home } from '../src/server/runtime.mjs';
import { requestPanel } from '../src/server/launch.mjs';

function start(exe,args) {
  const proc = spawn(exe,args,{detached:true,windowsHide:true,stdio:'ignore'});
  proc.unref();
}
async function open() {
  const catalog = createCatalog(home);
  const { id, profile } = catalog.bind(process.env.CODEX_THREAD_ID);
  catalog.close();
  const url = await requestPanel({id,profile});
  if (!process.argv.includes('--browser')) return console.log(url);
  if (process.platform === 'win32') start('rundll32.exe',['url.dll,FileProtocolHandler',url]);
  else start(process.platform === 'darwin' ? 'open' : 'xdg-open',[url]);
}
open().catch(e => { console.error(e.message); process.exitCode = 1; });
