// Real App + actual dialogs and isolated IPC. No CLI/model/configuration is touched.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
const base = process.env.CREWVELA_UI_URL || 'http://127.0.0.1:1420';
const output = '.scratch/cli-launch-modes-20261116/ui'; mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const currentWorkspace = () => JSON.parse(localStorage.getItem('crewvela-workspace-tabs'));
async function choose(page, kind) {
  await page.getByRole('button', {name:'新建',exact:true}).first().click();
  await page.getByRole('menu',{name:'新建 Runtime 会话'}).getByRole('menuitem',{name:'CLI',exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'新建会话',exact:true});
  await dialog.getByRole('combobox',{name:'启动 Agent',exact:true}).selectOption(kind);
  return dialog;
}
try {
  for (const kind of ['claude_code', 'codex', 'antigravity', 'mcode_cli']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(8000);
    await page.goto(`${base}/tests/fixtures/app-session-async-ui.html?cli-launch&cli-project-owner`);
    if (kind === 'claude_code') {
      await page.evaluate(() => {
        const host = window.__TAURI_INTERNALS__;
        const invoke = host.invoke.bind(host);
        host.invoke = (name, args) => name === 'cli_session_model_options' ? new Promise(() => {}) : invoke(name, args);
      });
    }
    if (kind === 'mcode_cli') {
      await page.getByRole('button', { name: '设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '设置', exact: true });
      await settings.getByRole('button', { name: 'Runtime', exact: true }).click();
      const defaultPermission = settings.getByRole('combobox', { name: '默认权限 · MiniMax Code', exact: true });
      assert.deepEqual(await defaultPermission.locator('option').allTextContents(), ['CLI 默认', 'Ask', 'Auto', 'Full access']);
      const codexModes = settings.getByRole('combobox', { name: '默认启动模式 · Codex', exact: true });
      assert.ok((await codexModes.locator('option').allTextContents()).includes('Approve for me'));
      await defaultPermission.selectOption('auto');
      await page.waitForFunction(() => window.appSessionMock.cliLaunch.defaults.mcode_cli === 'auto');
      await settings.getByText(/所选权限也会写入 mcode 共用的本机配置/).waitFor();
      await settings.screenshot({ path: `${output}/mcode-runtime-permissions.png` });
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
    }
    const dialog = await choose(page, kind);
    const directory = dialog.getByRole('combobox', { name: '工作目录' });
    await directory.selectOption('fixture-project');
    if (kind === 'claude_code') {
      await dialog.getByRole('status').filter({ hasText: '可直接使用 Agent 默认值启动' }).waitFor();
    }
    if (kind === 'mcode_cli') {
      assert.equal(await dialog.getByRole('combobox', { name: '模型', exact: true }).count(), 0);
      const modes = dialog.getByRole('combobox', { name: '启动权限' });
      assert.deepEqual(await modes.locator('option').allTextContents(), ['CLI 默认', 'Ask', 'Auto', 'Full access']);
      assert.equal(await modes.inputValue(), 'auto');
      await modes.selectOption('ask');
      await dialog.getByText(/启动后会更新本机 MiniMax Code 的原生权限设置/).waitFor();
    }
    await dialog.getByRole('button', { name: '启动', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    const launched = await page.evaluate(runtime => window.appSessionMock.bulkSessions()
      .find(session => session.agentRuntimeKind === runtime), kind);
    assert.ok(launched?.ptyId, `${kind} returned a terminal process`);
    if (kind === 'mcode_cli') assert.equal(launched.cliLaunchMode, 'ask');
    assert.equal(launched.projectId, 'fixture-project');
    await page.locator('.main-terminal-host .pane:not(.pane-hidden) .xterm').waitFor();
    const tabs = await page.evaluate(currentWorkspace);
    assert.equal(tabs.activeTabId, 'a');
    assert.equal(tabs.assignments[launched.id], 'a', 'the launch belongs to the workspace where it was requested');
    await page.close();
  }
  for (const command of ['pty_poll_all', 'session_snapshot']) {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${base}/tests/fixtures/app-session-async-ui.html?terminal-files&cli-launch&cli-project-owner`);
    await page.locator('.pane .xterm').first().waitFor({ state: 'attached' });
    await page.evaluate(command => {
      const host = window.__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const probe = window.heldLaunchSnapshot = { held: false, release, fresh: 0 };
      host.invoke = async (name, args) => {
        const response = await invoke(name, args);
        if (name !== command) return response;
        if (probe.held) {
          ++probe.fresh;
          return response;
        }
        const stale = structuredClone(response);
        (command === 'pty_poll_all' ? stale.sessions : stale)[0].updatedAt -= 1;
        probe.held = true;
        await gate;
        return stale;
      };
    }, command);
    await page.waitForFunction(() => window.heldLaunchSnapshot?.held);
    const dialog = await choose(page, 'claude_code');
    await dialog.getByRole('combobox', { name: '工作目录' }).selectOption('fixture-project');
    await dialog.getByRole('button', { name: '启动', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    const launched = await page.evaluate(() => window.appSessionMock.bulkSessions()
      .find(session => session.id.startsWith('cli-')));
    assert.equal((await page.evaluate(currentWorkspace)).assignments[launched.id], 'a');
    await page.evaluate(() => window.heldLaunchSnapshot.release());
    await page.waitForFunction(() => window.heldLaunchSnapshot.fresh >= 2);
    assert.equal((await page.evaluate(currentWorkspace)).assignments[launched.id], 'a',
      `${command} issued before the launch cannot erase the new assignment`);
    await page.locator('.main-terminal-host .pane:not(.pane-hidden) .pane-id').filter({ hasText: 'claude_code' }).waitFor();
    await page.close();
  }
  const closedOwner = await browser.newPage();
  await closedOwner.goto(`${base}/tests/fixtures/app-session-async-ui.html?cli-launch&cli-background-launch`);
  await closedOwner.evaluate(() => { window.appSessionMock.cliLaunch.hold = true; });
  const pendingDialog = await choose(closedOwner, 'codex');
  await pendingDialog.getByRole('button', { name: '启动', exact: true }).click();
  await closedOwner.waitForFunction(() => window.appSessionMock.cliLaunch.pending.length === 1);
  // Drive the same workspace-close action while the launch IPC is in flight.
  await closedOwner.getByRole('button', { name: '关闭页签 工作区 A', exact: true }).dispatchEvent('click');
  await closedOwner.waitForFunction(() => JSON.parse(localStorage.getItem('crewvela-workspace-tabs')).tabs.length === 1);
  await closedOwner.evaluate(() => window.appSessionMock.cliLaunch.release());
  await pendingDialog.waitFor({ state: 'detached' });
  const saved = await closedOwner.evaluate(currentWorkspace);
  const launched = await closedOwner.evaluate(() => window.appSessionMock.bulkSessions()
    .find(session => session.id.startsWith('cli-')));
  assert.equal(saved.activeTabId, 'b');
  assert.equal(saved.assignments[launched.id], 'b', 'the running session remains reachable');
  assert.equal(saved.tabs[0].surface, 'roundtable', 'the reply does not replace the remaining workspace view');
  await closedOwner.locator('.session-item').filter({ hasText: 'codex' }).click();
  await closedOwner.locator('.main-terminal-host .pane:not(.pane-hidden) .pane-id').filter({ hasText: 'codex' }).waitFor();
  await closedOwner.close();

  const panelCover = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await panelCover.goto(`${base}/?ui-preview=1&sessions=empty`);
  await panelCover.getByRole('button', { name: '切换右侧栏', exact: true }).click();
  await panelCover.locator('.right-sidebar-start-tools > button').filter({ hasText: 'Git' }).click();
  await panelCover.getByRole('button', { name: '最大化工作面板' }).click();
  await panelCover.locator('.unified-right-sidebar.is-maximized').waitFor();
  const panelDialog = await choose(panelCover, 'codex');
  await panelDialog.getByRole('combobox', { name: '工作目录' }).selectOption({
    label: 'crewvela · C:\\example\\crewvela',
  });
  await panelDialog.getByRole('button', { name: '启动', exact: true }).click();
  await panelDialog.waitFor({ state: 'detached' });
  const pane = panelCover.locator('.main-terminal-host .pane:not(.pane-hidden)');
  await pane.waitFor();
  assert.ok(await pane.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }), 'the launched terminal can receive clicks even when Git was maximized');
  await panelCover.getByRole('tab', { name: 'Git', selected: true }).waitFor();
  await panelCover.getByRole('button', { name: '最大化工作面板' }).waitFor();
  await panelCover.close();

  const earlyOutput = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  earlyOutput.setDefaultTimeout(8000);
  await earlyOutput.goto(`${base}/tests/fixtures/app-session-async-ui.html?terminal-files&cli-launch`);
  await earlyOutput.locator('.pane .xterm').first().waitFor({ state: 'attached' });
  await earlyOutput.evaluate(() => {
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    const proof = window.startupOutput = { first: false, live: false, liveSent: false };
    const gate = new Promise(resolve => { proof.release = resolve; });
    const before = window.appSessionMock.bulkSessions();
    window.addEventListener('pty:chunk', event => {
      if (event.detail?.[999]?.data.includes('CLI_FIRST_TRUST_PROMPT')) proof.first = true;
    });
    host.invoke = async (name, args) => {
      const response = await invoke(name, args);
      if (name === 'launch_runtime_session') {
        proof.launched = response;
        await gate;
      }
      if (name === 'session_snapshot' && proof.launched && !proof.first) return before;
      if (name === 'pty_poll_all' && proof.launched && (!proof.first || (proof.live && !proof.liveSent))) {
        const initial = !proof.first;
        if (!initial) proof.liveSent = true;
        return { ...response, chunks: { 999: { appSessionId: proof.launched.id, running: true, code: null,
          data: initial ? 'CLI_FIRST_TRUST_PROMPT\r\n' : 'CLI_LIVE_OUTPUT\r\n' } } };
      }
      return response;
    };
  });
  const earlyDialog = await choose(earlyOutput, 'codex');
  await earlyDialog.getByRole('button', { name: '启动', exact: true }).click();
  await earlyOutput.waitForFunction(() => window.startupOutput.first);
  await earlyOutput.evaluate(() => window.startupOutput.release());
  await earlyDialog.waitFor({ state: 'detached' });
  await earlyOutput.locator('.main-terminal-host .pane:not(.pane-hidden) .pane-id').filter({ hasText: 'codex' }).waitFor();
  await earlyOutput.evaluate(() => { window.startupOutput.live = true; });
  await earlyOutput.waitForFunction(() => {
    const element = document.querySelector('.main-terminal-host .pane:not(.pane-hidden) .xterm');
    const terminal = window.terminalFiles.terminals.find(item => item.element === element);
    if (!terminal) return false;
    const lines = Array.from({ length: terminal.buffer.active.length }, (_, index) =>
      terminal.buffer.active.getLine(index)?.translateToString() ?? '');
    return lines.filter(line => line.includes('CLI_FIRST_TRUST_PROMPT')).length === 1
      && lines.filter(line => line.includes('CLI_LIVE_OUTPUT')).length === 1;
  });
  await earlyOutput.close();

  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({viewport:{width:1440,height:1000}}); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(theme => localStorage.setItem('crewvela-appearance', JSON.stringify({theme})),theme);
    await page.goto(`${base}/tests/fixtures/app-session-async-ui.html?cli-launch=1`);
    await page.waitForFunction(()=>window.appSessionMock);
    await page.waitForFunction(theme => document.documentElement.dataset.appearanceTheme === theme,theme);
    let dialog = await choose(page,'codex');
    assert.equal(await dialog.getByRole('combobox',{name:'本次启动模式'}).inputValue(),'read_only');
    await dialog.screenshot({path:`${output}/launch-${theme}.png`});
    await dialog.getByRole('combobox',{name:'本次启动模式'}).selectOption('workspace');
    await dialog.getByRole('button',{name:'启动',exact:true}).click(); await dialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.defaults.codex),'read_only');
    let call=await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1));
    assert.equal(call.args.launchMode,'workspace'); assert.equal(call.args.cwd,'C:\\fixture');
    assert.equal(call.args.launchModels, undefined, 'agent defaults do not send model overrides');
    await page.locator('.pane-launch-mode').filter({hasText:'工作区写入'}).waitFor();
    dialog = await choose(page,'codex');
    const model = dialog.getByRole('combobox',{name:'模型',exact:true});
    const reasoning = dialog.getByRole('combobox',{name:'推理级别',exact:true});
    await model.selectOption('model-a');
    await reasoning.selectOption('high');
    await model.selectOption('model-b');
    await reasoning.locator('option[value=low]').waitFor({state:'attached'});
    assert.equal(await reasoning.inputValue(),'');
    assert.equal(await reasoning.locator('option[value=high]').count(),0);
    await reasoning.selectOption('low');
    await page.setViewportSize({width:390,height:850});
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    call = await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1));
    assert.deepEqual(call.args.launchModels,{model:'model-b',reasoning:'low'});
    await page.setViewportSize({width:1440,height:1000});
    dialog = await choose(page,'codex');
    assert.equal(await model.inputValue(),'');
    await model.selectOption('model-a');
    await dialog.getByRole('combobox',{name:'启动 Agent'}).selectOption('claude_code');
    await dialog.getByRole('status').filter({hasText:'无法读取模型选项'}).waitFor();
    assert.equal(await model.inputValue(),'');
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    call = await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1));
    assert.equal(call.args.runtimeKind,'claude_code');
    assert.equal(call.args.launchModels,undefined);
    dialog = await choose(page,'antigravity');
    assert.deepEqual(await dialog.getByRole('combobox',{name:'本次启动模式'}).locator('option').allTextContents(),['CLI 默认']);
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    call = await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1));
    assert.equal(call.args.runtimeKind,'antigravity');
    assert.equal(call.args.launchMode,'cli_default');
    assert.equal(call.args.launchModels,undefined);
    for (const [kind, supportsReasoning] of [['pi',true],['antigravity',true],['kimi_code',false],['opencode',false]]) {
      dialog = await choose(page,kind);
      await model.selectOption('model-b');
      if (supportsReasoning) await reasoning.selectOption('low');
      else assert.equal(await reasoning.count(),0,`${kind} only exposes model selection`);
      await dialog.getByRole('button',{name:'启动',exact:true}).click();
      await dialog.waitFor({state:'detached'});
      const launched = await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1).args);
      assert.equal(launched.runtimeKind,kind);
      assert.deepEqual(launched.launchModels,{model:'model-b',reasoning:supportsReasoning?'low':null});
    }
    dialog = await choose(page,'antigravity');
    await model.selectOption('model-orchestrator');
    await dialog.getByRole('button',{name:'启动',exact:true}).waitFor();
    await reasoning.waitFor({state:'detached'});
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    call = await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1));
    assert.deepEqual(call.args.launchModels,{model:'model-orchestrator',reasoning:null});
    dialog = await choose(page,'zcode_cli');
    assert.equal(await model.count(),0);
    assert.equal(await reasoning.count(),0);
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.waitFor({state:'detached'});
    await page.getByRole('button',{name:'设置',exact:true}).click();
    const settings=page.getByRole('dialog',{name:'设置',exact:true});
    await settings.getByRole('button',{name:'Runtime',exact:true}).click();
    const management=settings.locator('.runtime-management-content');
    assert.equal(await management.locator('.runtime-default-mode').count(),8);
    await management.getByRole('combobox',{name:'默认启动模式 · Claude Code'}).selectOption('manual');
    await page.waitForFunction(()=>window.appSessionMock.cliLaunch.defaults.claude_code==='manual');
    await management.screenshot({path:`${output}/management-${theme}.png`});
    assert.equal(await management.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await page.setViewportSize({width:390,height:850});
    await management.screenshot({path:`${output}/management-narrow-${theme}.png`});
    assert.equal(await management.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>window.appSessionMock.cliLaunch.failSave=true);
    await management.getByRole('combobox',{name:'默认启动模式 · Claude Code'}).selectOption('yolo');
    await management.getByRole('alert').filter({hasText:'写入失败'}).waitFor();
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.defaults.claude_code),'manual');
    await page.evaluate(()=>window.appSessionMock.cliLaunch.failSave=false);
    await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
    dialog=await choose(page,'claude_code');
    assert.equal(await dialog.getByRole('combobox',{name:'本次启动模式'}).inputValue(),'manual');
    assert.equal(await dialog.getByRole('combobox',{name:'启动 Agent'}).locator('option').count(), 8);
    await dialog.getByRole('combobox',{name:'启动 Agent'}).selectOption('pi');
    assert.equal(await dialog.getByRole('button',{name:'前往 Runtime'}).count(),0);
    assert.equal(await dialog.locator('option[value="yolo"]').count(),0);
    await dialog.getByRole('combobox',{name:'启动 Agent'}).selectOption('kimi_code');
    await dialog.getByRole('combobox',{name:'本次启动模式'}).selectOption('yolo');
    await dialog.getByRole('checkbox',{name:'设为 Kimi Code 的默认模式',exact:true}).check();
    await dialog.getByRole('button',{name:'启动',exact:true}).click(); await dialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.defaults.kimi_code),'yolo');
    dialog=await choose(page,'opencode');
    await dialog.getByRole('combobox',{name:'本次启动模式'}).selectOption('auto');
    await dialog.getByRole('checkbox',{name:'设为 OpenCode 的默认模式',exact:true}).check();
    await page.evaluate(()=>window.appSessionMock.cliLaunch.failSave=true);
    const prior=await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').length);
    await dialog.getByRole('button',{name:'启动',exact:true}).click(); await dialog.getByRole('alert').filter({hasText:'写入失败'}).waitFor();
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').length),prior);
    await page.evaluate(()=>{window.appSessionMock.cliLaunch.failSave=false;window.appSessionMock.cliLaunch.hold=true;});
    await dialog.getByRole('checkbox',{name:'设为 OpenCode 的默认模式',exact:true}).uncheck();
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await page.waitForFunction(()=>window.appSessionMock.cliLaunch.pending.length===1);
    await dialog.locator('form').dispatchEvent('submit'); await page.keyboard.press('Escape');
    assert.equal(await dialog.count(),1);
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').length),prior+1);
    await page.evaluate(()=>window.appSessionMock.cliLaunch.release()); await dialog.waitFor({state:'detached'});
    await page.reload();
    dialog=await choose(page,'kimi_code');
    assert.equal(await dialog.getByRole('combobox',{name:'本次启动模式'}).inputValue(),'yolo');
    await page.setViewportSize({width:390,height:850});
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await dialog.screenshot({path:`${output}/launch-narrow-${theme}.png`});
    await page.keyboard.press('Escape'); await dialog.waitFor({state:'detached'});
    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>window.appSessionMock.cliLaunch.hold=false);
    for (const [kind,mode] of [['claude_code','plan'],['pi','read_tools'],['zcode_cli','guarded']]) {
      dialog=await choose(page,kind);
      await dialog.getByRole('combobox',{name:'本次启动模式'}).selectOption(mode);
      await dialog.getByRole('button',{name:'启动',exact:true}).click();await dialog.waitFor({state:'detached'});
      const actual=await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1).args);
      assert.equal(actual.runtimeKind,kind);assert.equal(actual.launchMode,mode);
    }
    dialog=await choose(page,'codex');
    await dialog.getByRole('combobox',{name:'本次启动模式'}).selectOption('yolo');
    await page.evaluate(()=>window.appSessionMock.cliLaunch.failLaunch=true);
    await dialog.getByRole('button',{name:'启动',exact:true}).click();
    await dialog.getByRole('alert').filter({hasText:'CLI 拒绝启动模式'}).waitFor();
    assert.equal(await dialog.getByRole('combobox',{name:'本次启动模式'}).inputValue(),'yolo');
    assert.equal(await page.evaluate(()=>window.appSessionMock.cliLaunch.defaults.codex),'read_only');
    await page.evaluate(()=>window.appSessionMock.cliLaunch.failLaunch=false);
    await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
    await page.getByRole('button',{name:'新增页签',exact:true}).click();
    await page.locator('.ews-card').waitFor();
    await page.locator('.ews-card .ews-row').filter({hasText:'Fixture project'}).click();
    await page.getByRole('button',{name:'新建CLI',exact:true}).click();
    dialog=page.getByRole('dialog',{name:'新建会话',exact:true});
    await dialog.getByRole('combobox',{name:'启动 Agent',exact:true}).selectOption('codex');
    await dialog.getByRole('button',{name:'启动',exact:true}).click();await dialog.waitFor({state:'detached'});
    const projectLaunch=await page.evaluate(()=>window.appSessionMock.cliLaunch.calls.filter(item=>item.command==='launch_runtime_session').at(-1).args);
    assert.equal(projectLaunch.projectId,'fixture-project');assert.equal(projectLaunch.cwd,'C:\\fixture');assert.equal(projectLaunch.launchMode,'read_only');

    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: real App CLI launch routes, including mcode modes, project selection, saved defaults and responsive layouts');
} finally { await browser.close(); }
