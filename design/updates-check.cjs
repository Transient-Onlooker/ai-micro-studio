// 仅访问本地预览。版本、联网和 USB 场景均为模拟数据。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(8500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),d=f.locator(".preview-device[open]");
  const button=name=>(["取消","完成","蓝牙","断开"].includes(name)?d:f).getByRole("button",{name,exact:true}),click=name=>button(name).click();
  const status=t=>d.locator(".pd-line").getByText(t,{exact:true}).waitFor();
  const visit=mode=>page.goto(origin+"/?desktop&updates="+mode);
  const storage=()=>page.evaluate(()=>["ai-micro.design.v1","ai-micro.unified.v1.draft"].map(k=>localStorage.getItem(k)));
  async function shot(name){
    await page.mouse.move(1,1);
    if(name!=="notice")assert.ok(await d.evaluate(el=>el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1),name+" 溢出");
    if(dir)await page.screenshot({path:path.join(dir,"updates-"+name+"-"+width+".png"),animations:"disabled"});
  }
  try{
    await visit("notice");await button("2 项更新").waitFor();await shot("notice");
    const before=await storage();
    await click("2 项更新");await status("发现新版本");await shot("app");
    await click("检查更新");await status("正在检查更新…");await status("发现新版本");
    await click("更新软件");await click("取消");await click("更新软件");await click("确认更新");
    await status("正在安装软件");await page.keyboard.press("Escape");await d.waitFor();
    await status("更新完成");await click("完成");await click("固件可更新");
    await status("发现新版本");await shot("firmware");
    await click("蓝牙");assert.equal(await button("更新固件").count(),0);
    await click("切换到 USB");await click("更新固件");await shot("confirm");await click("确认更新");
    await click("断开");await status("USB 已断开，更新中止");
    await click("重新连接 USB");await click("重试更新");await click("确认更新");
    await status("正在写入固件");await shot("writing");await status("键盘重启中，正在核对版本");
    await click("断开");await status("等待核对固件版本");await shot("pending");await click("重新连接 USB");
    await click("核对版本");await status("更新完成");await shot("done");await click("完成");
    assert.equal(await f.locator(".pd-alert").count(),0);
    assert.equal(await f.locator(".pd-gear").getAttribute("data-notify"),"false");
    await click("通用设置");await f.locator(".st-center .st-check").click();await click("设备固件");await status("已是最新版本");
    assert.deepEqual(await storage(),before);
    await page.goto(origin+"/?desktop");await click("设置");await click("通用设置");await f.locator(".st-center .st-check").click();await click("设备固件");await d.waitFor();
    await d.getByText("USB 已连接").waitFor();await shot("device");
    assert.equal(await d.locator(".l-toggle").count(),0);
    await click("稍后");await click("通用设置");await f.locator(".st-check").click();
    await d.getByText("AI Micro Studio",{exact:true}).waitFor();
    await visit("app&fault=network");await click("更新软件");await click("确认更新");
    await status("下载未完成");await shot("failed");await click("重试更新");await click("确认更新");
    await click("取消下载");await status("发现新版本");
    await visit("firmware");await click("更新固件");await click("确认更新");
    await status("更新完成");assert.match(await d.innerText(),/运行版本已核对/);
    assert.deepEqual(errors,[]);
    console.log("更新提示、双入口、取消、软件重启、USB 断线与重试、版本回读、网络故障和配置保护通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome"});
  try{await Promise.all([[1120,680],[800,560]].map(size=>run(browser,...size)));}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
