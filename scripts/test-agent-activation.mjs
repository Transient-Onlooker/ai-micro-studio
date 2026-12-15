import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const data=source=>`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const availability=data(compile(readFileSync(new URL('../src/agentAvailability.ts',import.meta.url),'utf8')));
const {enabledAgentsFor,visibleAgents}=await import(availability);
const compiled=compile(readFileSync(new URL('../src/agentActivation.ts',import.meta.url),'utf8')).replace('"./agentAvailability"',JSON.stringify(availability));
const {saveWithAgentSetup}=await import(data(compiled));
const config=activeAgentId=>({revision:7,activeAgentId,bindings:{custom:{name:'保留'}}});

test('社区 Agent 只有已注册的 ID 可启用，不触发内置插件安装',async()=>{
  const activate=(id,ids)=>saveWithAgentSetup(config('workbuddy'),config(id),true,
    async()=>assert.fail('社区插件不能安装内置插件'),async next=>next,()=>assert.fail('无需内置准备'),'windows',ids);
  await assert.rejects(activate('community-unknown',['openclaw']),/暂未开放/);
  await assert.rejects(activate('cursor',['cursor']),/暂未开放/);
  assert.deepEqual((await activate('community-openclaw',['openclaw'])).config,config('community-openclaw'));
  assert.equal((await activate(null,[])).config.activeAgentId,null);
});

test('Windows 和 macOS 开放 DeepSeek，验证平台限制和已移除的 Agent',async()=>{
  for(const platform of ['windows','macos','linux','browser','']) for(const agent of ['deepseek','cursor','zcode']) {
    if(['windows','macos'].includes(platform) && agent==='deepseek') continue;
    for(const desktop of [true,false]) {
      const current=config('workbuddy');
      await assert.rejects(saveWithAgentSetup(current,config(agent),desktop,
        async()=>assert.fail('不应安装插件'),async()=>assert.fail('不应保存'),()=>assert.fail('不应准备'),platform),/暂未开放/);
      assert.equal(current.activeAgentId,'workbuddy');
    }
  }
});
test('首次启用先准备插件后保存，已启用及其他 Agent 不重复安装',async()=>{
  const calls=[];
  const ensure=async()=>{calls.push('install');return {installed:true,message:'请重新打开 Harness'};};
  const save=async next=>{calls.push('save');return {...next,revision:8};};
  const next=config('deepseek');
  const result=await saveWithAgentSetup(config('workbuddy'),next,true,ensure,save,()=>calls.push('prepare'),'windows');
  assert.deepEqual(calls,['prepare','install','save']);
  assert.deepEqual(result.config.bindings,next.bindings);
  assert.equal(result.preparation.installed,true);
  for(const agent of [...enabledAgentsFor('windows'),null]) {
    const saved=await saveWithAgentSetup(config('deepseek'),config(agent),true,async()=>assert.fail('不应安装插件'),save,()=>assert.fail('不应准备'),'windows');
    assert.equal(saved.config.activeAgentId,agent);
  }
});
test('插件准备失败保留原配置；再次启用可以重试',async()=>{
  const current=config('workbuddy');
  await assert.rejects(saveWithAgentSetup(current,config('deepseek'),true,
    async()=>{throw Error('安装失败');},async()=>assert.fail('不应保存'),()=>{},'windows'),/安装失败/);
  assert.deepEqual(current,config('workbuddy'));
  const result=await saveWithAgentSetup(current,config('deepseek'),true,
    async()=>({installed:false,message:''}),async c=>c,()=>{},'windows');
  assert.equal(result.config.activeAgentId,'deepseek');
});
test('桌面顺序与平台开放范围正确，CLI 隐藏',()=>{
  assert.deepEqual(visibleAgents,['codex-desktop','claude-desktop','workbuddy','deepseek','antigravity','cursor']);
  assert.deepEqual(enabledAgentsFor('windows'),['codex-desktop','claude-desktop','workbuddy','deepseek','antigravity']);
  for(const platform of ['macos','darwin']) assert.deepEqual(enabledAgentsFor(platform),['codex-desktop','claude-desktop','workbuddy','deepseek']);
});
test('DeepSeek K11 使用微信输入法按住说话的各平台快捷键',()=>{
  const defaults=JSON.parse(readFileSync(new URL('../src/default-bindings.json',import.meta.url),'utf8'));
  assert.deepEqual(defaults.macos['deepseek:K11:press'], {
    name: '微信输入法', action: 'shortcut', modifiers: ['Ctrl', 'Alt'], key: 'V', foregroundOnly: true,
  });
  assert.deepEqual(defaults.windows['deepseek:K11:press'], {
    name: '微信输入法', action: 'shortcut', modifiers: ['Ctrl', 'Meta'], key: '', foregroundOnly: false,
  });
});
