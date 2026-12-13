import test from 'node:test';
import assert from 'node:assert/strict';
import { trackTasks } from '../src/server/tasks.mjs';
import { summarize } from '../src/server/digest.mjs';

// Messages have already been made plain and redacted by digest.mjs.
const reply = (text, next = []) => ({ text, parts:{ next } });
const turn = (text, ...replies) => ({ requests:[{text}], replies });
const pending = '用横屏照片复测分页边界。';
const start = turn('修复长图裁切。',reply('已修复长图裁切。下一步：' + pending,[pending]));

test('a continuation preserves a pending task even after an interim reply', () => {
  const turns = [start,turn('继续',reply('我先看看当前代码。'))];
  assert.deepEqual(trackTasks(turns,'working'), {
    next:[pending], tasks:[{text:pending,state:'pending',carried:true}]
  });
  turns.push(turn('好的，请继续。',reply('正在用横屏照片复测分页边界。')));
  assert.equal(trackTasks(turns,'working').tasks[0].state,'working');
  assert.equal(trackTasks(turns,'stopped').tasks[0].state,'pending');
  turns.at(-1).replies.push(reply('已验证横屏照片的分页效果，所有样例均通过。'));
  assert.deepEqual(trackTasks(turns,'done'), {next:[],tasks:[]});
});

test('within one turn, only relevant evidence clears the task', () => {
  const sample = turn('验证分页。',...start.replies);
  for (const text of [
    '已通过竖版照片的分页测试。',
    '正在用横屏照片复测分页边界。',
    '已验证横屏照片的分页效果，但仍有失败。',
    '我会用横屏照片复测分页边界。'
  ]) {
    sample.replies.push(reply(text));
    assert.deepEqual(trackTasks([sample],'done').next,[pending]);
  }
  sample.replies.push(reply('已验证横屏照片的分页效果，所有样例均通过。'));
  assert.deepEqual(trackTasks([sample],'done').next,[]);
});

test('only explicit work items count, and repeated lines do not inflate progress', () => {
  const turns = [turn('整理任务',reply('[x] 写文档\n[ ] 测试导出\n[ ] 测试导出\n[ ] 核对签名',['测试导出','核对签名']))];
  turns.push(turn('继续',reply('已完成测试导出。正在核对签名。')));
  assert.deepEqual(trackTasks(turns,'working'), {
    next:['核对签名'],
    tasks:[
      {text:'写文档',state:'done',carried:true},
      {text:'测试导出',state:'done',carried:true},
      {text:'核对签名',state:'working',carried:true},
    ]
  });
  turns.at(-1).replies.push(reply('[x] 核对签名'));
  assert.deepEqual(trackTasks(turns,'done').tasks.map(t => t.state),['done','done','done']);
  turns.push(turn('继续'));
  assert.deepEqual(trackTasks(turns,'working').tasks,[]);
  assert.deepEqual(trackTasks([turn('检查改动',reply('正在验证。已检查三个样例。'))],'working').tasks,[]);
});

test('cancellation, changed goals and new plans do not leave stale work behind', () => {
  for (const request of [turn('算了。'), turn('不用导出 PDF 了。改为生成链接。'), turn('查一下天气。'),
    {...turn('继续'),goalChanged:true}]) {
    assert.deepEqual(trackTasks([start,request],'working').next,[]);
  }
  const plan = turn('继续',reply('下一步：\n验证链接\n准备文档',['验证链接','准备文档']));
  assert.deepEqual(trackTasks([start,plan],'done').next,['验证链接','准备文档']);
  assert.deepEqual(trackTasks([plan,turn('取消准备文档。')],'working').next,['验证链接']);
  assert.deepEqual(trackTasks([plan,turn('我已验证链接，继续。')],'working').next,['准备文档']);
  assert.deepEqual(trackTasks([plan,turn('我已验证链接了吗？')],'working').next,['验证链接','准备文档']);
  assert.deepEqual(trackTasks([plan,turn('继续',reply('全部已完成。'))],'done').next,[]);
});

test('English progress statements carry pending tasks until actual completion', () => {
  const first = turn('Implement billing.', reply('Next: add retries.', ['add retries.']));
  const turns = [first, turn('Continue',reply('I will review the retry strategy.'))];
  assert.deepEqual(trackTasks(turns,'working').next,['add retries.']);
  turns.at(-1).replies.push(reply('Implemented retries. Tests passed.'));
  assert.deepEqual(trackTasks(turns,'done').next,[]);
});

test('checked entries contribute to progress but do not appear in the open list', () => {
  const text = '下一步：\n验证断网场景\n[x] 写日志\n[ ] 复核告警';
  const next = ['验证断网场景','复核告警'];
  const result = trackTasks([turn('继续', reply(text, next))],'done');
  assert.deepEqual(result.next,next);
  assert.deepEqual(result.tasks.map(t => t.state), ['pending','done','pending']);
});

test('clipped text cannot duplicate the source checkbox and long lists keep open tasks first', () => {
  const long = '很长的中文任务'.repeat(22);
  const data = reply('[ ] ' + long, [long.slice(0,70) + '…']);
  const result = trackTasks([turn('测试清单', data)],'done');
  assert.equal(result.tasks.length,1);
  assert.equal(result.next[0], long.slice(0,85) + '…');
  const rows = Array.from({length:180}, (_, i) => '[x] 已完成第' + i + '项');
  const many = reply([...rows, '[ ] 检查数据'].join('\n'),['检查数据']);
  const capped = trackTasks([turn('测试清单', many)],'done');
  assert.deepEqual(capped.next,['检查数据']);
  assert.equal(capped.tasks.length,12);
  assert.equal(capped.tasksTruncated,true);
});

test('the digest follows an active checklist, interrupted status and a changed goal', () => {
  const thread = { status:'working', files:[], messages:[
    {role:'user', text:'请导出手账 PDF。'},
    {role:'assistant', text:'- [x] 修复长图\n- [ ] 测试分页\n- [ ] 核对封面\n\n正在测试分页。'}
  ] };
  const states = () => summarize(thread).tasks.map(t => t.state);
  assert.deepEqual(states(), ['done','working','pending']);
  thread.status = 'stopped';
  assert.deepEqual(states(), ['done','pending','pending']);
  thread.messages.push({role:'user',text:'继续'}, {role:'assistant',text:'已完成测试分页。'});
  assert.deepEqual(summarize(thread).next,['核对封面']);
  assert.equal(summarize(thread).tasks.at(-1).carried,true);
  thread.messages.push({role:'user',text:'不用导出 PDF 了，改成分享链接。'});
  assert.deepEqual(summarize(thread).next,[]);
});

test('plain lists include the fourth step and flag an incomplete count', () => {
  const summarizeList = n => summarize({ messages:[
    {role:'user', text:'请列出步骤。'},
    {role:'assistant', text:'下一步：\n'+Array.from({length:n},(_,i)=>'核对第'+(i+1)+'页').join('\n')}
  ]});
  assert.equal(summarizeList(4).next[3], '核对第4页');
  assert.equal(summarizeList(19).tasksTruncated, true);
  assert.equal(summarizeList(19).next.length, 12);
});
