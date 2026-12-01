import test from 'node:test';
import assert from 'node:assert/strict';
import {TERMINAL_RUNTIMES,CHAT_RUNTIMES,isRetiredRuntime,runtimeCategory} from '../src/runtimeTaxonomy.ts';
test('independent chats, terminal runtimes and old Desktop identity remain available',()=>{
 assert.equal(TERMINAL_RUNTIMES.length,7);
 assert.equal(CHAT_RUNTIMES.length,7);
 assert.equal(runtimeCategory('antigravity'),'terminal');
 assert.equal(isRetiredRuntime('antigravity'),false);
 assert.equal(runtimeCategory('deepseek_harness'),'chat');
 assert.equal(runtimeCategory('zcode'),'chat');
 assert.equal(isRetiredRuntime('zcode'),false);
});
