// Consume only the redacted, plain-text messages from digest. A turn ending
// (successfully or otherwise) is not evidence that a task was completed.
export const maxTasks = 12;
const continuation = /^(?:好的?[, ]*)?(?:请你?|麻烦你?|那就)?(?:继续|接着|下一步|按(?:原|上面|这个|之前的)?计划|(?:好的?|行|可以|确认|同意|收到|开始吧)$|ok(?:ay)?\b|yes\b|continue\b|proceed\b|keep going\b|go ahead\b)/iu;
const cancelled = /^(?:请|先|我|已|暂时)*(?:取消|放弃|跳过|算了|不用|不要|别做|不做|停止|无需|改成|换成|cancel\b|skip\b|stop\b|drop\b)/iu;
const closed = /^(?:(?:任务|待办)?已?(?:全部|全都|都|所有(?:任务|待办)(?:都)?)已?(?:完成|做完)了?|没有(?:剩余)?待办(?:事项)?了?|(?:待办|下一步)[：:]\s*(?:无|暂无|无需处理)|all (?:tasks )?(?:done|completed))$/iu;
const done = /已(?:经)?(?:完成|实现|验证|检查|复测|测试|核对|修复|更新|确认|处理|通过|添加|增加|导出|写入|生成)|(?:完成了?|通过了?|成功了?)$|\b(?:completed|passed|implemented|verified|fixed|added|done)\b/iu;
const unresolved = /未|没(?:有|能|做|完成)|失败|无法|受阻|尚需|仍需|还需|暂缓|待验证|如果|预计|计划|^我?准备|将|我会|[?？]|\b(?:not|failed|blocked|unable|pending|if|will)\b/iu;
const inProgress = /(?:正在|我在|进行中|\b(?:in progress|working on)\b)/iu;
const key = text => text.normalize('NFKC').toLowerCase().replace(/[\s。.!！]+$/u, '').trim();

function mentions(line, task) {
  const name = key(task.text);
  if (name && line.includes(name)) return true;
  // "用横屏照片复测分页边界" → "已验证横屏照片的分页效果".
  // Require every subject around the test verb, never just a shared verb.
  const test = /(?:复测|验证|检查|测试|核对|校验|复核)/u;
  if (test.test(name) && test.test(line)) {
    const subjects = name.split(test).map(s => s.replace(/^用|(?:效果|边界)$/gu, '').trim()).filter(Boolean);
    return subjects.length > 0 && subjects.every(s => s.length >= 2 && line.includes(s));
  }
  return /^(?:add|implement|test|verify|fix) /u.test(name) && line.includes(name.slice(name.indexOf(' ') + 1));
}

function checklist(message) {
  const rows = new Map();
  for (const match of message.text.matchAll(/^[ \t]*\[([ xX])\][ \t]*([^\r\n]+)$/gmu)) {
    const text = match[2].replace(/\s+/gu,' ').trim();
    if (text) rows.set(key(text), { text, state:match[1] === ' ' ? 'pending' : 'done', at:match.index });
  }
  for (const text of message.parts?.next ?? []) {
    // replyParts may have shortened a line already present in the checklist.
    const prefix = text.replace(/…$/u, '');
    if (!key(text) || rows.has(key(text)) || (prefix !== text && [...rows.keys()].some(k => k.startsWith(key(prefix))))) continue;
    rows.set(key(text), { text, state:'pending', at:message.text.indexOf(prefix) });
  }
  return [...rows.values()].sort((a,b) => a.at - b.at).map(({text, state}) => ({ text, state, carried:false }));
}

function update(tasks, text, working, freshList = false) {
  for (const sentence of text.split(/(?<=[。！？])|(?<=[.!?])\s+|\n/u)) {
    const line = key(sentence);
    if (!line) continue;
    if (!freshList && (closed.test(line) || (tasks.length === 1 && /^(?:已完成了?|完成了|done)$/iu.test(line)))) {
      for (const task of tasks) task.state = 'done';
    } else if (!freshList && cancelled.test(line)) {
      tasks = tasks.filter(task => !mentions(line, task));
    } else if (!unresolved.test(sentence)) {
      for (const clause of line.split(/[,;]/u)) {
        const state = inProgress.test(clause) ? (working ? 'working' : 'pending') : !freshList && done.test(clause) ? 'done' : null;
        if (!state) continue;
        for (const task of tasks) {
          if (task.state !== 'done' && mentions(clause, task)) task.state = state;
        }
      }
    }
  }
  return tasks;
}

export function trackTasks(turns, status) {
  let tasks = [];
  let tasksTruncated = false;
  function replace(list) {
    tasksTruncated = list.length > maxTasks;
    if (tasksTruncated) list.sort((a,b) => Number(a.state === 'done') - Number(b.state === 'done'));
    tasks = list.slice(0, maxTasks);
  }
  for (const turn of turns) {
    if (turn.goalChanged || tasks.every(t => t.state === 'done')) tasks = [];
    for (const task of tasks) task.carried = true;
    for (const request of turn.requests) {
      const list = checklist(request);
      if (list.length) replace(list);
      else if (tasks.length) {
        const line = key(request.text);
        if (cancelled.test(line)) {
          const keep = tasks.filter(t => !mentions(line, t));
          tasks = keep.length === tasks.length ? [] : keep;
        } else if (/^(?:我(?:这边|自己)?|这边)?已/u.test(line) || closed.test(line)) {
          tasks = update(tasks, request.text, false);
        } else if (!continuation.test(line) && !tasks.some(t => mentions(line, t))) tasks = [];
      }
    }
    for (const reply of turn.replies) {
      const list = checklist(reply);
      const working = turn === turns.at(-1) && status === 'working';
      // A new plan supersedes the old one. A lone checkmark can also just
      // acknowledge one entry of the previous list.
      if (list.length && (list.some(t => t.state === 'pending') || !tasks.length)) {
        replace(list);
        // The report accompanying an unchecked box can mark it in progress;
        // a claim earlier in that report cannot override the open checkbox.
        if (working) update(tasks, reply.parts?.result || '', working, true);
      } else if (list.length) {
        for (const item of list) {
          const task = tasks.find(t => key(t.text) === key(item.text));
          if (task) task.state = 'done';
        }
      } else if (tasks.length) {
        tasks = update(tasks, reply.text, working);
      }
    }
  }
  if (tasks.length === 1 && tasks[0].state === 'done') tasks = [];
  for (const task of tasks) {
    const chars = Array.from(task.text);
    if (chars.length > 86) task.text = chars.slice(0,85).join('') + '…';
  }
  const next = tasks.filter(t => t.state !== 'done').map(t => t.text);
  return { next, tasks, ...(tasks.length && tasksTruncated ? {tasksTruncated:true} : {}) };
}
