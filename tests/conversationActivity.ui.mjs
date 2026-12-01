// Production components with isolated IPC; no user projects or real CLI calls.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdirSync} from 'node:fs';
const base=process.env.CREWVELA_UI_URL || 'http://127.0.0.1:1442';
const output='.scratch/conversation-live-activity';mkdirSync(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome'});
const errors=[];
try {
 const page=await browser.newPage({viewport:{width:1122,height:1402}});
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?activity=1`);
 const claude=page.locator('[data-message-id="a1"]'), codex=page.locator('[data-message-id="a2"]'), pi=page.locator('[data-message-id="a3"]');
 await claude.getByText(/正在读取文件/).waitFor();
 assert.equal(await claude.locator('.member-activity-details').count(),0);
 await claude.getByRole('button',{name:'查看活动',exact:true}).click();
 assert.equal(await claude.getByRole('button',{name:'收起活动',exact:true}).getAttribute('aria-expanded'),'true');
 await claude.getByText('读取 src/api/auth.ts',{exact:true}).waitFor();
 await claude.getByText(/调度心跳正常/).waitFor();
 const details=claude.locator('.member-activity-details'),body=claude.locator('.conversation-message-body');
 assert.equal(await details.evaluate((element)=>!!(element.compareDocumentPosition(element.parentElement.querySelector('.conversation-message-body'))&Node.DOCUMENT_POSITION_FOLLOWING)),true,'activity details must precede the reply in reading order');
 const detailsBox=await details.boundingBox(),bodyBox=await body.boundingBox();
 assert.ok(detailsBox.y+detailsBox.height<=bodyBox.y+1,'activity timeline must appear above the real reply');
 await codex.getByText('45秒未收到新活动，需核实').waitFor();
 assert.equal(await codex.locator('.member-activity-spin').count(),0);
 assert.equal(await pi.locator('.member-activity-spin').count(),0);
 await claude.getByRole('button',{name:'查看Claude的原会话'}).click();
 assert.equal(await page.evaluate(()=>window.conversationMock.calls.filter(c=>c.command==='fixture_open_session').at(-1).args.sessionId),'session-claude');
 // Screenshot the actual selected surface, excluding fixture-only window chrome.
 await page.addStyleTag({content:'.conversation-fixture-resource{display:none}'});
 await page.mouse.move(0,0);await page.locator('.conversation-transcript').evaluate(el=>el.scrollTop=0);
 await page.screenshot({path:`${output}/desktop.png`});
 // Normal snapshots preserve expansion and scroll state; actual activity drives stages.
 await page.evaluate(()=>{const m=window.conversationMock;m.activityEvents.push({seq:6,projectId:'A',runId:'run-claude',taskId:'activity-task-claude',agentId:'claude',eventType:'agent_activity',payload:{kind:'reply'},createdAt:Date.now()});});
 await claude.getByText(/正在生成回复/).first().waitFor();
 assert.equal(await claude.getByRole('button',{name:'收起活动'}).count(),1);
 await page.evaluate(()=>{window.conversationMock.activityApprovals.push({
   id:'approval-1',projectId:'A',taskId:'activity-task-claude',runId:'run-claude',
   approvalType:'runtime_permission',summary:'Claude 请求运行命令：npm test',status:'pending',
   createdAt:Date.now(),decidedAt:null,
 });});
 await claude.getByText(/等待你确认/).waitFor();
 assert.equal(await claude.locator('.member-activity-state .member-activity-spin').count(),0);
 await page.evaluate(()=>{const m=window.conversationMock;m.activityApprovals.length=0;const message=m.chats.A.messages.find(x=>x.id==='a1');message.status='completed';message.updatedAt=Date.now();m.runHistory.find(x=>x.id==='run-claude').status='succeeded';m.runHistory.find(x=>x.id==='run-claude').finishedAt=Date.now();});
 await claude.locator('.member-activity-state').getByText('已完成',{exact:true}).waitFor();
 assert.ok((await details.boundingBox()).y+(await details.boundingBox()).height<=(await body.boundingBox()).y+1,'completed activity must remain above the reply');
 assert.equal(await claude.locator('.member-activity-spin').count(),0);
 assert.equal(await claude.getByRole('button',{name:'停止本轮团队回复'}).count(),0);
 // Keyboard collapse, reduced-motion, wrapping, composer visibility.
 await claude.getByRole('button',{name:'收起活动'}).focus();await page.keyboard.press('Enter');
 assert.equal(await claude.locator('.member-activity-details').count(),0);
 assert.equal(await body.isVisible(),true,'collapsing activity must keep the reply visible');
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.setViewportSize({width:390,height:844});
 await claude.getByRole('button',{name:'查看活动'}).click();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const box=await page.locator('.conversation-composer').boundingBox();assert.ok(box.y+box.height<=844);
 await page.screenshot({path:`${output}/narrow.png`});
 await page.reload();
 await page.locator('[data-message-id="a1"] .member-activity-toggle').click();
 const icon=page.locator('[data-message-id="a1"] .member-activity-state .member-activity-spin');
 assert.equal(await icon.evaluate(el=>getComputedStyle(el).animationName),'none');
 await page.locator('[data-message-id="a1"]').getByRole('button',{name:'停止本轮团队回复'}).click();
 assert.equal(await page.evaluate(()=>window.conversationMock.calls.filter(c=>c.command==='ma_conversation_control').at(-1).args.action),'cancel');
 await page.locator('[data-message-id="a1"] .member-activity-state').getByText('已取消',{exact:true}).waitFor();
 assert.equal(await page.locator('[data-message-id="a1"] .member-activity-spin').count(),0);
 for(const width of [640,320]) {
   const light=await browser.newPage({viewport:{width,height:900}});light.on('pageerror',e=>errors.push(e.message));
   await light.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?activity=1&theme=light`);
   const member=light.locator('[data-message-id="a1"]');await member.getByRole('button',{name:'查看活动'}).click();
   await member.getByRole('button',{name:'停止本轮团队回复'}).scrollIntoViewIfNeeded();
   assert.equal(await light.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   const composer=await light.locator('.conversation-composer').boundingBox();assert.ok(composer.y+composer.height<=900);
   assert.equal(await light.locator('[data-message-id="a2"] .member-activity-recency').evaluate(e=>getComputedStyle(e).color),'rgb(154, 103, 0)');
   if(width===640)await light.screenshot({path:`${output}/light.png`});
   await light.close();
 }
 const overview=await browser.newPage({viewport:{width:1600,height:950}});
 overview.on('pageerror',e=>errors.push(e.message));
 await overview.goto(`${base}/tests/fixtures/collaboration-conversation-ui.html?activity=1&project-overview=1`);
 const completed=overview.locator('[data-message-id="a3"] .member-activity[data-work-summary]');
 const toggle=completed.getByRole('button',{name:'查看活动',exact:true});
 const copy=completed.getByRole('button',{name:'复制消息',exact:true});
 const quote=completed.getByRole('button',{name:'复制为话题引用',exact:true});
 await toggle.waitFor();
 await overview.evaluate(()=>{
   const fixture=window.conversationMock;
   const finished=fixture.runHistory.find(run=>run.id==='run-kimi').finishedAt;
   for(let index=0;index<6;index++) fixture.activityEvents.push({
     seq:100+index,projectId:'A',runId:'run-kimi',taskId:'activity-task-kimi',agentId:'kimi',eventType:'agent_activity',
     payload:{kind:'tool',toolId:`completed-${index}`,operation:'read',status:'completed'},createdAt:finished-6000+index*1000,
   });
 });
 await toggle.getByText(/6 个步骤/).waitFor();
 for (const width of [1600,740,480,320]) {
   await overview.setViewportSize({width,height:950});
   const [button,label,caret,copyButton,quoteButton]=await Promise.all([
     toggle.boundingBox(),toggle.locator('span').boundingBox(),toggle.locator('svg').boundingBox(),copy.boundingBox(),quote.boundingBox(),
   ]);
   assert.ok(label.x>=button.x && label.x+label.width<=caret.x && caret.width>0 && caret.x+caret.width<=button.x+button.width,
     `Elapsed text and caret stay inside the activity button at ${width}px`);
   assert.ok(button.x+button.width<copyButton.x && copyButton.x+copyButton.width<quoteButton.x,
     `Activity, copy and quote have separate click areas at ${width}px`);
 }
 await toggle.click();
 await completed.getByRole('list',{name:'成员活动时间线'}).waitFor();
 await copy.click();
 await completed.getByText('已复制',{exact:true}).first().waitFor();
 await quote.click();
 assert.match(await overview.evaluate(()=>window.conversationMock.clipboardWrites.at(-1)),/^> 引用自.*· Pi\n> 我已列出空态、加载和失败状态。$/);
 await overview.close();
 assert.deepEqual(errors,[]);
 console.log('PASS activity UI: real event stages, timeline, original session, terminal, stop scope, keyboard, reduced motion, narrow viewport');
} finally {await browser.close();}
