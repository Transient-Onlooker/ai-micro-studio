// 在新目录中创建最小插件，不修改工程入口、用户配置或既有插件。
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildSync } from "esbuild";

const [id, name, runtime="native"] = process.argv.slice(2);
const root=fileURLToPath(new URL("../",import.meta.url));
const code=buildSync({entryPoints:[join(root,"src/compactLayout.ts")],bundle:true,format:"esm",write:false}).outputFiles[0];
const {validCommunityId}=await import("data:text/javascript;base64,"+Buffer.from(code.contents).toString("base64"));
if(!id || !validCommunityId(id) || !name?.trim() || [...name].length>64 || name.trim()!==name ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) || !["native","external"].includes(runtime)){
  throw Error('用法 npm run plugin:new -- my-ide "My IDE" [native|external]，ID 必须是未保留的小写标识');
}
const dir=join(root,"plugins",id);
await mkdir(dir);
const json=(file,value)=>writeFile(join(dir,file),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
await json("manifest.json",{id,name,version:"0.1.0",author:"Community",sdkVersion:"0.2",
  capabilities:{sessions:true,sessionStatus:true,openSession:true}});
if(runtime==="native"){
  for(const file of ["studio.json","adapter.rs"])await copyFile(join(root,"docs/plugin-template",file),join(dir,file));
}else{
  await json("studio.json",{runtime,setup:"请运行对应的外部适配器，保存并切换到本层后配对。"});
}
await writeFile(join(dir,"README.md"),"# "+name+"\n\n请补充真实支持范围、安装与卸载、权限、平台及可复现的测试结果。\n",{flag:"wx"});
console.log("已创建 plugins/"+id+"，开发流程见 docs/plugins.md。");
