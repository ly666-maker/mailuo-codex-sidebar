const $ = selector => document.querySelector(selector);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const statuses = {working:'进行中', done:'本轮结束', failed:'本轮出错', stopped:'已中断', unknown:''};
const glyphs = {
  back:'M20 12H4m7-7-7 7 7 7',
  pin:'M9 4h6m-5 0v6l-4 5h12l-4-5V4m-2 11v6',
  follow:'M4 10a8 8 0 1 1 2 8M4 4v6h6',
  open:'M6 18 18 6M6 6h12v12',
  copy:'M9 9h11v12H9zM5 16H4V3h11v2',
  done:'m5 12 4 4L19 6'
};
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${glyphs[name]}"/></svg>`;
function when(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date(), yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = d.toDateString() === now.toDateString() ? '今天' :
    d.toDateString() === yesterday.toDateString() ? '昨天' :
    (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '/') + (d.getMonth()+1) + '月' + d.getDate() + '日';
  return day + ' ' + d.toTimeString().slice(0,5);
}
const stamp = t => [statuses[t.status], when(t.updatedAt)].filter(Boolean).join(' · ');
const section = (name,html,count='') => html ? `<section><h2>${name}${count!==''?`<small>${count}</small>`:''}</h2>${html}</section>` : '';
const lines = text => text.includes(' · ') ?
  `<ul>${text.split(' · ').map(s=>`<li>${esc(s)}</li>`).join('')}</ul>` : `<p>${esc(text)}</p>`;

function fold(items, label, render, limit=3) {
  const more = items.length - limit;
  const first = render(items.slice(0,limit));
  if (more<=0) return first;
  return first + `<details><summary><span>展开其余 ${more} ${label}</span><span>收起</span></summary>${render(items.slice(limit))}</details>`;
}
function progress(t) {
  const text = t.digest.latest || (t.status==='working' ? '正在处理本轮需求，收到进展后会自动更新。' :
    t.source==='none' ? '本机没有可读取的对话正文。' : '本轮暂无可提取的结果。');
  return `<section class="lead"><div class="line"><h2>最新进展</h2><time>${stamp(t)}</time></div><p>${esc(text)}</p></section>`;
}
function tasks(d) {
  const list = d.tasks || d.next.map(text=>({text,state:'pending'}));
  if (!list.length) return '';
  const done = list.filter(item=>item.state==='done').length;
  const labels = {pending:'待办', done:'已完成', working:'进行中'};
  const items = rows=>rows.length?`<ul class="checklist">${rows.map(item=>`<li class="${item.state}">
    <span class="marker" role="img" aria-label="${labels[item.state]}">${item.state==='done'?icon('done'):''}</span>
    <span>${esc(item.text)}${item.state==='working'?'<small>进行中</small>':item.carried && item.state!=='done'?'<small>此前待办</small>':''}</span>
  </li>`).join('')}</ul>`:'';
  const count=d.tasksTruncated?'仅列部分事项':list.length>1?done+' / '+list.length:'';
  // Keep the active step visible above a long list of earlier completions.
  const order={working:0,pending:1,done:2};
  const visible=list.length>4 ? list.toSorted((a,b)=>order[a.state]-order[b.state]) : list;
  return section(list.length>1?'任务进度':'待办',fold(visible,'项任务',items,4),count);
}
function goal(t) {
  const {goal,initialGoal} = t.digest;
  const old = initialGoal ? `<details><summary>最初目标</summary>${lines(initialGoal)}</details>` : '';
  return section(initialGoal?'当前目标':'对话目标',(goal && (goal!==t.title || initialGoal)?lines(goal):'') + old);
}
function pathButton(path) {
  return `<button class="path" title="复制路径" aria-label="复制路径 ${esc(path)}"><code>${esc(path)}</code>${icon('copy')}</button>`;
}
function peer(p) {
  const h=p.hint;
  const evidence=h?.evidence.map(v=>h.kind==='file'?pathButton(v):`<code>${esc(v)}</code>`).join('');
  return `<article>
    <div class="line">
      <h3><button class="preview" data-id="${esc(p.id)}" title="在侧栏中查看并固定，可返回当前位置">${esc(p.title)}</button></h3>
      <a href="codex://threads/${encodeURIComponent(p.id)}" data-thread="${esc(p.id)}" title="在 Codex 中打开原对话" aria-label="在 Codex 中打开 ${esc(p.title)}">${icon('open')}</a>
    </div>
    <time>${stamp(p)}</time>
    ${h ? `<div class="evidence">${h.kind==='topic'?'可能相关 · ':''}${esc(h.reason)} ${evidence}</div>` : ''}
    ${p.summary && p.summary!==p.title ? `<p>${esc(p.summary)}</p>`:''}
  </article>`;
}
function historyList(d) {
  const entries = [...(d.steps || []), ...d.timeline.slice(1)];
  return section('此前进展',fold(entries,'条进展',list=>list.length?`<ol>${list.map(e=>`<li>
    <time>${when(e.at)}</time>
    ${e.request ? `<h3>${esc(e.request)}</h3>`:''}
    ${e.result ? `<p>${esc(e.result)}</p>`:''}
  </li>`).join('')}</ol>`:''));
}
function files(t) {
  const verbs = {add:'新增',update:'修改',delete:'删除',move:'移动'};
  if (!t.fileCount) return '';
  return section('最近变更',fold(t.files,'个文件',list=>list.map(f=>
    `<div class="file"><small>${verbs[f.action]||'变更'}</small>${pathButton(f.path)}</div>`).join('')),
    t.fileCount>t.files.length?`最近 ${t.files.length} / ${t.fileCount}`:t.fileCount);
}

// Each region owns its markup. Unchanged text nodes, open lists and keyboard focus survive polling.
const previous=new Map();
const deferred=new Map();
function update(selector, html, reset=false) {
  const el=$(selector);
  deferred.delete(selector);
  if (!reset && previous.get(selector)===html) return;
  const selection=window.getSelection();
  if (!reset && selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(el)) {
    deferred.set(selector,html);
    return;
  }
  const open=!reset && el.querySelector('details[open]');
  const focus=el.contains(document.activeElement) && !reset ? document.activeElement : null;
  el.innerHTML=html;
  if (open) el.querySelector('details')?.setAttribute('open','');
  if (focus) {
    const target=[...el.querySelectorAll('summary,button,a')].find(e=>e.isEqualNode(focus));
    target?.focus({preventScroll:true});
  }
  previous.set(selector,html);
}
document.addEventListener('selectionchange',()=>{
  if (window.getSelection()?.isCollapsed) {
    for (const [selector,html] of [...deferred]) update(selector,html);
  }
});

let current, session, id, pin, fallback, etag, timer, busy=false, queued=false;
// Preview history belongs to this panel only. Keep reading positions, not message text.
let trail=[], views=[];
const threadId=value=>typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
window.history.scrollRestoration='manual';
function snapshot(anchor=document.activeElement) {
  const isPeer=anchor?.matches('.preview,article a[data-thread]');
  return {
    id:current.id, pinned:!!pin, y:window.scrollY,
    open:[...document.querySelectorAll('main details[open]')].map(el=>el.closest('div[id]')?.id),
    anchor:isPeer ? anchor.dataset.id || anchor.dataset.thread : undefined,
    original:isPeer && anchor.tagName==='A',
    top:isPeer ? anchor.getBoundingClientRect().top : undefined
  };
}
function remember(view) {
  views=[view,...views.filter(v=>v.id!==view.id)].slice(0,20);
}
function restore(view,focus) {
  for (const key of view.open || []) document.getElementById(key)?.querySelector('details')?.setAttribute('open','');
  const anchor=threadId(view.anchor) && $(view.original ? 'article a[data-thread="'+view.anchor+'"]' : '.preview[data-id="'+view.anchor+'"]');
  let y=view.y || 0;
  if (anchor) {
    anchor.closest('details')?.setAttribute('open','');
    y=window.scrollY+anchor.getBoundingClientRect().top-view.top;
    if (focus) anchor.focus({preventScroll:true});
  }
  window.scrollTo(0,y);
}
function navigation(peers,back) {
  // A moved/archived thread must not survive as a stale local destination.
  const visible=new Map(peers.map(p=>[p.id,p]));
  trail=trail.filter(v=>v.id===current.id || visible.has(v.id));
  while (trail.at(-1)?.id===current.id) trail.pop();
  const previous=visible.get(trail.at(-1)?.id);
  let html='';
  if (previous) {
    html=`<button id="back" title="返回 ${esc(previous.title)}">${icon('back')}返回 <span>${esc(previous.title)}</span></button>`;
  } else if (!pin && threadId(back?.id) && back.id!==current.id) {
    const name=[back.project,back.title].filter(Boolean).join(' / ');
    html=`<a id="back" href="codex://threads/${back.id}" data-thread="${back.id}" title="在 Codex 中返回 ${esc(name)}">${icon('back')}返回上一对话${icon('open')}</a>`;
  }
  update('#navigation',html);
  $('#navigation').hidden=!html;
}
function render({current:t,connections:peers,back},intent) {
  const changed=current?.id!==t.id;
  current=t;
  const d=t.digest;
  const put=(key,html)=>update(key,html,changed);
  put('#heading',`<h1 tabindex="-1">${esc(t.title)}</h1>`);
  put('#progress',progress(t));
  put('#tasks',tasks(d));
  const focus=d.focus && d.focus!==d.goal && d.focus!==t.title;
  put('#focus',focus?section('本轮需求',lines(d.focus)):'');
  put('#goal',goal(t));
  put('#history',historyList(d));
  put('#files',files(t));
  const matches=peers.filter(p=>p.hint), others=peers.filter(p=>!p.hint);
  const cards=list=>list.map(peer).join('');
  const none=peers.length?'暂未发现共同文件、引用或明确的主题线索。':'这个项目目前只有本对话。';
  put('#matches',section('项目关联',matches.length?fold(matches,'条关联',cards):`<p class="muted">${none}</p>`,matches.length||''));
  put('#others',section('同项目的其他对话',fold(others,'条对话',cards),others.length));
  put('footer',`本机提取 · ${t.truncated?'仅覆盖部分记录 · ':''}随对话自动更新`);
  navigation(peers,back);
  $('#project').title=t.project+' / '+t.title;
  $('#pin').hidden=false;
  $('#pin').title=pin?'取消固定，跟随最近打开的本地对话':'固定当前对话，继续同步它的进展';
  update('#pin',pin?icon('follow')+'恢复跟随':icon('pin')+'固定');
  if (changed) {
    const saved=intent?.back?.id===t.id ? intent.back : !intent?.from && views.find(v=>v.id===t.id);
    if (saved) restore(saved,!!intent?.back);
    else window.scrollTo(0,0);
    if (intent?.from) $('h1').focus({preventScroll:true});
  }
  updateScrollLabel();
}

function updateScrollLabel() {
  if (!current) return;
  const project=$('#project');
  const label=window.scrollY>90 ? [statuses[current.status],current.title].filter(Boolean).join(' · ') : current.project;
  if (project.textContent!==label) project.textContent=label;
}
window.addEventListener('scroll',updateScrollLabel,{passive:true});
function status(label,msg='') {
  const el=$('#status');
  if (el.textContent!==label) el.textContent=label;
  el.title=msg || (pin?'仅同步固定的对话':'跟随最近打开的本地对话');
  if ($('#notice').textContent!==msg) $('#notice').textContent=msg;
  $('#notice').hidden=!msg;
}
let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  const el=$('#toast');
  el.textContent=message;
  el.hidden=false;
  toastTimer=setTimeout(()=>el.hidden=true,2400);
}
async function copyPath(code) {
  try {
    await navigator.clipboard.writeText(code.textContent);
    toast('已复制文件路径');
  } catch {
    if (!code.isConnected) return;
    const range=document.createRange();
    range.selectNodeContents(code);
    const selection=window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    toast('已选中路径，请按 Ctrl+C 复制');
  }
}
function invalid() {
  session='';
  current=null;
  trail=[];
  views=[];
  sessionStorage.removeItem('mailuo');
  deferred.clear();
  $('main').replaceChildren();
  $('#navigation').replaceChildren();
  $('#navigation').hidden=true;
  $('#project').textContent='';
  $('#pin').hidden=true;
  status('未连接','请在 Codex 对话中发送 $mailuo 重新打开脉络。');
}
function saveSession() {
  sessionStorage.setItem('mailuo',JSON.stringify({session,id,pin,fallback,trail,views}));
}
window.addEventListener('pagehide',()=>{
  if (!session || !current) return;
  remember(snapshot());
  saveSession();
});
let requested, opening=false;
function navigate(target,options={}) {
  if (!session || requested || opening) return;
  requested={target,...options};
  etag='';
  $('#pin').disabled=true;
  status('切换中');
  refresh();
}
async function openOriginal(link) {
  const target=link.dataset.thread;
  if (!session || requested || opening || !threadId(target)) return;
  opening=true;
  $('#pin').disabled=true;
  try {
    const res=await fetch('/navigate',{
      method:'POST', headers:{Authorization:'Bearer '+session,'Content-Type':'application/json'},
      body:JSON.stringify({id,target}), signal:AbortSignal.timeout(5000)
    });
    if (res.status>=400 && res.status<500) {
      toast('该对话暂不可用，已重新检查对话列表');
      etag='';
      refresh();
      return;
    }
    if (!res.ok) throw Error();
  } catch {
    if (session) location.href=link.href;
  } finally {
    opening=false;
    $('#pin').disabled=false;
  }
  if (pin) navigate('');
  else if (session) refresh();
}
document.addEventListener('click',event=>{
  const link=event.target.closest('a[data-thread]');
  if (!link || event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  openOriginal(link);
});
$('#navigation').addEventListener('click',event=>{
  const back=trail.at(-1);
  if (back && event.target.closest('button#back')) navigate(back.id,{back});
});
$('#home').addEventListener('click',()=>{window.scrollTo(0,0); $('h1')?.focus({preventScroll:true});});
$('#pin').addEventListener('click',()=>navigate(pin?'':current.id));
$('main').addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (button?.matches('.path')) copyPath(button.querySelector('code'));
  if (button?.matches('.preview')) navigate(button.dataset.id,{from:snapshot(button)});
});

async function refresh() {
  if (busy) {queued=true;return;}
  clearTimeout(timer);
  busy=true;
  const intent=requested;
  const target=intent?.target??pin;
  const params=new URLSearchParams({id,visible:document.hidden?'0':'1', ...(target?{pin:target}:{follow:'1'})});
  if (fallback) params.set('fallback',fallback);
  try {
    const res=await fetch('/view?'+params,{
      headers:{Authorization:'Bearer '+session,...(etag?{'If-None-Match':etag}:{})},signal:AbortSignal.timeout(9000)
    });
    if (res.status===401 || res.status===400) return invalid();
    if (res.status===304) return;
    if (!res.ok) throw Error();
    const data=await res.json();
    if (intent!==requested) return; // A click superseded this poll.
    if (current && current.id!==data.current.id) remember(intent?.from || snapshot());
    pin=data.pinned?target:'';
    // Commit a preview transition only after the server accepts its target.
    if (target && !pin) {
      trail=[];
      toast('该对话暂不可用，已恢复跟随');
    } else if (intent?.from) {
      trail=[...trail,intent.from].slice(-64);
    } else if (intent?.back) {
      trail.pop();
      // A pinned origin stays pinned. Follow again only when doing so keeps us at the origin.
      if (!intent.back.pinned && (!data.active || data.active===pin)) {
        pin='';
        queued=true;
      }
    } else if (!pin) trail=[];
    if (!pin) fallback=data.current.id;
    render(data,intent);
    saveSession();
    if (pin) status('已固定');
    else if (data.active) status('实时同步');
    else status('等待定位','暂未定位到活动对话，正在显示上次可用的本地记录。');
    etag=target && !pin ? '' : res.headers.get('etag');
  } catch {
    etag='';
    status('已断开','正在重连本地服务。若服务已停止，请用 $mailuo 重新打开。');
  } finally {
    if (intent===requested) {
      requested=undefined;
      $('#pin').disabled=opening;
    }
    busy=false;
    if (session) timer=setTimeout(refresh,queued?0:document.hidden?12000:2000);
    queued=false;
  }
}
async function boot() {
  const ticket=new URLSearchParams(location.hash.slice(1)).get('ticket');
  if (ticket) {
    window.history.replaceState(null,'','/');
    const res=await fetch('/session',{method:'POST',body:JSON.stringify({ticket})});
    if (!res.ok) throw Error();
    ({session,id}=await res.json());
    saveSession();
  } else {
    ({session,id,pin,fallback,trail=[],views=[]}=JSON.parse(sessionStorage.getItem('mailuo')));
  }
  if (!session||!id) throw Error();
  await refresh();
}
document.addEventListener('visibilitychange',()=>{if (session) refresh();});
window.addEventListener('hashchange',()=>{if (location.hash.startsWith('#ticket=')) location.reload();});
boot().catch(invalid);
