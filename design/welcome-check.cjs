// 首次使用只测试隔离的模拟设备，不读取日常客户端配置。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),d=f.locator(".wel[open]");
  const button=(name,root=d)=>root.getByRole("button",{name,exact:true});
  const click=(name,root)=>button(name,root).click();
  const state=()=>page.evaluate(()=>[localStorage.getItem("ai-micro.design.v1"),localStorage.getItem("ai-micro.unified.v1.draft")]);
  const shot=async name=>{
    await page.mouse.move(2,2);
    assert.ok(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),name+" 引导溢出");
    if(dir)await page.screenshot({path:path.join(dir,"welcome-"+name+"-"+width+".png"),animations:"disabled"});
  };
  const start=()=>page.goto(origin+"/?desktop&welcome");
  const replay=async()=>{
    await click("设置",f);await click("通用设置",f);await click("首次使用指南",f);
    await click("开始设置");await click("预览键盘");await click("完成体验");
    await d.waitFor({state:"hidden"});
  };
  try{
    await start();await d.waitFor();await shot("connect");
    await click("跳过引导");await d.waitFor({state:"hidden"});
    assert.deepEqual(await state(),[null,null]);
    await start();await click("开始设置");await click("预览键盘");await click("试按闪电键");
    assert.match(await d.locator(".wel-result").innerText(),/跟随插件/);
    await click("上一步");await click("Codex");assert.ok(await button("预览键盘").isDisabled());
    for(const name of ["WorkBuddy","Claude Code","Codex","办公快捷键"])await click(name);
    await shot("choose");await click("预览键盘");
    const touch=d.locator('[data-key="TOUCH"]');
    await touch.dblclick();await d.locator(".wel-result").getByText("Claude Code",{exact:false}).waitFor();
    await shot("switch");
    await touch.click({clickCount:3});
    assert.equal(await d.locator(".wel-result").innerText(),"WorkBuddy");
    await click("模拟双击");await click("模拟三击");
    await d.locator('[data-key="K01"]').click();
    assert.match(await d.locator(".wel-result").innerText(),/第 1 个对话/);
    await click("上一步");await click("办公快捷键");await click("预览键盘");await click("加入草稿并编辑");
    await f.locator(".ps-save").waitFor();
    const draft=await state();
    assert.equal(draft[0],null);
    assert.deepEqual(JSON.parse(draft[1]).layout.layers.map(x=>x.name),["WorkBuddy","Claude Code","Codex"]);
    await replay();assert.deepEqual(await state(),draft);
    await click("保存到键盘",f);await f.locator(".ps-save").waitFor({state:"hidden"});
    const saved=await state();
    assert.equal(saved[1],null);assert.equal(JSON.parse(saved[0]).layout.layers[0].name,"WorkBuddy");
    await page.goto(origin+"/?desktop");await f.locator(".l-layer").first().waitFor();
    assert.equal(await d.count(),0);
    await start();await button("退出体验").waitFor();await page.keyboard.press("Escape");
    await d.waitFor({state:"hidden"});assert.deepEqual(await state(),saved);
    assert.deepEqual(errors,[]);
    console.log("跳过、单层试按、多层顺序、双击三击、手动保存、重看保护通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome"});
  try{await Promise.all([[1120,680],[800,560]].map(size=>run(browser,...size)));}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
