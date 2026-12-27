const vscode=require('vscode');
const {adapter}=require('./adapter.cjs');
const {start}=require('./bridge.cjs'); // 打包脚本从 shared 复制。
async function activate(context){
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,5);status.text='AI Micro';status.show();context.subscriptions.push(status);
  try{
    const api=adapter(vscode,await vscode.commands.getCommands(true));
    context.subscriptions.push(start('cursor',api,error=>{status.text=error?'AI Micro · Waiting':'AI Micro · 6 Sessions';status.tooltip=error||'6 session keys connected; configure the bottom 7 function keys in AI Micro Studio';}));
  }catch(e){status.text='AI Micro · Incompatible API';status.tooltip=String(e.message);}
}
module.exports={activate};
