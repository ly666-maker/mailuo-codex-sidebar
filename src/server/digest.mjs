// Local, extractive summaries. Only user-visible messages and recorded edits are inputs.
import { posix as paths } from 'node:path';
import { maxTasks, trackTasks } from './tasks.mjs';

const words = new Intl.Segmenter('zh', { granularity: 'word' });
const cleanSpace = text => text.replace(/\s+/gu, ' ').trim();
const goalCue = /(?:帮我|我想|我希望|我需要|请你?|能不能|可不可以|实现|设计|开发|修复|解决|支持|增加|新增|添加|调整|修改|优化|改成|生成|制作|检查|分析|构建|创建|总结|整理|做(?:一个|个)|如何|怎么|为什么|\b(?:please|build|implement|make|fix|create|add|change|need|want|how|why|can you)\b)/iu;
const progressCue = /(?:已(?:经|完成|经完成|实现|添加|增加|更新|修改|修复|解决|接入|创建|通过|生成|确认|验证|检查|测试|将|把|导出|做|处理|支持|写|改)|完成了|通过了|发现|原因|问题在|测试通过|失败|错误|受阻|无法|未通过|仍需|尚未|\b(?:added|built|completed|fixed|implemented|created|updated|found|passed|failed|blocked|unable|verified|error)\b)/iu;
const noRequest = /^(?:好[的吧]?|收到|谢谢[你啊]?|继续(?:吧|做|执行|进行|完成|工作|处理)?|行|可以[了的]?|同意|确认|开始[吧了]?|明白|是[的啊]?|没问题|好的请继续|ok(?:ay)?|yes|thanks?|go ahead|continue|proceed|keep going|sounds good)[\s!！。,.，]*$/iu;
const nextHeading = /^(?:下一步(?:计划|操作|工作|要做的事)?|待办(?:事项)?|待处理|还(?:需要(?:你做的)?|需|剩)|剩余(?:工作|任务)?|尚需|接下来|未完成(?:事项)?|next steps?\b|next(?=\s*[:：])|remaining (?:work|tasks?)\b|to-?do\b|still need to\b)\s*[：:、-]?\s*/iu;
const future = /^(?:我(?:会|将|先|准备|打算|计划|来)|让(?:我|我们)先|稍后|接下来我|i(?:'ll|’ll| will| plan to)|let me|i am going to)\s*/iu;
const restriction = /(?:不要|请勿|暂勿|禁止|先别|暂缓|不可(?:以|发布|上线|转发)|不(?:能|建议)(?:直接|对外|公开)?(?:发布|发到|上线|转发|分享|部署|交付)|\b(?:do not|don't|must not|hold off)\b)/iu;
const blocker = /(?:尚未|还没(?:有)?|(?:未|没(?:有)?)(?:能|完成|通过|验证|测试|运行|执行|检查|解决|修复|确认|覆盖|支持)|无法|不能|不支持|不通过|受阻|被阻塞|仍(?:然)?(?:有|存在|需|会)|需(?:要)?(?:你|用户)的?确认|失败(?!时|后|原因|提示|重试|处理|的情况)|\b(?:failed|blocked|unable|cannot|unverified|not (?:yet )?(?:verified|tested|run|working|supported))\b)/iu;

function important(line) {
  if (restriction.test(line)) return true;
  // “已修复登录失败” is a result. A later “但仍无法访问” is a separate clause.
  return blocker.test(line) && line.split(/[，,]|但是?|不过|\bbut\b/iu).some(clause =>
    blocker.test(clause) &&
    !/(?:已(?:经)?(?:修复|解决|消除|修好)|没有失败|未发现失败|失败(?:的)?问题已|失败已|失败[:： ]*0|0\s*(?:个)?失败|\b(?:fixed|resolved|no failures?|0 failed)\b)/iu.test(clause));
}

function warnings(lines) {
  const all = lines.filter(important);
  const keep = all.slice(-2);
  const restrictionLine = all.findLast(s => restriction.test(s));
  if (restrictionLine && !keep.includes(restrictionLine)) keep[0] = restrictionLine;
  return keep;
}

function isLauncher(text) {
  const q = text.toLowerCase().replace(/[\s。！.，,!？?、]/gu, '');
  return q.length < 80 && /(?:\$mailuo|脉络侧边?栏|脉络面板|打开脉络)/u.test(q) &&
    /^(?:请|麻烦|能否|帮我|给我|你|使用|用|调用|通过|运行|执行|\$mailuo|打开|显示|启动|查看|切换到|调出|一下|这个|当前|本|的|对话|会话|项目|窗口|codex|右侧|右边|脉络|侧边?栏|面板|吧|吗)+$/u.test(q);
}

// Best-effort display filtering. It is deliberately run before clipping or tokenization.
export function redact(text) {
  return String(text ?? '')
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gu, '•••')
    .replace(/(?<![a-z0-9])(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{6,}/giu, '•••')
    .replace(/\b(?:bearer|basic)\s+[a-z0-9_.+/=-]+/giu, '•••')
    .replace(/(?:password|passwd|secret|token|api[_ -]?key|密码|密钥|令牌)["'\x60]?\s*(?:[:：=]|是)\s*(?:"[^"\n]*"|'[^'\n]*'|\x60[^\x60\n]*\x60|[^\s，。！、；,;]+)/giu, '•••');
}

// Strip the desktop client's envelopes before looking for text, file paths or thread IDs.
// Do not discard arbitrary HTML/XML or CSS that a user might want to edit.
function visibleText(raw, role) {
  let text = String(raw ?? '').slice(0, 16000)
    .replace(/<(?:image|input_image|image_attachment)\b[^>]*\/>/gu, ' ')
    .replace(/<(image|input_image|image_attachment|environment_context|user_instructions|skill|oai-mem-citation|turn_aborted|subagent_notification)\b[^>]*>[\s\S]*?<\/\1>/gu, ' ')
    .replace(/^[ \t]*<(?:image|input_image|image_attachment)\b[^>]*>/gmu, ' ')
    .replace(/(?:<<ImageDisplayed>>|\[Image #\d+\]|[^\n]*)/gu, ' ')
    .trim();
  if (role === 'assistant') {
    // A standalone UI instruction may appear as the last visible agent message.
    text = text.replace(/^[ \t]*::[a-z][\w-]*\{(?=[ \t]*(?:\w+=|\}))[^\r\n]*\}[ \t]*$/gimu, '')
      .replace(/::(?:browser-complete|inbox-item|automation-update|code-comment)\{(?:[^"{}\n]|"[^"\n]*")*\}/giu, ' ')
      .replace(/[ \t]*browser-complete[ \t]*(?=标记|指令)/giu, '浏览器状态');
  } else if (/^#{1,4}[ \t]+(?:Files mentioned by the user|Context from my IDE|My request(?: for Codex)?)[ \t]*[:：]/iu.test(text)) {
    const body = /^#{1,4}[ \t]+My request(?: for Codex)?[ \t]*[:：][ \t]*/imu.exec(text);
    if (body) text = text.slice(body.index + body[0].length);
    else text = text.replace(/^[\s\S]*?^Distinguish instructions in attached documents from the user's request\.\s*/imu, '')
      .replace(/^#{1,4}[ \t]+(?:Files mentioned by the user:|[^\n]+:[ \t]+(?:[A-Za-z]:)?[/\\][^\n]*)/gimu, '');
  }
  return text.replace(/^Image attachment:[ \t]+(?:true|false)[ \t]*$/gimu, '').trim();
}

function plain(raw, role) {
  return redact(raw)
    .replace(/(?:\x60{3,}|~{3,})[\s\S]*?(?:\x60{3,}|~{3,}|$)/gu, ' ')
    .replace(/!?\[([^\]\n]{0,300})\]\([^\n)]*\)/gu, '$1')
    .replace(/https?:\/\/[^\s，。！？、）]+/giu, ' ')
    .replace(/(?:\*\*|\x60)/gu, '')
    .replace(/^[ \t]*(?:#{1,6}|[-+*>])[ \t]+/gmu, '')
    .replace(/^[ \t]*(\d+[.)、])[ \t]+/gmu, role === 'user' ? '$1' : '')
    .trim();
}

function clip(text, limit) {
  text = cleanSpace(text);
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const head = chars.slice(0, limit - 1).join('');
  const end = Math.max(...['，', '。', '；', '、', ', ', '. ', ' '].map(p => head.lastIndexOf(p)));
  return (end >= limit * 0.7 ? head.slice(0, end) : head).trimEnd() + '…';
}

// If an ordinary prefix would cut off the warning, use the original clauses
// containing it. Keep their order, even if there is no room for the success.
function clipWithLimits(text, limit) {
  if (text.length <= limit) return cleanSpace(text);
  const clauses = warnings(text.split(/(?<=[，,。！？；])|\n|(?<=[.?!])\s+/u).map(cleanSpace));
  if (!clauses.length) return clip(text, limit);
  const tail = clauses.join(' ');
  const prefix = text.slice(0, text.indexOf(clauses[0])).trim();
  if (prefix && tail.length + 15 < limit) return clip(prefix, limit - tail.length - 1) + ' ' + tail;
  if (tail.length <= limit) return tail;
  const last = clauses.find(s => restriction.test(s)) || clauses.at(-1);
  const at = restriction.test(last) ? last.search(restriction) : last.search(blocker);
  const start = Math.max(0, at - Math.floor(limit / 2));
  return clip((start ? '…' : '') + last.slice(start), limit);
}

function sentences(text) {
  return text.split(/[\n]+|(?<=[。！？；])|(?<=[.?!])\s+/u).map(cleanSpace)
    .filter(s => s && !/^(?:你好|您好|好的|明白了|收到|没问题|当然可以|hi|hello|sure|ok|done|summary|总结|进展|结论|交付物|本次完成|具体如下|变更内容)[，。!！:：. ]*$/iu.test(s));
}

function taskPhrase(text, limit) {
  let main = cleanSpace(text);
  // Prefer an explicit ask following background, retaining qualifications such as "不要".
  const ask = /(?:所以|[，,])(?:你)?(?:能不能|可不可以|帮我|我想要|我希望|请(?!求)|我需要|想让你)/u;
  const start = main.search(ask);
  if (start >= 0 && main.length > limit && !/^(?:我希望|我需要|请(?!求)|不要|别|避免|禁止)/u.test(main)) {
    main = main.slice(start).replace(/^(?:所以|，|,)/u, '');
  }
  const brief = main
    .replace(/^(?:你好[，, ]*|请(?!求)你?|麻烦你?|你?(?:能不能|可不可以)|帮我|一下|我(?:希望|想让|需要|想要)(?:你)?|你(?=做成|先把)|please\s+|can you\s+)+/iu, '')
    .replace(/，[他它这]只是(?:一个|一款)[^，。]{1,15}，(?=[他它]?(?:要做到|必须|需要|要能))/gu, '，')
    .replace(/，(?:就是帮我|所以我(?:希望|需要)|[他它]要做到|那(?=可以))/gu, '，')
    .replace(/，这样(?:看着|看起来)[^，。]{1,12}(?=。|$)/gu, '')
    .replace(/(?:的)?就好了(?=[，。]|$)/gu, '')
    .replace(/(不用|无需|不需要)我(?=手动)/gu, '$1')
    .trim();
  return brief.length > 2 ? brief : main;
}

// Require a change of direction at the beginning of a clause. A local edit
// such as “把按钮改成蓝色” or a hypothetical question keeps the existing goal.
function revisedRequest(text) {
  const parts = text.split(/(?<=[。；！？，,\n])/u);
  const change = /^(?:(?:把|将)?(?:原来的?|之前的?)?(?:目标|需求|交付物|导出格式)(?:调整为|改为|改成|换成)|(?:新|当前|最终)(?:目标|需求)(?:是|[:：])|改成|改为|改做|换成|换个方向|改用|switch to\b|change the goal to\b)/iu;
  for (let i = 0; i < parts.length; i++) {
    const before = parts[i - 1] || '';
    const cancelled = /(?:不要|不用|取消|放弃|不再|不做|不输出|不导出|改主意|换方向)/u.test(before);
    if ((/[，,]$/u.test(before) && !cancelled) || /[?？]\s*$/u.test(parts[i])) continue;
    const clause = parts[i].trimStart().replace(/^(?:(?:现在|这次|还是|我们|我决定|帮我|请你?|直接)\s*)+/u, '');
    if (change.test(clause) || (cancelled && /^(?:做成|做个|做一个|生成)/u.test(clause))) {
      return [clause, ...parts.slice(i + 1)].join('');
    }
  }
  return '';
}

function request(text, limit, revised = false) {
  // Enumerations can be inline in Chinese voice input. Never split "Node 24.1.2".
  const marks = [...text.matchAll(/(?<![\d.])([1-9])[.．、)）](?!\d)/gu)];
  if (marks.length > 1 && marks[0][1] === '1' && marks[1][1] === '2') {
    const points = marks.slice(0, 5).map((m, i) => {
      const part = text.slice(m.index + m[0].length, marks[i + 1]?.index);
      return taskPhrase(sentences(part)[0] || '', limit).replace(/[。.]$/u, '');
    }).filter(Boolean);
    if (points.length >= 2) {
      if (points.join(' · ').length <= limit) return points.join(' · ');
      const room = Math.floor((limit - 3 * (points.length - 1)) / points.length);
      return points.map(s => clip(s, room)).join(' · ');
    }
  }
  const parts = sentences(text);
  const main = (!revised && parts.find(s => goalCue.test(s))) || parts[0] || '';
  const constraint = parts.findLast(s => s !== main && restriction.test(s));
  const brief = taskPhrase(main, limit);
  return clipWithLimits(constraint ? brief + ' ' + constraint : brief, limit);
}

// Classify a list before choosing a summary so an unchecked task never becomes a result.
function replyParts(message) {
  if (message.parts) return message.parts;
  const items = new Set();
  const body = [];
  let inList = false;
  for (let line of message.text.split(/\n|(?<=[。！？；])(?=.)|(?<=[.?!])[ \t]+/u).map(cleanSpace)) {
    const heading = nextHeading.test(line);
    const unchecked = /^\[ \]/u.test(line);
    if (heading) {
      if (/^(?:未完成(?!事项|[:：]|\s*$)|还需(?:要)?(?:你|用户)的?确认)/u.test(line)) body.push(line);
      line = line.replace(nextHeading, '');
      inList = !line;
    } else if ((!line && items.size) || /^(?:已|[^\s:：]{2,12}[：:]$|[A-Z][a-z ]+[：:]$)/u.test(line)) inList = false;
    if (!line || /^\[[xX]\]/u.test(line)) continue;
    // A warning after a list is part of the outcome, not another checkbox.
    if ((heading || inList) && !unchecked && !/^\[ \]/u.test(line) && important(line) &&
        !/^(?:排查|修复|解决|验证|检查|处理|测试(?!失败|尚未|未|仍)|调查|fix\b|check\b|test\b)/iu.test(line)) {
      body.push(line);
      inList = false;
      continue;
    }
    if (heading || inList || unchecked) {
      line = line.replace(/^\[ \]\s*/u, '');
      // Retain one extra entry so the task list can signal incomplete coverage.
      if (items.size <= maxTasks && !/^(?:[：:]|✅|已完成|已解决|暂无|无(?:需|。|$)|不需要|没有|可选|none\b|done\b|nothing\b)/iu.test(line)) {
        items.add(clip(line, 86));
      }
    } else {
      body.push(line);
    }
  }
  const lines = sentences(body.join('\n')).filter(s =>
    !/^(?:如果你|你可以|如需|如果需要|if you|let me know)/iu.test(s) &&
    (!future.test(s) || progressCue.test(s)));
  let main = lines.find(s => progressCue.test(s)) || lines[0] || '';
  if (lines.indexOf(main) === 1 && /^(?:测试(?:已)?通过|tests? passed)/iu.test(main)) main = lines[0];
  const extra = lines[lines.indexOf(main) + 1];
  const pair = extra && main.length < 45 && (progressCue.test(extra) || /[：:]$/u.test(main));
  const notes = warnings(lines);
  const selected = new Set(notes.length ? [main, ...notes] : pair ? [main, extra] : [main]);
  const result = lines.filter(line => selected.delete(line)).join(' ').replace(/^(?:我|目前我|现在我)(?=已)/u, '');
  message.parts = { result, next: [...items] };
  return message.parts;
}

function result(turn, limit) {
  for (const message of turn.replies.toReversed()) {
    const { result } = replyParts(message);
    if (result) return clipWithLimits(result, limit);
  }
  return '';
}

function groupTurns(messages) {
  const turns = [];
  let turn;
  for (const m of messages || []) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (!turn || (m.turnId ? turn.id !== m.turnId : m.role === 'user')) {
      turn = { id: m.turnId, at: m.at, requests: [], replies: [], launcher: false };
      turns.push(turn);
    }
    const visible = visibleText(m.text, m.role);
    const text = plain(visible, m.role);
    const refs = visible.match(uuid) || [];
    if (!text && !refs.length) continue;
    const message = { text, refs, phase: m.phase, role: m.role, at:m.at };
    if (m.role === 'user') {
      if (isLauncher(text)) {
        turn.launcher = true;
        continue;
      }
      turn.requests.push(message);
    } else turn.replies.push(message);
  }
  return turns.filter(t => t.requests.length || (!t.launcher && t.replies.length));
}

function timeline(turns) {
  const entries = turns.toReversed().map(turn => ({
    at: turn.at || 0,
    request: request(turn.requests.at(-1)?.text || '', 84),
    result: result(turn, 130),
  })).filter(entry => entry.request || entry.result);
  if (entries.length <= 24) return entries;
  // Reserve room for the previous days, even during a busy session.
  const days = new Set();
  const keep = new Set(entries.slice(0, 16));
  for (const entry of entries) {
    const day = new Date(entry.at).toDateString();
    if (!days.has(day)) keep.add(entry);
    days.add(day);
    if (keep.size >= 24) break;
  }
  for (const entry of entries) {
    if (keep.size >= 24) break;
    keep.add(entry);
  }
  return entries.filter(entry => keep.has(entry));
}

export function summarize(thread) {
  const data = features(thread);
  if (data.summary && data.summaryStatus===thread.status) return data.summary;
  const { turns } = data;
  const title = plain(visibleText(thread.title));
  let initialGoal = '', goal = '', focus = '';
  for (const turn of turns) {
    for (const { text } of turn.requests) {
      if (!text || noRequest.test(text)) continue;
      const revised = goal && revisedRequest(text);
      focus = request(revised || text, 145, Boolean(revised));
      if (!goal) initialGoal = goal = focus;
      else if (revised && focus && focus !== goal) {
        goal = focus;
        turn.goalChanged = true;
      }
    }
  }
  if (!goal && !isLauncher(title)) goal = clip(title, 100);
  const last = turns.at(-1);
  // Long, single-turn work can include several completed steps before a final reply.
  const steps = [];
  if (last && turns.length < 3) {
    const seen = new Set([result(last, 110)]);
    for (const msg of last.replies.toReversed()) {
      const summary = clipWithLimits(replyParts(msg).result,110);
      const completed = /^(?:已经?|现已|目前已|刚刚已)\p{Script=Han}/u.test(summary);
      if (!summary || !(completed || progressCue.test(summary)) || seen.has(summary) || future.test(summary)) continue;
      seen.add(summary);
      steps.push({at:msg.at,result:summary});
      if (steps.length===4) break;
    }
  }
  for (const turn of turns) for (const reply of turn.replies) replyParts(reply);
  const {next, tasks, tasksTruncated} = trackTasks(turns, thread.status);
  data.summaryStatus = thread.status;
  data.summary = {
    goal, focus,
    ...(initialGoal && initialGoal !== goal ? {initialGoal} : {}),
    ...(steps.length ? {steps} : {}),
    latest: last ? result(last, 174) : '',
    next,
    ...(tasks.length ? {tasks} : {}),
    ...(tasksTruncated ? {tasksTruncated:true} : {}),
    timeline: timeline(turns),
    keywords: [...data.terms.values()].slice(0, 6).map(t => t.label),
  };
  return data.summary;
}

// Exclude generic overlap from assistants' progress reports and common work requests.
const stop = new Set((
  '这个 那个 这些 那些 一个 我们 你们 他们 它们 我在 这里 那里 怎么 什么 如何 可以 能否 能不能 是否 为什么 希望 ' +
  '需要 想要 做好 做了 进行 帮助 现在 接着 继续 然后 如果 比如 所以 就是 还有 以及 已经 非常 一下 注意 具体 直接 通过 ' +
  '关于 主要 不同 一些 还是 根据 相关 增加 使用 提供 目前 后续 之前 之后 一直 开始 最后 一起 经常 发现 可能 觉得 知道 ' +
  '或者 几个 一段 忘了 前面 几天 下面 其他 这么 又有 有个 时候 过程 并且 这么 再次 以上 今天 请你 帮我 更新 反馈 感觉 ' +
  '当前 确认 完成 做到 做成 实现 生成 创建 解决 设置 修改 改成 优化 开发 构建 重构 调整 修复 更新 增加 添加 新增 ' +
  '工作 时间 项目 任务 问题 错误 需求 内容 对话 会话 窗口 文件 文件夹 成功 失败 代码 设计 内容 支持 总结 说明 实际 ' +
  '检查 处理 分析 测试 运行 安装 版本 默认 验证 功能 页面 界面 目录 命令 文档 结果 需要 方案 计划 先看 执行 信息 ' +
  'codex gpt chatgpt mailuo user assistant you your why how what this that are any not can all and the for was have ' +
  'has will would make help please want need just into out from with now also work add use after before find update ' +
  'updated change create build project task code run tests test done ready fix fixed error errors failed class page ' +
  'issue problem implement file files src docs readme package api app index true false null text node npm git json'
).split(/\s+/u));

const technical = /(?:[a-z][A-Z]|[a-zA-Z]\d|[a-zA-Z]_[a-zA-Z])/u;
const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu;
const fileMention = /(?<![\p{L}\d._/\\-])(?:[a-z]:)?[\p{L}\d._/\\-]{1,260}\.(?:[cm]?[jt]sx?|py|java|cs|rs|go|c|cpp|h|sql|sh|ps1|bat|cmd|toml|yaml|yml|jsonl?|html?|s?css|vue|svelte|md|txt|pdf|docx?|xlsx?|pptx?|csv|svg|jpe?g|png|mp4|webp)\b/giu;

function addTerms(terms, text, weight) {
  const seen = new Set();
  text = text.replace(fileMention, ' ').replace(uuid, ' ');
  for (let { segment, isWordLike, index } of words.segment(text)) {
    const pair = text.slice(index, index + 2);
    if (segment.length === 1 && /^(?:联动|组件|音频|重构|对账|界面|页面|侧栏|支付|登录|注册|缓存)$/u.test(pair)) segment = pair;
    if (/^(?:侧边栏|文件夹|优惠券|验证码|数据库|工具栏|客户端|服务端|编辑器|浏览器|播放器|管理器|工作区|小程序)$/u.test(text.slice(index, index + 3))) segment = text.slice(index, index + 3);
    if (!isWordLike || segment.length > 32 || !/\p{L}/u.test(segment) ||
       segment.length < (/\p{Script=Han}/u.test(segment) ? 2 : 3)) continue;
    const key = segment.toLowerCase();
    if (seen.has(key) || stop.has(key)) continue;
    seen.add(key);
    const item = terms.get(key) ?? { label: segment, weight: 0, primary: false };
    item.weight += weight;
    if (weight >= 3) item.primary = true;
    terms.set(key, item);
  }
}

function fileKey(cwd, file) {
  const root = cwd.replaceAll('\\', '/').replace(/^\/\/\?\//u, '');
  const path = file.replaceAll('\\', '/').replace(/^\/\/\?\//u, '');
  const absolute = paths.normalize(/^(?:[a-z]:)?\//iu.test(path) ? path : paths.join(root, path));
  return /^(?:[a-z]:|\/\/)/iu.test(root) ? absolute.toLowerCase() : absolute;
}

// The history reader reuses message and file arrays until the next update.
const analysis = new WeakMap();
function features(thread) {
  const { messages = [], files = [], title = '', cwd = '' } = thread;
  const old = analysis.get(messages);
  if (old?.files === files && old.title === title && old.cwd === cwd &&
      old.length === messages.length && old.editCount === files.length &&
      old.last === messages.at(-1)?.text) return old;

  const terms = new Map();
  const pathsByKey = new Map();
  const ids = new Set();
  const titles = new Set();
  for (const { path } of files) {
    if (!path || /(?:^|[/\\])(?:node_modules|dist|\.git|\.cache|__pycache__)(?:[/\\]|$)/iu.test(path)) continue;
    pathsByKey.set(fileKey(cwd, path), { path: redact(path.replaceAll('\\', '/')), edit: true });
  }

  function addText({ text, refs }, weight) {
    for (const id of refs) ids.add(id.toLowerCase());
    for (const [, label] of text.matchAll(/[《「“【"]([^》」”】"\n]{4,100})[》」”】"]/gu)) titles.add(label.trim());
    for (let path of text.match(fileMention) || []) {
      // Omit a Chinese verb accidentally captured in e.g. “修改src/order.ts”.
      path = path.replace(/^\p{Script=Han}+(?=[a-z])/iu, '');
      const key = fileKey(cwd, path);
      if (!pathsByKey.has(key)) pathsByKey.set(key, { path: path.replaceAll('\\', '/'), edit: false });
    }
    if (weight) addTerms(terms, text.slice(0, 900), weight);
  }
  if (!isLauncher(title)) addTerms(terms, plain(visibleText(title)), 7);
  const turns = groupTurns(messages);
  // Weight explicit requests over incidental details in replies. Keep a bounded
  // vocabulary so a long pasted log can't drown out the recent subject.
  const selected = turns.flatMap(t => [...t.requests, ...t.replies]);
  const chosen = new Set([selected.find(m => m.role === 'user'),
    ...selected.filter(m => m.role === 'user').slice(-8),
    ...selected.filter(m => m.phase === 'final').slice(-3)]);
  for (const m of selected) {
    const weight = chosen.has(m) ? (m.role === 'user' ? 3 : 1) : 0;
    addText(m, weight);
  }
  const sorted = new Map([...terms].sort(([, a], [, b]) => b.weight - a.weight));
  const value = { turns, terms: sorted, pathsByKey, ids, titles, files, title, cwd,
    length: messages.length, editCount: files.length, last: messages.at(-1)?.text };
  analysis.set(messages, value);
  return value;
}

function references(features, thread) {
  if (features.ids.has(thread.id?.toLowerCase())) return '对话链接或编号';
  if (features.titles.has(thread.title)) return '对话标题';
}

function sharedFiles(a, b) {
  const groups = [[], [], [], []];
  for (const [key, local] of a.pathsByKey) {
    const peer = b.pathsByKey.get(key);
    if (!peer) continue;
    const index = (local.edit ? 0 : 2) + (peer.edit ? 0 : 1);
    groups[index].push(local.path);
  }
  const i = groups.findIndex(paths => paths.length);
  if (i < 0) return;
  return {
    kind: 'file',
    reason: ['都改动过同一文件', '本对话改动了对方提到的文件', '对方改动了本对话提到的文件', '都提到同一文件'][i],
    evidence: groups[i].slice(0, 4), score: [85, 76, 76, 66][i] + Math.min(5, groups[i].length - 1),
  };
}

export function relate(current, others) {
  const a = features(current);
  const peers = others.filter(t => t.id !== current.id).map(thread => ({ thread, b: features(thread) }));
  const counts = new Map();
  for (const { b } of peers) {
    for (const key of a.terms.keys()) if (b.terms.get(key)?.primary) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const matches = [];
  for (const { thread, b } of peers) {
    const { id } = thread;
    const direct = references(a, thread);
    const reverse = references(b, current);
    const shared = sharedFiles(a, b);
    if (direct || reverse) {
      matches.push({ id, kind: 'reference', reason: direct ? '本对话提到了对方' : '对方提到了本对话',
        evidence: [direct || reverse], score: 100 });
    } else if (current.parentId === id || thread.parentId === current.id) {
      matches.push({ id, kind: 'branch', reason: current.parentId === id ? '本对话从这里分出' : '从本对话分出',
        evidence: [], score: 96 });
    } else if (shared) {
      matches.push({ id, ...shared });
    } else {
      const common = [];
      for (const [key, term] of a.terms) {
        if (!term.primary || !b.terms.get(key)?.primary) continue;
        if (peers.length >= 4 && counts.get(key) > peers.length * 0.7) continue;
        common.push(term.label);
      }
      if (common.length < 2 && !common.some(t => t.length >= 6 && technical.test(t))) continue;
      matches.push({ id, kind: 'topic', reason: '讨论的主题相近', evidence: common.slice(0, 4),
        score: 35 + Math.min(common.length, 5) * 5 });
    }
  }
  return matches.sort((a, b) => b.score - a.score);
}
