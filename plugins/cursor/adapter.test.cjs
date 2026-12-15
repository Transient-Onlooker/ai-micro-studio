const {test}=require('node:test');const assert=require('node:assert/strict');const {adapter}=require('./adapter.cjs');
test('六个同名会话分别按 ID 打开并确认唯一前台选中',async()=>{
 let selected=[],multi=false,opened=[];
 const v={workspace:{workspaceFolders:[]},window:{state:{focused:true}},commands:{async executeCommand(cmd,id){if(cmd==='composer.openComposer'){opened.push(id);selected=multi?[id,'other']:[id];}return selected;}}};
 const api=adapter(v,['composer.openComposer','composer.getOrderedSelectedComposerIds']);
 const rows=Array.from({length:6},(_,i)=>({id:`s${i}`,title:'同名',project:''}));
 for(const row of rows){assert.equal(await api.open(row.id,rows,Date.now()+1000),true);assert.equal((await api.snapshot(rows)).selected,row.id);}
 assert.deepEqual(opened,rows.map(r=>r.id));multi=true;
 assert.equal(await api.open('s0',rows,Date.now()+20),false);
 assert.equal((await api.snapshot(rows)).selected,null);
});
