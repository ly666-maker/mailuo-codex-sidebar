import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';

export const home = resolve(process.env.CODEX_HOME || join(homedir(),'.codex'));
export const dataDir = resolve(process.env.MAILUO_HOME || join(process.env.LOCALAPPDATA || homedir(),'CodexMailuo'));
// Older services do not support desktop navigation or panel presence.
export const infoPath = profile => join(dataDir,profile+'.v3.runtime.json');

export function readInfo(file) {
  try { return JSON.parse(readFileSync(file,'utf8')); } catch { return null; }
}

export async function control(info, operation, data = {}) {
  if (!info || !Number.isInteger(info.port) || !info.admin) return null;
  try {
    const res = await fetch('http://127.0.0.1:' + info.port + '/' + operation,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(2000),
      headers:{Authorization:'Bearer ' + info.admin},body:JSON.stringify(data)
    });
    if (res.ok) return await res.json();
  } catch { /* The previous service exited. */ }
  return null;
}
