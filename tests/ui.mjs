import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createFixture } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
const f = createFixture();
const errors = [];
try {
  const page = await browser.newPage({viewport:{width:470,height:1260}, colorScheme:'light',reducedMotion:'reduce'});
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>errors.push(e.message));
  const views=[], jumps=[];
  let rejectJump=false;
  page.on('request',req=>{
    const url=new URL(req.url());
    if (url.pathname==='/view') views.push(url.searchParams.get('visible'));
  });
  // Route all desktop requests to the fixture. Never open a real protocol handler.
  await page.route('**/navigate',async route=>{
    const req=route.request(), body=req.postDataJSON();
    jumps.push({method:req.method(),body,authenticated:/^Bearer .+/.test(req.headers().authorization)});
    if (rejectJump) return route.fulfill({status:403,json:{ok:false}});
    f.activate(body.target);
    await route.fulfill({json:{ok:true}});
  });
  const inspect = async (name,dark=false) => {
    const checks=await page.evaluate(()=>{
      const colors=new Set();
      for (const el of document.querySelectorAll('*')) {
        const css=getComputedStyle(el);
        for (const prop of ['color','backgroundColor','borderTopColor']) colors.add(css[prop]);
      }
      return {
        noOverflow:document.documentElement.scrollWidth<=innerWidth,
        labeled:[...document.querySelectorAll('button,a,summary')].every(el=>el.textContent.trim() || el.getAttribute('aria-label')),
        dark:Number(getComputedStyle(document.documentElement).backgroundColor.match(/\d+/)[0])<100,
        monochrome:[...colors].every(color=>{
          const [r,g,b]=color.match(/\d+/g) || [];
          return r===g && g===b;
        })
      };
    });
    assert.deepEqual(checks,{noOverflow:true,labeled:true,dark,monochrome:true},name);
    if (process.env.MAILUO_SCREENSHOTS) {
      mkdirSync('artifacts',{recursive:true});
      await page.screenshot({path:'artifacts/'+name+'.png',fullPage:true});
    }
  };
  const wait = async (sel,text) => page.locator(sel).filter({hasText:text}).first().waitFor();
  const preview = id=>page.locator('.preview[data-id="'+id+'"]');
  const original = id=>page.locator('article a[data-thread="'+id+'"]');
  const back=page.locator('#back');
  const y = ()=>page.evaluate(()=>window.scrollY);
  const poll=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.goto(await f.ticket());
  await wait('h1','导出带照片的旅行手账');
  assert(!page.url().includes('ticket'));
  assert.equal(views[0],'1');
  assert.equal(await back.count(),0);
  await wait('main','横屏照片');
  await wait('ol','已实现按日期分页');
  await wait('article','src/export/layout.ts');
  await wait('article','离线地图缓存');
  await inspect('sidebar-470');
  await page.setViewportSize({width:320,height:640});
  await inspect('sidebar-320');
  await page.setViewportSize({width:375,height:820});
  await page.emulateMedia({colorScheme:'dark'});
  await inspect('sidebar-375',true);
  await page.setViewportSize({width:1040,height:680});
  await inspect('sidebar-wide',true);
  await page.setViewportSize({width:812,height:375});
  await page.evaluate(()=>document.documentElement.style.fontSize='21px');
  await inspect('sidebar-landscape',true);
  await page.setViewportSize({width:320,height:640});
  await inspect('sidebar-large',true);
  await page.setViewportSize({width:470,height:800});
  await page.emulateMedia({colorScheme:'light'});
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  // Never write to the host's clipboard during the test.
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async text=>{window.copied=text;}
  }}));
  await page.locator('#files .path').first().click();
  await wait('#toast','已复制文件路径');
  assert.equal(await page.evaluate(()=>window.copied),'src/export/layout.ts');
  const file = page.locator('#matches code').first();
  await file.selectText();
  const selection = ()=>page.evaluate(()=>getSelection().toString());
  assert.equal(await selection(),'src/export/layout.ts');
  f.update();
  await wait('.lead','所有样例均通过');
  assert.doesNotMatch(await page.locator('main').innerText(),/用横屏照片复测/);
  assert.equal(await selection(),'src/export/layout.ts');
  await page.evaluate(()=>getSelection().removeAllRanges());
  assert.equal(await page.locator('#matches a').first().getAttribute('href'),'codex://threads/'+f.ids.peer);
  // Preview A → B → C, reload C, then return to B (pinned) and A (following).
  await preview(f.ids.peer).scrollIntoViewIfNeeded();
  const listY=await y();
  assert(listY>0);
  await preview(f.ids.peer).click();
  await wait('button#back','导出带照片的旅行手账');
  await preview(f.ids.extra).click();
  await wait('h1','离线地图缓存');
  await wait('button#back','优化照片排版');
  await page.reload();
  await wait('h1','离线地图缓存');
  await back.click();
  await wait('h1','优化照片排版');
  await wait('#status','已固定');
  await back.click();
  await wait('h1','导出带照片的旅行手账');
  await wait('#status','实时同步');
  assert(Math.abs(await y()-listY)<=2);
  assert.equal(await back.count(),0);
  assert.equal(await preview(f.ids.peer).evaluate(el=>el===document.activeElement),true);
  assert.deepEqual(jumps,[]);

  // A change of desktop project must not silently redirect a local return.
  await page.locator('#matches .preview').first().click();
  await wait('#status','已固定');
  await wait('h1','优化照片排版');
  f.activate(f.ids.other);
  await page.reload();
  await wait('#status','已固定');
  await wait('h1','优化照片排版');
  assert.doesNotMatch(await page.locator('main').innerText(),/咖啡/);
  await back.click();
  await wait('h1','导出带照片的旅行手账');
  await wait('#status','已固定');
  assert.equal(await back.count(),0);
  await page.getByRole('button',{name:'恢复跟随'}).click();
  await wait('h1','记录手冲咖啡参数');
  f.activate(f.ids.peer);
  await wait('h1','优化照片排版');
  await wait('article','导出带照片的旅行手账');
  f.activate(f.ids.other);
  await wait('h1','记录手冲咖啡参数');
  assert.doesNotMatch(await page.locator('main').innerText(),/手账|离线地图/);
  await page.reload();
  await wait('h1','记录手冲咖啡参数');
  await wait('#status','实时同步');
  f.activate(f.ids.foreign);
  await wait('#status','等待定位');
  await wait('h1','记录手冲咖啡参数');
  for(let i=0;i<20;i++) f.addPeer('行程预算统计 '+i, '已按币种拆分每日开销。');
  f.activate(f.ids.main);
  await wait('h1','导出带照片的旅行手账');
  assert((await page.locator('#history h2').boundingBox()).y<800);
  assert((await page.locator('#files h2').boundingBox()).y<800);
  assert.equal(await page.locator('#others article:visible').count(),3);
  await page.locator('#others summary').click();
  assert.equal(await page.locator('#others article:visible').count(),21);
  await page.locator('#pin').click();
  await wait('#status','已固定');
  assert.equal(await page.locator('header').evaluate(el=>el.getBoundingClientRect().top),0);
  // Explicit pins survive returns. Restore expanded groups and the clicked row on a narrow page.
  await page.setViewportSize({width:320,height:640});
  await preview(f.ids.extra).scrollIntoViewIfNeeded();
  const rowY=(await preview(f.ids.extra).boundingBox()).y;
  await preview(f.ids.extra).click();
  await wait('h1','离线地图缓存');
  await inspect('sidebar-back');
  await back.click();
  await wait('h1','导出带照片的旅行手账');
  await wait('#status','已固定');
  assert.equal(await page.locator('#others details').evaluate(el=>el.open),true);
  assert(Math.abs((await preview(f.ids.extra).boundingBox()).y-rowY)<=2);
  assert.equal(await back.count(),0);
  await page.setViewportSize({width:470,height:800});
  f.activate(f.ids.other);
  f.round(f.ids.main,'change',0,'不用导出 PDF 了，改成分享链接。先不要公开发布。',
    '已修复访客打开空白页的问题。手机和电脑预览都正常。登录后的测试已通过。未登录访客仍然无法查看照片，暂时不要转发。\n- [x] 修复空白页\n- [ ] 检查照片权限\n- [ ] 复测链接');
  await wait('.lead','暂时不要转发');
  await wait('#goal','改成分享链接');
  assert.equal(await page.locator('#others details').evaluate(el=>el.open),true);
  await wait('#tasks','1 / 3');
  await page.locator('#goal summary').click();
  await wait('#goal details p','导出成 PDF');
  await page.locator('.lead p').selectText();
  const before=await selection();
  f.round(f.ids.main,'continue',0,'继续','正在检查照片权限。',[],true);
  await wait('#tasks .working','检查照片权限');
  await wait('#tasks','此前待办');
  assert.equal(await selection(),before);
  await page.evaluate(()=>getSelection().removeAllRanges());
  await wait('.lead','正在检查照片权限');
  assert.equal(await page.locator('#goal details').evaluate(el=>el.open),true);
  await page.locator('#pin').click();
  await wait('h1','记录手冲咖啡参数');
  // Desktop return labels must not reveal another project's title in the visible panel.
  assert.doesNotMatch(await page.locator('body').innerText(),/旅行手账/);
  f.activate(f.ids.main);
  await poll();
  await wait('h1','导出带照片的旅行手账');
  // Also block the native anchor default in case the application click handler regresses.
  await page.evaluate(()=>document.addEventListener('click',event=>{
    if (event.target.closest('a[data-thread]')) event.preventDefault();
  }));
  await original(f.ids.peer).click();
  await wait('h1','优化照片排版');
  await wait('a#back','返回上一对话');
  assert.equal(await back.getAttribute('href'),'codex://threads/'+f.ids.main);
  assert.match(await back.getAttribute('title'),/导出带照片的旅行手账/);
  await back.click();
  await wait('h1','导出带照片的旅行手账');
  assert.deepEqual(jumps,[f.ids.peer,f.ids.main].map(target=>({
    method:'POST', body:{id:f.ids.main,target}, authenticated:true
  })));
  await preview(f.ids.extra).click();
  await wait('button#back','导出带照片的旅行手账');
  await original(f.ids.peer).click();
  await wait('h1','优化照片排版');
  await wait('#status','实时同步');
  await wait('a#back','返回上一对话');
  assert.equal(await back.getAttribute('href'),'codex://threads/'+f.ids.main);
  rejectJump=true;
  await back.click();
  await wait('#toast','该对话暂不可用');
  await wait('h1','优化照片排版');

  // A preview becomes unavailable while it is pinned. Clear its trail and continue following.
  await preview(f.ids.extra).click();
  await wait('h1','离线地图缓存');
  f.state.prepare('UPDATE threads SET archived=1 WHERE id=?').run(f.ids.extra);
  await poll();
  await wait('h1','优化照片排版');
  await wait('#status','实时同步');
  assert.equal(await page.locator('button#back').count(),0);
  assert.equal(await preview(f.ids.extra).count(),0);
  for (const hidden of [true,false]) {
    const request=page.waitForRequest(req=>new URL(req.url()).searchParams.get('visible')===(hidden?'0':'1'));
    await page.evaluate(v=>{
      if (v) Object.defineProperty(document,'hidden',{value:true,configurable:true});
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
    await request;
  }
  assert.deepEqual(errors,[]);
  console.log('UI passed: preview stack, return position, desktop navigation, stale links, visibility, follow, pins, isolation, reload, tasks, goals, selection, clipboard, folding and themes.');
} finally {
  await browser.close();
  await f.close();
}
