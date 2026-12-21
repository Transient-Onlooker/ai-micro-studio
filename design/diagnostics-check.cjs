// 各场景只使用隔离浏览器中的模拟状态，不访问应用目录或键盘。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),d=f.locator(".ad-dialog[open]");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const state=()=>page.evaluate(()=>[localStorage.getItem("ai-micro.design.v1"),localStorage.getItem("ai-micro.unified.v1.draft")]);
  const scene=d.getByLabel("模拟场景");
  const enter=async()=>{await click("设置");await click("Agent 设置");await click("接入与诊断");await d.waitFor();};
  async function shot(name){
    await page.mouse.move(1,1);
    const b=await d.boundingBox();
    assert.ok(b&&b.x>=0&&b.x+b.width<=width+1&&b.y>=0&&b.y+b.height<=height+1);
    assert.ok(await d.locator(".ad-content").evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),name+" 面板溢出 "+width);
    if(dir)await page.screenshot({path:path.join(dir,"diagnosis-"+name+"-"+width+".png"),animations:"disabled"});
  }
  try{
    await page.goto(origin+"/?desktop");await f.locator(".ls-live").waitFor();
    await enter();await shot("default");
    assert.equal(await d.locator(".st-variants,.ad-foot").count(),0);
    assert.equal(await d.getAttribute("data-mode"),"A");
    await click("重新检测");await button("再次检测").waitFor();
    await click("关闭诊断");
    await page.goto(origin+"/?desktop&diagnosis=A");await d.waitFor();await shot("A");
    assert.equal(await d.locator(".ad-row").count(),3);
    await d.locator(".ad-row").filter({hasText:"Claude Code"}).click();
    await click("B 逐项检查");await shot("B");
    assert.equal(await d.locator("[data-result=ok]").count(),2);
    await click("模拟恢复权限");await button("再次检测").waitFor();
    await click("Codex");await scene.selectOption("plugin");
    assert.equal(await d.getByRole("button",{name:"接入设置"}).count(),0);
    assert.match(await d.locator(".ad-fix").innerText(),/ChatGPT/);
    await click("模拟启用插件");await button("再次检测").waitFor();
    await click("WorkBuddy");await scene.selectOption("focus");await shot("focus");
    assert.equal(await d.locator("[data-result=ok]").count(),4);
    await click("C 引导排查");await shot("C");
    await scene.selectOption("series");
    for(const action of ["模拟启动","模拟选好目录","模拟恢复权限","模拟打开会话","模拟切到前台"])await click(action);
    await button("再次检测").waitFor();await shot("ready");
    await click("返回 Agent 设置");await click("接入与诊断");
    assert.equal(await scene.inputValue(),"ok");
    await click("接入设置");await f.locator(".app #config").waitFor();
    await f.locator(".app #config .back").click();
    assert.deepEqual(await state(),[null,null]);
    for(const mode of ["A","B","C"]){
      await page.goto(origin+"/?desktop&diagnosis="+mode);
      await f.locator('.ad-dialog[data-mode='+mode+'][open]').waitFor();
      await page.keyboard.press("Escape");await d.waitFor({state:"hidden"});
    }
    await page.goto(origin+"/?desktop&welcome");await click("跳过引导");await enter();
    await click("重新检测");await d.getByRole("button",{name:"添加层",exact:true}).click();
    await f.getByLabel("WorkBuddy 键位预览").waitFor();await click("取消");
    await click("添加层");await f.getByLabel("办公快捷键 键位预览").waitFor();
    await click("取消");assert.deepEqual(await state(),[null,null]);assert.deepEqual(errors,[]);
    console.log("诊断三版、插件边界、连续恢复、K11、接入设置、预选新增层与取消通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome"});
  try{await Promise.all([[1120,680],[800,560]].map(size=>run(browser,...size)));}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
