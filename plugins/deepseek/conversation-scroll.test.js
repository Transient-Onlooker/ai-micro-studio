import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {execute} from './client.js';

function setup() {
  const dom=new JSDOM('<button id="sidebar">侧栏</button><div data-conversation-content data-conversation-session="s"><div data-conversation-scroll><div data-chat-flow></div><div data-composer-seat><textarea></textarea><div data-question-scroll></div></div></div></div>',{pretendToBeVisual:true});
  const doc=dom.window.document;
  dom.window.HTMLElement.prototype.getClientRects=function(){return this.isConnected&&!this.closest('[hidden]')?[{}]:[];};
  const bodies=doc.querySelector('[data-conversation-scroll]'), events=[];
  bodies.scrollTop=500;
  bodies.scrollBy=({top,behavior})=>{events.push(['scroll',top,behavior]);bodies.scrollTop=Math.max(0,Math.min(1000,bodies.scrollTop+top));};
  bodies.addEventListener('wheel',()=>events.push(['intent']));
  const rows={s:{id:'s',retainedBy:{mainView:1}}};
  const ctx={sessions:{list:{getSnapshot:()=>({phase:'ready',ids:Object.keys(rows),byId:rows})}},uiSession:{sessionStatus:{getSnapshot:()=>new Map()}}};
  const act=(overrides={},focus=()=>true)=>execute(ctx,{action:'conversation-scroll',session:'s',instance:'p',steps:-1,expiresAt:Date.now()+1000,...overrides},'p',true,focus,null,doc);
  return {doc,bodies,rows,events,act};
}
test('侧栏或输入框有焦点时只滚正文，保留草稿焦点和问题区域',async()=>{
  const s=setup();
  for(const selector of ['#sidebar','textarea']) {
    const el=s.doc.querySelector(selector);el.focus();if(selector==='textarea')el.value='未发送草稿';
    assert.equal(await s.act(),true);assert.equal(s.doc.activeElement,el);
  }
  assert.equal(s.bodies.scrollTop,260);assert.equal(s.doc.querySelector('textarea').value,'未发送草稿');
  assert.equal(s.doc.querySelector('[data-question-scroll]').scrollTop,0);
  assert.deepEqual(s.events,[['intent'],['scroll',-120,'instant'],['intent'],['scroll',-120,'instant']]);
  assert.equal(await s.act({steps:2}),true);assert.equal(s.bodies.scrollTop,500);
  s.bodies.scrollTop=0;assert.equal(await s.act(),true);assert.equal(s.bodies.scrollTop,0);
});
test('后台、会话变化、过期和非法步数不滚动',async()=>{
  for(const args of [{session:'missing'},{instance:'old'},{expiresAt:Date.now()-1},{steps:0},{steps:33},{steps:0.5}]) {
    const s=setup();assert.equal(await s.act(args),false);assert.deepEqual(s.events,[]);
  }
  const s=setup();assert.equal(await s.act({},()=>false),false);assert.deepEqual(s.events,[]);
  s.rows.s.retainedBy.mainView=0;assert.equal(await s.act(),false);assert.deepEqual(s.events,[]);
});
test('弹窗、隐藏正文、其他会话和多个可见正文均不误滚',async()=>{
  for(const change of [
    s=>s.doc.body.insertAdjacentHTML('beforeend','<div role="dialog">设置</div>'),
    s=>s.bodies.setAttribute('hidden',''),
    s=>s.bodies.parentElement.dataset.conversationSession='other',
    s=>s.doc.body.append(s.bodies.parentElement.cloneNode(true)),
    s=>s.doc.querySelector('[data-chat-flow]').remove(),
  ]) {const s=setup();change(s);assert.equal(await s.act(),false);assert.deepEqual(s.events,[]);}
});
test('阅读意图触发页面切换后，不再执行旧页面滚动',async()=>{
  const s=setup();s.bodies.addEventListener('wheel',()=>{s.rows.s.retainedBy.mainView=0;});
  assert.equal(await s.act(),false);assert.deepEqual(s.events,[['intent']]);assert.equal(s.bodies.scrollTop,500);
});
