const vscode=require('vscode');
const {adapter}=require('./adapter.cjs');
const {start}=require('./bridge.cjs'); // 打包脚本从 shared 复制。
async function activate(context){
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,5);status.text='AI Micro';status.show();context.subscriptions.push(status);
  try{
    const api=adapter(vscode,await vscode.commands.getCommands(true));
    context.subscriptions.push(start('cursor',api,error=>{status.text=error?'AI Micro · 待连接':'AI Micro · 六会话';status.tooltip=error||'六个会话键已接入；下排七个功能键在 AI Micro Studio 中配置';}));
  }catch(e){status.text='AI Micro · 接口不兼容';status.tooltip=String(e.message);}
}
module.exports={activate};
