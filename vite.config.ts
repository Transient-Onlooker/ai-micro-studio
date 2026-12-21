import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  // 分层编辑器与设计预览共用组件。真实入口只允许设备桥，不包含演示状态或模拟升级。
  plugins: [react(),{
    name:"studio-live-device",
    enforce:"pre",
    resolveId(id,importer){
      if(!importer?.replaceAll("\\","/").includes("/design/"))return;
      const modules:Record<string,string>={"./simulator":"studioLive.ts","./AgentDiagnostics":"LiveDiagnostics.tsx","./DevicePanel":"LiveUpdates.tsx"};
      if(Object.hasOwn(modules,id))return this.resolve("../src/"+modules[id],importer,{skipSelf:true});
    },
    generateBundle(){
      for(const id of this.getModuleIds())if(/\/design\/(simulator\.ts|DevicePanel\.tsx|AgentDiagnostics\.tsx)$/.test(id))
        this.error("正式入口包含模拟模块 "+id);
    },
  }],
  server: { port: 14320, strictPort: true },
  clearScreen: false,
});
