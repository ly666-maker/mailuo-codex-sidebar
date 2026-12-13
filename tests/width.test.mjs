import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('one-time panel preference is scoped, reversible, and refuses ambiguous accounts',()=>{
  const dir = mkdtempSync(join(tmpdir(),'mailuo-width-'));
  const db = new DatabaseSync(join(dir,'.codex-global-state.sqlite'));
  try {
    db.exec('CREATE TABLE settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key))');
    const id = '11111111-1111-4111-8111-111111111111';
    const key = 'app-shell:right-panel-width:v3';
    const insert = db.prepare('INSERT INTO settings VALUES(?,?,?)');
    insert.run('electron-owner-atoms:one','desktop-last-route-v1',JSON.stringify({route:'/local/'+id}));
    insert.run('electron-owner-atoms:two',key,'0.326');
    const get = () => db.prepare('SELECT value FROM settings WHERE key=? ORDER BY scope').all(key).map(r=>r.value);
    const run = (arg,tid=id) => spawnSync(process.execPath,['scripts/width.mjs',arg],{
      env:{...process.env,CODEX_HOME:dir,MAILUO_HOME:dir,CODEX_THREAD_ID:tid},windowsHide:true
    }).status;
    assert.notEqual(run('410',id.replace('1','0')),0);
    assert.equal(run('470'),0);
    assert.deepEqual(get(),['470','0.326']);
    assert.equal(run('370'),0);
    assert.equal(run('--restore'),0);
    assert.deepEqual(get(),['0.326']);
    insert.run('electron-owner-atoms:one',key,'0.233');
    assert.equal(run('470'),0);
    assert.equal(run('--restore'),0);
    assert.deepEqual(get(),['0.233','0.326']);
  } finally {
    db.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
