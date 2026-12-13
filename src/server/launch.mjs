import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { infoPath, readInfo, control } from './runtime.mjs';

export async function requestPanel({ id, profile }) {
  const file = infoPath(profile);
  const request = () => control(readInfo(file),'ticket',{id});
  let ticket = await request();
  if (!ticket) {
    const proc = spawn(process.execPath,[fileURLToPath(new URL('./main.mjs',import.meta.url)),id],
      {detached:true,windowsHide:true,stdio:'ignore'});
    let error;
    proc.on('error', err => { error = err; });
    proc.unref();
    for (let i=0; i<50 && !ticket; ++i) {
      await sleep(100);
      if (error) throw error;
      ticket = await request();
    }
  }
  if (!ticket) throw Error('启动失败，请检查 Node.js 版本和本地数据目录。');
  return ticket.url;
}
