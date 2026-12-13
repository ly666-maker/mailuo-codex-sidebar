// One-off host preference change. The conversation reader never uses a writable connection.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, dataDir } from '../src/server/runtime.mjs';
import { routeId } from '../src/server/catalog.mjs';

const key = 'app-shell:right-panel-width:v3';
const requested = process.argv[2] || '470';
const dbPath = join(home,'.codex-global-state.sqlite');
if (!existsSync(dbPath)) throw Error('没有找到桌面端的布局偏好文件。');
if (!['--restore','--check'].includes(requested) && !/^(?:3[2-9]\d|[4-7]\d\d|800)$/.test(requested))
  throw Error('请指定 320 至 800 的整数宽度。');
const db = new DatabaseSync(dbPath,{readOnly:requested==='--check',timeout:1000});
try {
  const rows = db.prepare("SELECT scope,value FROM settings WHERE scope LIKE 'electron-owner-atoms:%' AND key='desktop-last-route-v1'").all();
  const active = rows.filter(r=>{
    const id = routeId(r.value);
    return id && (!process.env.CODEX_THREAD_ID || process.env.CODEX_THREAD_ID===id);
  });
  if (active.length!==1) throw Error('无法唯一确认当前账号，请在目标本地对话中执行。');
  const {scope} = active[0];
  const hash = createHash('sha256').update(home+'|'+scope).digest('hex').slice(0,24);
  const file = join(dataDir,hash+'.width-backup.json');
  const read = () => db.prepare('SELECT value FROM settings WHERE scope=? AND key=?').get(scope,key)?.value ?? null;
  if (requested!=='--check') {
    db.exec('BEGIN IMMEDIATE');
    const before = read();
    if (requested==='--restore') {
      if (!existsSync(file)) throw Error('未找到这一账号的布局备份。');
      const {original} = JSON.parse(readFileSync(file,'utf8'));
      if (original===null) db.prepare('DELETE FROM settings WHERE scope=? AND key=?').run(scope,key);
      else {
        if (!Number.isFinite(JSON.parse(original))) throw Error('原始宽度格式不支持。');
        db.prepare('INSERT OR REPLACE INTO settings(scope,key,value) VALUES(?,?,?)').run(scope,key,original);
      }
      db.exec('COMMIT');
      unlinkSync(file);
    } else {
      if (before!==null && !Number.isFinite(JSON.parse(before))) throw Error('原始宽度格式不支持。');
      mkdirSync(dataDir,{recursive:true,mode:0o700});
      if (!existsSync(file)) writeFileSync(file,JSON.stringify({original:before}),{flag:'wx',mode:0o600});
      db.prepare('INSERT OR REPLACE INTO settings(scope,key,value) VALUES(?,?,?)').run(scope,key,requested);
      db.exec('COMMIT');
    }
  }
  console.log('当前账号的右侧面板宽度偏好',read() ?? '使用系统默认值');
} finally { db.close(); }
