const {test}=require('node:test');const assert=require('node:assert/strict');const {cursorAgentsDom}=require('./agents-dom.cjs');
function fixture(){let panes=[],active=null,focus=true,mode=true;const node=id=>({getClientRects:()=>[{}],closest:()=>null,getAttribute:()=>id});global.document={body:{getAttribute:()=>mode?'true':null},activeElement:{closest:()=>active},hasFocus:()=>focus,querySelectorAll:()=>panes};return{node,set(o){({panes=panes,active=active,focus=focus,mode=mode}=o);}};}
test('Agents 快照以真实pane身份确认六个同名会话，不依赖侧栏',()=>{const f=fixture(),rows=Array.from({length:6},(_,i)=>({id:'id-'+i,title:'same'}));for(const r of rows){f.set({panes:[f.node(r.id)]});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,r.id);}assert.equal(cursorAgentsDom('open','id-0',rows,Date.now()+2000),false);});
test('Agents 多窗格焦点不明确不猜，未知身份与IDE不通过',()=>{const f=fixture(),rows=[{id:'a'},{id:'b'}];f.set({panes:[f.node('a'),f.node('b')]});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,null);f.set({active:f.node('b')});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,'b');f.set({active:null,panes:[f.node('unknown')]});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,null);f.set({focus:false});assert.equal(cursorAgentsDom('snapshot',null,rows,0).focused,false);f.set({mode:false});assert.throws(()=>cursorAgentsDom('snapshot',null,rows,0));});
test('已知与未知窗格并存，不能把未知焦点或不明确焦点误报为已知会话',()=>{
 const f=fixture(),rows=[{id:'a'}],unknown=f.node('unknown');
 f.set({panes:[f.node('a'),unknown]});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,null);
 f.set({active:unknown});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,null);
 f.set({active:f.node('a')});assert.equal(cursorAgentsDom('snapshot',null,rows,0).selected,'a');
});
