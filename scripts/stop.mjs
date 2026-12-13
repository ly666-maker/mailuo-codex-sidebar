import { readdirSync,existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir, readInfo, control } from '../src/server/runtime.mjs';
import { stopWatcher } from './auto.mjs';

if (await stopWatcher()) console.log('已暂停自动侧栏，登录启动偏好保持不变。');
let count = 0;
for (const file of existsSync(dataDir) ? readdirSync(dataDir) : []) {
  if (!/^[a-f0-9]{24}(?:\.v[23])?\.runtime\.json$/.test(file)) continue;
  if (await control(readInfo(join(dataDir,file)),'stop')) count++;
}
console.log('已停止 ' + count + ' 个脉络本地服务。');
