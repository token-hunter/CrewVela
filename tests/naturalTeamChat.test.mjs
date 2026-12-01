import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationRequestIntent, conversationRequestMode, teamConversationRequest } from '../src/collaborationConversation.ts';
test('普通问候、单人问题和只分析不进入工程执行',()=>{
 for(const body of ['hi','@Claude 解释这个函数','请解释分工开发项目的流程','你们先不要开发项目，只聊方案','分析一下怎么分工实现这个功能','示例：`请你们分工实现这个项目`'])assert.equal(conversationRequestMode(body,'discussion'),'discussion',body);
 assert.equal(conversationRequestIntent('hi'),'chat');
 assert.equal(conversationRequestIntent('@Codex 帮我解释这个函数'),'chat');
 assert.equal(conversationRequestIntent('不要互聊，只解释代码'),'chat');
 assert.equal(conversationRequestMode('Explain how to build this project together','discussion'),'discussion');
 assert.equal(conversationRequestIntent('Do not discuss it yet'),'chat');
});
test('明确分工需求生成现有计划提案，交流需求开启有界接话',()=>{
 for(const body of ['你们分工实现这个项目','请大家协作开发这个功能','帮我安排团队一起修复这个 bug','请大家分别实现项目的不同页面'])assert.equal(conversationRequestMode(body,'discussion'),'execution_plan',body);
 assert.equal(conversationRequestMode('按这个需求拟定计划','execution_plan'),'execution_plan');
 for(const body of ['@Claude @Codex 你们聊一下这个方案','请互相回应一下思路','大家讨论一下接口边界'])assert.equal(conversationRequestIntent(body),'exchange',body);
 assert.equal(conversationRequestIntent('@Claude @Codex discuss this design'),'exchange');
 assert.equal(conversationRequestMode('Please work together to build this project','discussion'),'execution_plan');
});
test('分工调整是一次性请求，普通追问仍保持聊天',()=>{
 for(const body of ['请调整分工：增加测试','生成分工：登录功能','更新分工：先处理页面','@Claude @Codex 帮我做登录页，先给分工。','@Claude 请生成一份正式分工：验证单行文件']) assert.equal(conversationRequestMode(body),'execution_plan');
 for(const body of ['hi','这个分工的验收是什么意思','不要调整分工，先解释']) assert.equal(conversationRequestMode(body),'discussion');
});
test('跨成员工程请求进入分工，普通开发请求直接发送', () => {
 assert.equal(conversationRequestMode('@后端审查 @前端审查 @联调集成 @前端开发 @后端开发 开发一个贪吃蛇小游戏。Claude 开发成员负责前端和游戏交互，Codex 开发成员负责后端和排行榜。两项开发完成后分别安排交叉审查，两项审查通过后再由集成成员联调。验收时确认游戏能开始、结束和重开，分数能提交，刷新后仍能看到排行榜。'), 'execution_plan');
 assert.equal(conversationRequestMode('开发一个数据分析工具。验收时检查是否能导出。'), 'discussion');
 assert.equal(conversationRequestMode('@Codex 修复这个 bug'), 'discussion');
 assert.equal(conversationRequestMode('Fix the navigation bug', 'discussion'), 'discussion');
 assert.equal(conversationRequestMode('@Claude Code @Codex 开发一个小游戏。前后端分别开发，交叉审查后再联调。', 'discussion', ['@Claude Code', '@Codex']), 'execution_plan');
 assert.equal(conversationRequestMode('开发一个小游戏。先不要写代码，只讨论方案。'), 'discussion');
 assert.equal(conversationRequestMode('开发一个游戏，先分析可行性，不写代码。'), 'discussion');
 assert.equal(conversationRequestMode('开发一个小游戏需要多久？'), 'discussion');
});
test('统一入口按文字意图决定执行边界', () => {
  for (const text of ['把设置页的搜索做成支持拼音首字母', '把这个问题修掉，测一下', 'Fix the navigation bug',
    '创建四个测试产物：一份 CSV、一份 Markdown、一张 PNG、一段 MP4。完成后逐个交付。',
    '修复协作中心的功能', '修复独立审查页面的按钮', 'Fix the independent review screen', '实现这个导出功能，无需独立审查']) {
    assert.equal(teamConversationRequest(text), 'chat', text);
  }
  for (const text of ['先分析，别改代码', '解释这个函数怎么实现', '修复导航，先只分析', '实现这个页面要多久？', 'Do not edit files, analyze the code']) {
    assert.equal(teamConversationRequest(text), 'read_only', text);
  }
  assert.equal(teamConversationRequest('@Claude 修复导航', ['@Claude']), 'chat');
  assert.equal(teamConversationRequest('修复导航，完成后安排另一位成员独立审查'), 'automatic');
  assert.equal(teamConversationRequest('@Codex 实现导出，@Claude 审查改动', ['@Claude', '@Codex']), 'automatic');
  assert.equal(teamConversationRequest('请团队分工实现导出功能'), 'automatic');
  assert.equal(teamConversationRequest('@Claude Code @Codex 开发一个贪吃蛇小游戏。前后端分别开发，交叉审查后再由集成成员联调。', ['@Claude Code', '@Codex']), 'automatic');
  assert.equal(teamConversationRequest('请生成一份正式分工，确认后再执行'), 'plan');
  assert.equal(teamConversationRequest('你好'), 'chat');
  assert.equal(teamConversationRequest('示例：`修复导航`'), 'chat');
});
