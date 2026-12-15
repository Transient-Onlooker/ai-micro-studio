// npm 脚本在 macOS 使用 python3，在 Windows 优先 python；不更改全局 Python。
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('./build-cursor-plugin.py',import.meta.url));
const candidates=process.platform==='win32'?[['python',[]],['py',['-3']]]:[['python3',[]]];
for(const [command,args] of candidates){
 // GitHub Windows 等非中文环境的管道默认可能使用 cp1252，统一输出 UTF-8。
 const result=spawnSync(command,[...args,script],{stdio:'inherit',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 if(result.error?.code==='ENOENT')continue;
 if(result.error)throw result.error;
 process.exit(result.status??1);
}
throw Error('需要 Python 3 来构建 Cursor 插件');
