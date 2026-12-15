import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../plugins/deepseek/',import.meta.url));
// Harness 的客户端使用官方 ModuleLoader，不直接执行 ESM。凭据仅在本机安装时填入。
await build({entryPoints:[root+'client.js'],outfile:root+'client.bundle.js',bundle:true,format:'cjs',platform:'browser',target:'es2022',
  banner:{js:'window.__ModuleLoader__.load({id:"ai-micro-deepseek",factory:(require)=>{ const module={exports:{}}; const exports=module.exports;'},
  footer:{js:'return module.exports; }});'},
  plugins:[{name:'local-connection',setup(b){b.onResolve({filter:/^\.\/connection\.js$/},()=>({path:'connection',namespace:'local'}));
    b.onLoad({filter:/.*/,namespace:'local'},()=>({contents:"export const endpoint='http://127.0.0.1:27941'; export const token='__AI_MICRO_DEEPSEEK_TOKEN__';",loader:'js'}));}}]});
