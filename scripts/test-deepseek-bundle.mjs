import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('Harness 官方 ModuleLoader 可导入实际交付的插件包',()=>{
 let entry;
 const code=readFileSync(new URL('../plugins/deepseek/client.bundle.js',import.meta.url),'utf8');
 vm.runInNewContext(code,{window:{__ModuleLoader__:{load(value){entry=value;}}}});
 assert.equal(entry.id,'ai-micro-deepseek');
 const plugin=entry.factory(()=>{throw Error('插件包不应再读取外部连接文件');});
 assert.equal(typeof plugin.apply,'function');
 assert.equal(typeof plugin.snapshot,'function');
 assert.ok(code.includes('__AI_MICRO_DEEPSEEK_TOKEN__'));
});
