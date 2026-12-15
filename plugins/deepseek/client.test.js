import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, snapshot, execute } from './client.js';
function setup() {
  const rows={a:{id:'a',title:'A',running:false,updatedAt:1,retainedBy:{mainView:1}},b:{id:'b',title:'B',running:true,updatedAt:2,retainedBy:{}},sub:{id:'sub',origin:'subagent',retainedBy:{}}};
  const statuses=new Map();const events=[];
  const ctx={sessions:{list:{getSnapshot:()=>({phase:'ready',ids:Object.keys(rows),byId:rows})},binding:id=>({session:{cancel:async()=>{events.push(['cancel',id]);return {ok:true,value:{accepted:true}}}}})},uiSession:{sessionStatus:{getSnapshot:()=>statuses}},uiWorkspace:{openSession:id=>{rows.a.retainedBy.mainView=0;rows[id].retainedBy.mainView=1;events.push(['open',id]);}}};
  return {ctx,rows,statuses,events};
}
test('只报告主会话及明确选中状态；运行、等待和未读优先级正确',()=>{
  const {ctx,rows,statuses}=setup();assert.equal(snapshot(ctx,true).sessions.length,2);assert.equal(snapshot(ctx,true).selected,'a');
  statuses.set('b',{running:true,completionUnread:true,pendingInteraction:{kind:'approval',key:'r'}});assert.equal(snapshot(ctx,true).sessions[1].code,3);
  statuses.set('b',{running:false,completionUnread:true});assert.equal(snapshot(ctx,true).sessions[1].code,4);
  rows.b.retainedBy.mainView=1;assert.equal(snapshot(ctx,true).selected,null);
});
test('超过 512 条历史仍保留当前会话和最近会话，列表为空期间不误报',()=>{
  const {ctx,rows}=setup();delete rows.sub;
  for(let i=0;i<600;i++)rows['history'+i]={id:'history'+i,updatedAt:i+100,retainedBy:{}};
  const state=snapshot(ctx,true);
  assert.equal(state.sessions.length,512);assert.equal(state.selected,'a');
  assert.equal(state.sessions[0].id,'a');assert.equal(state.sessions[1].id,'history599');
  assert.ok(!state.sessions.some(r=>r.id==='history0'));
  ctx.sessions.list.getSnapshot=()=>({phase:'pending',ids:[],byId:{}});
  assert.equal(snapshot(ctx,true),null);
});
test('收命令后已失焦时不能打开、停止或批准旧前台会话',async()=>{
  const {ctx,events,statuses}=setup();
  statuses.set('a',{pendingInteraction:{kind:'approval',key:'r',answer:async()=>events.push('answer')}});
  for(const action of ['open','cancel','approve']) {
    assert.equal(await execute(ctx,{expiresAt:Date.now()+1000,instance:'p',action,session:'a',request:'r'},'p',true,()=>false),false);
  }
  assert.deepEqual(events,[]);
});
test('隐藏空白草稿不占六键，旧草稿打开命令不触发原生导航',async()=>{
  const {ctx,rows,events}=setup();
  rows.draft={id:'draft',title:'新会话',blank:true,updatedAt:99,retainedBy:{}};
  assert.deepEqual(snapshot(ctx,true).sessions.map(s=>s.id),['a','b']);
  assert.equal(await execute(ctx,{expiresAt:Date.now()+1000,instance:'p',action:'open',session:'draft'},'p',true),false);
  assert.deepEqual(events,[]);
  rows.a.retainedBy.mainView=0;rows.draft.retainedBy.mainView=1;
  assert.equal(snapshot(ctx,true).selected,null);
  // 原生确认首条消息后 blank 变为 false，才成为可切换会话。
  rows.draft.blank=false;
  assert.equal(snapshot(ctx,true).selected,'draft');
  assert.equal(snapshot(ctx,true).sessions.length,3);
  delete rows.draft;
  assert.equal(await execute(ctx,{expiresAt:Date.now()+1000,instance:'p',action:'open',session:'draft'},'p',true),false);
  assert.deepEqual(events,[]);
});
test('切会话使用 ID 并验证结果；不同页面实例不执行',async()=>{
  const {ctx,events}=setup();const c={expiresAt:Date.now()+2000,instance:'page',action:'open',session:'b'};
  assert.equal(await execute(ctx,c,'other',true),false);assert.deepEqual(events,[]);
  assert.equal(await execute(ctx,c,'page',true),true);assert.deepEqual(events,[['open','b']]);
});
test('批准绑定当前前台会话及准确请求，绝不允许永久授权',async()=>{
  const {ctx,statuses,events}=setup();statuses.set('a',{pendingInteraction:{kind:'approval',key:'r1',answer:async value=>events.push(value)}});
  const c={expiresAt:Date.now()+2000,instance:'page',action:'approve',session:'a',request:'r1'};
  assert.equal(await execute(ctx,c,'page',false),false);
  assert.equal(await execute(ctx,{...c,request:'old'},'page',true),false);
  assert.equal(await execute(ctx,{...c,session:'b'},'page',true),false);
  assert.equal(await execute(ctx,c,'page',true),true);assert.deepEqual(events,['allowed-once']);
});
test('后台取消、未知命令和删除会话不执行',async()=>{
  const {ctx,events}=setup();for(const [action,session,focus] of [['cancel','b',true],['cancel','a',false],['shell','a',true],['open','missing',true]])assert.equal(await execute(ctx,{expiresAt:Date.now()+2000,instance:'p',action,session},'p',focus),false);
  assert.deepEqual(events,[]);
});
test('六个同名会话按真实 ID 切换，失去焦点不能报告成功',async()=>{
  const {ctx,rows}=setup();delete rows.sub;
  for(let i=0;i<6;i++)rows['slot'+i]={id:'slot'+i,title:'同名',updatedAt:i,retainedBy:{}};
  ctx.uiWorkspace.openSession=id=>{for(const row of Object.values(rows))row.retainedBy.mainView=0;rows[id].retainedBy.mainView=1;};
  for(let i=0;i<6;i++){
    const id='slot'+i;
    assert.equal(await execute(ctx,{expiresAt:Date.now()+1500,instance:'p',action:'open',session:id},'p',true),true);
    assert.equal(snapshot(ctx,true).selected,id);
  }
  assert.equal(await execute(ctx,{expiresAt:Date.now()+1500,instance:'p',action:'open',session:'a'},'p',true,()=>false),false);
});


test('停止生成只在原生接口明确接受时成功，拒绝或缺失回执不误报', async () => {
  const {ctx,events}=setup();
  const command={expiresAt:Date.now()+2000,instance:'page',action:'cancel',session:'a'};
  assert.equal(await execute(ctx,command,'page',true),true);
  assert.deepEqual(events,[['cancel','a']]);
  for (const result of [{ok:false,error:{code:'unavailable'}},undefined]) {
    ctx.sessions.binding=()=>({session:{cancel:async()=>result}});
    assert.equal(await execute(ctx,command,'page',true),false);
  }
  ctx.sessions.binding=()=>({session:{cancel:async()=>{throw Error('connection lost')}}});
  await assert.rejects(execute(ctx,command,'page',true),/connection lost/);
});

test('拒绝仅作用于当前请求，已撤回的请求不能再批准或拒绝', async () => {
  const {ctx,statuses,events}=setup();
  const pending={kind:'approval',key:'r1',answerable:true,answer:async value=>events.push(value)};
  statuses.set('a',{pendingInteraction:pending});
  const command={expiresAt:Date.now()+2000,instance:'page',action:'deny',session:'a',request:'r1'};
  assert.equal(await execute(ctx,{...command,request:'stale'},'page',true),false);
  assert.equal(await execute(ctx,command,'page',true),true);
  assert.deepEqual(events,['rejected']);
  pending.answerable=false;
  for (const action of ['approve','deny']) assert.equal(await execute(ctx,{...command,action},'page',true),false);
  assert.deepEqual(events,['rejected']);
});

test('窗口定时器完全暂停时仍更新后台会话，插件卸载后停止轮询', async t => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<html><head></head><body></body></html>');
  const { ctx, rows } = setup();
  t.mock.method(dom.window.document, 'hasFocus', () => false);
  let dispose;
  ctx.on = (_, handler) => { dispose = handler; };
  t.after(() => { dispose?.(); dom.window.close(); });
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  t.after(() => { delete globalThis.document; });
  t.mock.method(globalThis, 'setInterval', () => 0);
  const snapshots = [];
  let completed;
  const done = new Promise(resolve => { completed = resolve; });
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const data = JSON.parse(opts.body);
    snapshots.push(data);
    if (data.sequence === 1) rows.a.running = true;
    if (data.sequence === 3) { dispose(); completed(); }
    await new Promise(resolve => setTimeout(resolve, 350));
    return { ok: true, json: async () => ({ command: null, backgroundPoll: true }) };
  });
  apply(ctx);
  await done;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(snapshots.map(s => [s.focused, s.sessions.find(r => r.id === 'a').code]),
    [[false, 1], [false, 2], [false, 2]]);
});
