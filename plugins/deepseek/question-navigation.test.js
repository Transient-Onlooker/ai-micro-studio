import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createQuestionNavigator} from './question-navigation.js';

function setup({multi=false,count=1}={}) {
  const dom=new JSDOM('<html><head></head><body><button id="sidebar">归档</button><main></main></body></html>',{pretendToBeVisual:true});
  const doc=dom.window.document;
  dom.window.HTMLElement.prototype.getClientRects=function(){return this.isConnected&&!this.closest('[hidden]')?[{}]:[];};
  const pending={kind:'question',sessionId:'s',key:'request:1',questions:Array.from({length:count},(_,i)=>({question:`第${i}题`,multiSelect:multi,options:[{label:'天气'},{label:'行程'},{label:'其他'}]})),snapshot:()=>({closed:false,channel:'waterfall'})};
  const rows={s:{id:'s',retainedBy:{mainView:1}},other:{id:'other',retainedBy:{}}};
  const ctx={sessions:{list:{getSnapshot:()=>({phase:'ready',ids:Object.keys(rows),byId:rows})}},uiSession:{sessionStatus:{getSnapshot:()=>new Map([['s',{pendingInteraction:pending}]])}}};
  let index=0,submissions=0,sidebarClicks=0,selected=[];
  doc.querySelector('#sidebar').onclick=()=>sidebarClicks++;
  function render(){
    doc.querySelector('main').innerHTML=`<div data-question-key="request:1"><section><div data-question-scroll><h2 id="question-request:1-${index}">题目</h2><div role="${multi?'group':'radiogroup'}">${pending.questions[index].options.map((o,i)=>`<div data-option-row><button role="${multi?'checkbox':'radio'}" aria-checked="false" data-index="${i}">${o.label}</button><button class="expand">展开描述</button></div>`).join('')}</div><textarea></textarea></div><footer><button id="skip">跳过</button><button id="submit" disabled>提交</button></footer></section></div>`;
    for(const b of doc.querySelectorAll('[data-option-row] > button[role]')) b.onclick=()=>{
      const n=Number(b.dataset.index);
      selected=multi?(selected.includes(n)?selected.filter(x=>x!==n):[...selected,n]):[n];
      for(const option of doc.querySelectorAll('button[role]'))option.setAttribute('aria-checked',String(selected.includes(Number(option.dataset.index))));
      doc.querySelector('#submit').disabled=!selected.length;
      if(!multi&&index<count-1){index++;selected=[];render();}
    };
    doc.querySelector('textarea').oninput=()=>{doc.querySelector('#submit').disabled=!doc.querySelector('textarea').value.trim();};
    doc.querySelector('#submit').onclick=()=>submissions++;
  }
  render();
  const nav=createQuestionNavigator(doc);nav.sync(ctx,true,'s');
  const command=(action,steps=0,overrides={})=>({action,steps,instance:'page',session:'s',request:'request:1',questionIndex:index,expiresAt:Date.now()+2000,...overrides});
  const act=(action,steps=0,overrides={},focus=()=>true)=>nav.execute(ctx,command(action,steps,overrides),focus);
  return {doc,ctx,pending,rows,nav,act,command,get submissions(){return submissions;},get sidebarClicks(){return sidebarClicks;},get selected(){return selected;},get index(){return index;}};
}
test('从侧边栏直接旋转只高亮问题选项，单选 K13 选中并提交',async()=>{
  const s=setup();s.doc.querySelector('#sidebar').focus();
  assert.equal(await s.act('question-move',2),true);
  assert.equal(s.doc.activeElement.textContent,'行程');assert.equal(s.submissions,0);assert.deepEqual(s.selected,[]);
  assert.equal(await s.act('question-confirm'),true);assert.deepEqual(s.selected,[1]);assert.equal(s.submissions,1);assert.equal(s.sidebarClicks,0);
  s.nav.dispose();assert.equal(s.doc.querySelector('[data-ai-micro-question-current]'),null);
});
test('隐藏或 inert 问题以及已离开目录的残留会话不能确认',async()=>{
  for(const attribute of ['hidden','inert','aria-hidden']) {
    const s=setup();s.doc.querySelector('main').setAttribute(attribute,'true');
    assert.equal(s.nav.sync(s.ctx,true,'s').index,null);
    assert.equal(await s.act('question-confirm'),false);assert.equal(s.submissions,0);s.nav.dispose();
  }
  const s=setup();
  s.ctx.sessions.list.getSnapshot=()=>({phase:'ready',ids:['other'],byId:s.rows});
  assert.equal(await s.act('question-confirm'),false);assert.equal(s.submissions,0);s.nav.dispose();
});
test('多选旋转不勾选，按下切换勾选，确认只提交已选结果',async()=>{
  const s=setup({multi:true});await s.act('question-move',1);await s.act('question-toggle');
  await s.act('question-move',1);await s.act('question-toggle');assert.deepEqual(s.selected,[0,1]);
  await s.act('question-toggle');assert.deepEqual(s.selected,[0]);assert.equal(s.submissions,0);
  assert.equal(await s.act('question-confirm'),true);assert.equal(s.submissions,1);assert.deepEqual(s.selected,[0]);
});
test('单选自动推进时一次确认不会提交下一题，旧题指令失效',async()=>{
  const s=setup({count:2});await s.act('question-move',1);
  assert.equal(await s.act('question-confirm'),true);assert.equal(s.index,1);assert.equal(s.submissions,0);
  assert.equal(await s.act('question-confirm',0,{questionIndex:0}),false);assert.equal(s.submissions,0);
  s.nav.sync(s.ctx,true,'s');await s.act('question-move',1);await s.act('question-confirm');assert.equal(s.submissions,1);
});
test('旧请求、后台、过期、切换会话、折叠和其他弹窗都不提交',async()=>{
  const s=setup();await s.act('question-move',1);
  assert.equal(await s.act('question-confirm',0,{request:'old'}),false);
  assert.equal(await s.act('question-confirm',0,{},()=>false),false);
  assert.equal(await s.act('question-confirm',0,{expiresAt:0}),false);
  s.rows.s.retainedBy.mainView=0;s.rows.other.retainedBy.mainView=1;
  assert.equal(await s.act('question-confirm'),false);
  s.rows.s.retainedBy.mainView=1;s.rows.other.retainedBy.mainView=0;
  const body=s.doc.querySelector('[data-question-scroll]');body.hidden=true;
  assert.equal(s.nav.sync(s.ctx,true,'s').index,null);assert.equal(await s.act('question-confirm'),false);body.hidden=false;
  const dialog=s.doc.createElement('div');dialog.setAttribute('role','dialog');s.doc.body.append(dialog);
  assert.equal(await s.act('question-confirm'),false);assert.equal(s.submissions,0);
});
test('文字入口留给用户输入，输入法组合期间拒绝提交，普通方向键不被接管',async()=>{
  const s=setup();await s.act('question-move',4);assert.equal(s.doc.activeElement.tagName,'TEXTAREA');
  assert.equal(await s.act('question-confirm'),true);assert.equal(s.submissions,0);
  const field=s.doc.activeElement;field.value='用户答案';field.dispatchEvent(new s.doc.defaultView.Event('input'));
  field.dispatchEvent(new s.doc.defaultView.CompositionEvent('compositionstart',{bubbles:true}));
  assert.equal(await s.act('question-confirm'),false);assert.equal(s.submissions,0);
  field.dispatchEvent(new s.doc.defaultView.CompositionEvent('compositionend',{bubbles:true}));
  const key=new s.doc.defaultView.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true});field.dispatchEvent(key);assert.equal(key.defaultPrevented,false);
  assert.equal(await s.act('question-confirm'),true);assert.equal(s.submissions,1);
});
test('鼠标选择后使用当前原生选项，不提交旧高亮',async()=>{
  const s=setup();await s.act('question-move',1);
  const third=s.doc.querySelector('[data-index="2"]');third.dispatchEvent(new s.doc.defaultView.Event('pointerdown',{bubbles:true}));third.focus();third.click();
  assert.equal(await s.act('question-confirm'),true);assert.deepEqual(s.selected,[2]);
});
test('等待原生选中回执；渲染延迟不提交旧答案，期间切会话则取消',async()=>{
  const s=setup();const first=s.doc.querySelector('[data-index="0"]');first.click();
  await s.act('question-move',2);
  const second=s.doc.querySelector('[data-index="1"]'),click=second.onclick;
  second.onclick=()=>setTimeout(click,70);
  const result=s.act('question-confirm');
  await new Promise(resolve=>setTimeout(resolve,35));assert.equal(s.submissions,0);
  assert.equal(await result,true);assert.deepEqual(s.selected,[1]);assert.equal(s.submissions,1);
  const other=setup();await other.act('question-move',1);
  const b=other.doc.querySelector('[data-index="0"]'),original=b.onclick;
  b.onclick=()=>{original();other.rows.s.retainedBy.mainView=0;other.rows.other.retainedBy.mainView=1;};
  assert.equal(await other.act('question-confirm'),false);assert.equal(other.submissions,0);
});
