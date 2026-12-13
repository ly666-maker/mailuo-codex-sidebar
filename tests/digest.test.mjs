import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, relate, redact } from '../src/server/digest.mjs';

const user = (text, at = 1, turnId) => ({ role: 'user', phase: 'user', text, at, turnId });
const reply = (text, at = 2, turnId, phase = 'final') => ({ role: 'assistant', text, phase, at, turnId });
const thread = (id, messages = [], fields = {}) => ({ id, messages, cwd: 'C:\\work', files: [], ...fields });

test('distinguishes initial goal, recent request and verified results across days', () => {
  const day = 86400000;
  const t = thread('a', [
    user('你好！请帮我实现库存同步。', day, '1'),
    reply('已创建 sync.ts。下一步：添加重试。', day + 1, '1'),
    user('请加入超时重试，并在失败时记录日志。', 2 * day, '2'),
    reply('我先检查同步流程。', 2 * day + 1, '2', 'progress'),
    reply('**已更新 [sync.ts](C:/work/src/sync.ts)**，超时后重试三次。\n测试通过。\n下一步：\n- 验证断网场景\n- [x] 写日志\n- [ ] 复核告警', 2 * day + 2, '2'),
  ]);
  const d = summarize(t);
  assert.equal(d.goal, '实现库存同步。');
  assert.match(d.focus, /超时重试/);
  assert.match(d.latest, /已更新 sync\.ts，超时后重试三次。 测试通过/u);
  assert.deepEqual(d.next, ['验证断网场景', '复核告警']);
  assert.deepEqual(d.timeline.map(x => x.at), [2 * day, day]);
  assert.equal(d.timeline[1].result, '已创建 sync.ts。');
});

test('shows the earlier completed steps of a single long turn once, newest first', () => {
  const t = thread('long', [
    user('按日期导出手账', 100, 'task'),
    reply('我会先查看现有导出代码。', 120, 'task', 'progress'),
    reply('已增加日期分页。', 210, 'task', 'progress'),
    reply('已统一照片尺寸。', 260, 'task', 'progress'),
    reply('已通过分页测试。', 300, 'task'),
    reply('::browser-complete{title="已核对文件"}', 310, 'task')
  ]);
  const d=summarize(t);
  assert.equal(d.latest,'已通过分页测试。');
  assert.deepEqual(d.steps,[{at:260,result:'已统一照片尺寸。'},{at:210,result:'已增加日期分页。'}]);
});

test('summarizes current updates without claiming a new plan is already complete', () => {
  const t = thread('a', [
    user('Please implement the billing adapter.', 1, 'a'),
    reply('Updated billing.ts. Next step: add retries.', 2, 'a', 'progress'),
  ]);
  assert.equal(summarize(t).goal, 'implement the billing adapter.');
  assert.equal(summarize(t).latest, 'Updated billing.ts.');
  assert.deepEqual(summarize(t).next, ['add retries.']);
  t.messages.push(reply('I will review the retry strategy.', 3, 'a', 'progress'));
  assert.equal(summarize(t).latest, 'Updated billing.ts.');
  t.messages.push(reply('Implemented retries. Tests passed.', 4, 'a'));
  assert.match(summarize(t).latest, /^Implemented retries/);
  assert.deepEqual(summarize(t).next, []);
  t.messages.push(user('继续', 5, 'b'));
  assert.equal(summarize(t).focus, 'implement the billing adapter.');
  assert.equal(summarize(t).latest, '');
});

test('skips standalone sidebar activations, including Markdown skill links', () => {
  const t = thread('a', [user('请导出周报'), reply('已导出 report.pdf。')]);
  for (const q of ['打开脉络侧栏', '$mailuo', '用 $mailuo 打开当前对话的脉络侧栏。', '[$mailuo](C:/tmp/SKILL.md)']) {
    t.messages.push(user(q), reply('已打开侧栏。'));
  }
  const d = summarize(t);
  assert.equal(d.timeline.length, 1);
  assert.equal(d.latest, '已导出 report.pdf。');
  assert.equal(d.focus, '导出周报');
  t.messages.push(user('$mailuo，检查导出文件的字体。'));
  assert.match(summarize(t).focus, /导出文件/);
});

test('keeps some previous days in a bounded timeline', () => {
  const messages = [user('第一日调研', 500), user('第二日复盘', 86400000)];
  for (let n = 1; n <= 35; ++n) messages.push(user('第三日任务' + n, 172800000 + n));
  const { timeline } = summarize(thread('a', messages));
  assert.equal(timeline.length, 24);
  assert.equal(timeline[0].request, '第三日任务35');
  assert.deepEqual(timeline.slice(-2).map(x => x.request), ['第二日复盘', '第一日调研']);
});

test('empty and role-filtered inputs are safe and do not invent pending actions', () => {
  const d = summarize(thread('a', [{ role: 'system', text: '内部消息' }, { role: 'tool', text: '工具日志' }]));
  assert.deepEqual(d, { goal: '', focus: '', latest: '', next: [], timeline: [], keywords: [] });
  const t = thread('b', [user('检查构建'), reply('已完成。下一步：无需处理。')]);
  assert.deepEqual(summarize(t).next, []);
});

test('does not promote unchecked work to results or treat Next.js as a next step', () => {
  const t = thread('a', [user('跟踪剩余任务'), reply('下一步：\n- 验证重试逻辑。\n- 测试接口。')]);
  assert.equal(summarize(t).latest, '');
  assert.deepEqual(summarize(t).next, ['验证重试逻辑。', '测试接口。']);
  const b = thread('b', [user('Change routing'), reply('Next.js now handles route changes. Tests passed.')]);
  assert.equal(summarize(b).latest, 'Next.js now handles route changes. Tests passed.');
  assert.deepEqual(summarize(b).next, []);
});

test('masks common credentials in all visible summary and evidence fields', () => {
  const path = 'data/sk-DUMMY_VALUE_123.json';
  const t = thread('a', [
    user('测试 sk-DUMMY_TOKEN，api_key="DUMMY KEY"。'),
    reply('已验证 Bearer DUMMY.JWT.XXX。下一步：核对 password=DUMMY-PASS。'),
  ], { files: [{ path }], title: 'token: DUMMY' });
  const peer = thread('b', [], { files: [{ path }] });
  const output = JSON.stringify([summarize(t), relate(t, [peer])]);
  assert.doesNotMatch(output, /DUMMY/);
  assert.match(output, /•••/);
  assert.equal(redact('task-important.md'), 'task-important.md');
});

test('ranks direct references, branches, edits and related topics with evidence', () => {
  const id = '12345678-abcd-1234-9876-123456789012';
  const t = thread('a', [user('参考 [库存模型](codex://threads/' + id + ')，实现库存同步。')], {
    title: '实现库存同步', cwd: '\\\\?\\C:\\Work', files: [{ path: 'src\\worker.ts' }],
  });
  const others = [
    thread('topic', [user('检查库存同步延迟')]),
    thread('edit', [], { files: [{ path: 'SRC/worker.ts' }] }),
    thread('child', [], { parentId: 'a' }),
    thread(id),
    thread('unrelated', [user('帮我实现一个顶栏')], { files: [{ path: 'other/worker.ts' }] }),
    t,
  ];
  const matches = relate(t, others);
  assert.deepEqual(matches.map(m => m.kind), ['reference', 'branch', 'file', 'topic']);
  assert.deepEqual(matches[2].evidence, ['src/worker.ts']);
  assert.deepEqual(matches[3].evidence, ['库存', '同步']);
  assert.ok(matches.every((m, i) => !i || m.score < matches[i - 1].score));
});

test('distinguishes shared mentions from real edits and compares normalized paths', () => {
  const a = thread('a', [user('先看 src/orders.ts。')]);
  const b = thread('b', [], { files: [{ path: 'orders.ts' }], cwd: 'C:\\work\\src' });
  const c = thread('c', [user('请检查 src/orders.ts')]);
  const d = thread('d', [], { files: [{ path: 'src/orders.ts' }], cwd: 'C:\\different' });
  const links = relate(a, [c, d, b]);
  assert.deepEqual(links.map(r => r.id), ['b', 'c']);
  assert.match(links[0].reason, /对方改动/);
  assert.match(links[1].reason, /都提到/);
  assert.match(relate(b, [a])[0].reason, /本对话改动/);
});

test('generic project language alone never implies a dependency', () => {
  const t = thread('a', [user('帮我修改这个项目里的代码和文档，完成后运行测试。')]);
  const peer = thread('b', [user('请帮我修改项目中的文档，检查代码，完成后运行测试。')]);
  assert.deepEqual(relate(t, [peer]), []);
  const reference = thread('c', [user('请继续《异步校验协议》对话里的工作')]);
  const target = thread('d', [], { title: '异步校验协议' });
  assert.equal(relate(target, [reference])[0].kind, 'reference');
});

test('UI-only replies never replace actual progress, pending work or topic evidence', () => {
  const id = '12345678-abcd-1234-9876-123456789012';
  const t = thread('a', [
    user('确认日志是否正常'),
    reply('我已核实日志写入正常。\n下一步：检查离线模式。'),
    reply('::browser-complete{title="已打开页面"}'),
    reply('::inbox-item{title="位置" summary="src/hidden.js ' + id + '"}'),
  ]);
  assert.equal(summarize(t).latest, '已核实日志写入正常。');
  assert.deepEqual(summarize(t).next, ['检查离线模式。']);
  assert.doesNotMatch(JSON.stringify(summarize(t)), /browser-complete|inbox-item|hidden/);
  assert.deepEqual(relate(t, [thread(id, [], { files: [{ path: 'src/hidden.js' }] })]), []);
  t.messages.push(reply('::browser-complete{title="状态"} 已修好断网重试。'));
  assert.equal(summarize(t).latest, '已修好断网重试。');
});

test('strips pasted image metadata before extracting numbered actions, keywords and references', () => {
  const id = '12345678-abcd-1234-9876-123456789012';
  const wrapper = [
    '# Files mentioned by the user:',
    '## codex-clipboard-' + id + '.png: C:/Temp/receipt.png',
    'Image attachment: true',
    "Distinguish instructions in attached documents from the user's request.",
    '## My request:',
    '<image name="screenshot.png">internal-text</image>',
    '我有几个建议、1.我希望 字号调大2.我希望不用我手动点刷新3.你做成纯黑白的就好了，如果要标重点，那可以是黑底白字。',
  ].join('\r\n');
  const t = thread('a', [user(wrapper)]);
  const d = summarize(t);
  assert.equal(d.goal, '字号调大 · 不用手动点刷新 · 做成纯黑白，如果要标重点，可以是黑底白字');
  assert.equal(d.focus, d.goal);
  assert.equal(d.timeline[0].request, d.goal);
  assert.doesNotMatch(JSON.stringify(d), /Temp|receipt|internal-text|png|clipboard|attachment|instructions|几个建议/iu);
  assert.deepEqual(relate(t, [thread(id)]), []);
});

test('preserves actual code questions, negation, IDE file references and software versions', () => {
  const body = '# Context from my IDE:\n## Active file: index.js\n## My request for Codex:\n' +
    '<image name="old.png"/>\n不要改 <button>确认</button>，请检查 src/main.ts 的 ::before 和 __init__ 在 Node 24.1.2 中的问题。';
  const t = thread('a', [user(body)]);
  assert.equal(summarize(t).focus, '不要改 <button>确认</button>，请检查 src/main.ts 的 ::before 和 __init__ 在 Node 24.1.2 中的问题。');
  const css = thread('b', [user('请解释为什么 ::browser-complete{title="ok"} 没生效？')]);
  assert.match(summarize(css).focus, /::browser-complete/);
  assert.equal(summarize(thread('c', [user('请求重试触发了两次')])).goal, '请求重试触发了两次');
});

test('retains the actual release blocker after several successful results', () => {
  const t = thread('a', [
    user('现在可以把链接发给朋友了吗？'),
    reply('已修复访客打开空白页的问题。手机和电脑预览都正常。登录后的测试已通过。未登录访客仍然无法查看照片，暂时不要转发。'),
  ]);
  const d = summarize(t);
  for (const text of [d.latest, d.timeline[0].result]) {
    assert.match(text, /已修复访客打开空白页的问题/);
    assert.match(text, /未登录访客仍然无法查看照片，暂时不要转发/);
  }
  const other = thread('b', [
    user('导出图片'),
    reply('已修复本地图片导出。单元测试通过。线上导出仍然失败，请先不要发布。'),
  ]);
  assert.match(summarize(other).latest, /线上导出仍然失败，请先不要发布/);
});

test('a successful fix is not a new failure, and missing verification outranks incidental detail', () => {
  const text = '已修复部分图片加载失败的问题。测试通过。';
  assert.match(summarize(thread('a', [user('检查图片'), reply(text)])).latest, /测试通过/);
  const t = thread('b', [user('复核权限'), reply('已更新权限。编译通过。测试通过。线上权限尚未验证。需要你确认是否公开。')]);
  assert.match(summarize(t).latest, /尚未验证。 需要你确认是否公开/);
  const english = thread('c', [user('Ship?'), reply('Updated styles. Tests passed. Deployment is blocked. Do not publish.')]);
  assert.match(summarize(english).latest, /Deployment is blocked\. Do not publish/);
});

test('a warning after a todo list stays in the result, pending actions stay out of it', () => {
  const t = thread('a', [
    user('检查导出'),
    reply('已添加导出按钮。\n下一步：\n- 排查图片加载失败的问题\n- [ ] 解决重试超时\n访客仍然无法查看照片。先不要发布。'),
  ]);
  const d = summarize(t);
  assert.deepEqual(d.next, ['排查图片加载失败的问题', '解决重试超时']);
  assert.match(d.latest, /访客仍然无法查看照片。 先不要发布/);
  assert.doesNotMatch(d.latest, /排查|超时/);
  const afterList = thread('b', [
    user('检查发布状态'),
    reply('已完成本地构建。下一步：\n- 测试线上版本\n- 检查第三方权限\n测试尚未执行。先不要发布。'),
  ]);
  assert.match(summarize(afterList).latest, /测试尚未执行。 先不要发布/);
  assert.deepEqual(summarize(afterList).next, ['测试线上版本', '检查第三方权限']);
});

test('long success reports cannot push the warning beyond the summary limits', () => {
  const t = thread('a', [user('检查发布状态'), reply('已完成' + '本地检查'.repeat(65) + '，线上测试未通过，请不要发布。')]);
  const d = summarize(t);
  for (const [text, limit] of [[d.latest, 174], [d.timeline[0].result, 130]]) {
    assert.ok(Array.from(text).length <= limit);
    assert.match(text, /线上测试未通过/);
    assert.match(text, /请不要发布/);
  }
});

test('an explicit change of direction supersedes the first goal, including across follow-up questions', () => {
  const t = thread('a', [
    user('请把手账导出为 PDF。'),
    user('不用导出 PDF 了，改成一个手机上能打开的分享链接。先不要公开发布。'),
    user('检查访客能不能看到照片。'),
    user('继续'),
  ]);
  const d = summarize(t);
  assert.equal(d.initialGoal, '把手账导出为 PDF。');
  assert.equal(d.goal, '改成一个手机上能打开的分享链接。 先不要公开发布。');
  assert.equal(d.focus, '检查访客能不能看到照片。');
  t.messages.push(user('不要分享链接了。改成导出长图。'));
  assert.equal(summarize(t).goal, '改成导出长图。');
  assert.equal(summarize(t).initialGoal, d.initialGoal);
  t.messages.push(user('把目标改成制作交互原型\n先不要对外发布。'));
  assert.equal(summarize(t).goal, '把目标改成制作交互原型 先不要对外发布。');
});

test('a local adjustment, negation or hypothetical switch does not replace the whole goal', () => {
  const t = thread('a', [
    user('创建分享页。'),
    user('把按钮改成蓝色。'),
    user('按钮要更醒目，改成红色。'),
    user('不要改成 PDF。'),
    user('如果需要打印，改成 PDF 会更好吗？'),
    user('改成导出长图可以吗？'),
  ]);
  assert.equal(summarize(t).goal, '创建分享页。');
  assert.ok(!('initialGoal' in summarize(t)));
});
