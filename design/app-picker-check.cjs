// 独立模拟器：只允许加载本机预览，不读取电脑应用或窗口。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const evidence=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 最近列表","B 图标网格","C 窗口预览","D 组合"];

async function test(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.setDefaultTimeout(5000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"), panel=f.locator(".ps-panel");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const search=panel.getByLabel("搜索应用",{exact:true});
  const mappings=()=>panel.locator(".gs-tabs button").evaluateAll(all=>all.map(el=>el.getAttribute("aria-description")));
  const list=panel.locator(".ap-scroll");
  try{
    for(const mode of modes){
      await page.goto(origin+"/?desktop&apps="+mode[0]);
      await search.waitFor();
      assert.equal(await button(mode).getAttribute("aria-pressed"),"true");
      assert.equal(await button("双击").getAttribute("aria-pressed"),"true");
      assert.equal(await f.locator(".l-draft").count(),0);
      const initial=await mappings();
      const board=await f.locator(".l-board").boundingBox();
      await page.mouse.move(2,2);
      const area=await panel.boundingBox(),bar=await f.locator(".l-list").boundingBox();
      assert(area.y>=0 && area.y+area.height<bar.y && area.x+area.width<=width+1);
      assert(await list.evaluate(el=>el.clientWidth>=el.scrollWidth));
      if(mode[0]==="C"||mode[0]==="B"&&width>=1120)assert(await list.evaluate(el=>el.clientHeight+1>=el.scrollHeight));
      if(evidence)await page.screenshot({path:path.join(evidence,"app-picker-"+mode[0]+"-"+width+".png"),animations:"disabled"});
      if(mode[0]==="D"){
        assert.equal(await panel.locator(".ap-filters").count(),0);
        assert.equal(await list.locator(".ap-recent button").count(),3);
        const names=await list.locator(".ap-item>span>span").allTextContents();
        assert.equal(names.length,12);
        assert.deepEqual(names,[...names].sort(new Intl.Collator("zh-CN",{numeric:true,sensitivity:"base"}).compare));
        if(width>=1120)assert(await list.evaluate(el=>el.clientHeight+1>=el.scrollHeight));
        await search.fill("jsq");
        assert.equal(await list.locator(".ap-recent").count(),0);
        assert.equal(await list.locator(".ap-item").count(),1);
        await search.fill("");
      }
      if(mode[0]==="B"){
        await click("开发");assert.equal(await button("计算器").count(),0);
        await click("工具");
      }
      if(mode[0]==="C"){
        assert.equal(await list.locator(".ap-window").count(),4);
        await click("全部应用");assert.equal(await list.locator(".ap-item").count(),12);
        await click("返回窗口");
      }
      await click("计算器");
      assert.deepEqual(await mappings(),[initial[0],"打开 计算器",initial[2]]);
      assert.deepEqual(await f.locator(".l-board").boundingBox(),board);
      await click("试按");assert.equal(await f.getByLabel("试按结果").innerText(),"打开 计算器");
      await click("完成");await click("应用程序");
      assert.equal(await button("计算器").getAttribute("aria-pressed"),"true");
      if(mode[0]==="D"){
        assert.equal(await list.locator(".ap-recent button").first().getAttribute("aria-label"),"最近选择 · 计算器");
      }
      await click(modes[0]);
      assert.equal(await list.locator(".ap-item").first().getAttribute("aria-label"),"计算器");
      await search.fill("vscode");
      for(const pick of modes){
        await click(pick);
        assert.equal(await search.inputValue(),"vscode");
        assert.equal(await list.locator(".ap-item").count(),1);
      }
      await search.press("Enter");
      assert.deepEqual(await mappings(),[initial[0],"打开 Visual Studio Code",initial[2]]);
      await click("撤销上一步");assert.equal((await mappings())[1],"打开 计算器");
      await click("撤销上一步");assert.deepEqual(await mappings(),initial);
      await click("应用程序");await search.fill("不存在xyz");
      await panel.locator(".ap-empty").waitFor();
      await click("手动填写应用路径");
      await panel.locator(".combo-input textarea").fill("invalid");
      assert(await button("应用到草稿").isDisabled());
      await click("返回上一级");await click("打开网址");await click("返回上一级");
      await search.fill("wechat");await search.press("Escape");
      assert.equal(await search.inputValue(),"");
      await search.press("Escape");await panel.locator(".combo-home").waitFor();
      assert.deepEqual(await mappings(),initial);
    }
    await page.goto(origin+"/?desktop");
    await f.locator('.l-board [data-key="K07"]').click();
    await click("双击");await click("应用程序");
    assert.equal(await panel.locator(".ap-switch").count(),0);
    await panel.locator(".ap-recent").waitFor();
    const before=await mappings();
    async function browse(name){
      const [chooser]=await Promise.all([page.waitForEvent("filechooser"),click("浏览本机")]);
      await chooser.setFiles(name?{name,mimeType:"application/octet-stream",buffer:Buffer.alloc(0)}:[]);
    }
    await browse("");assert.deepEqual(await mappings(),before);
    await browse("sample.txt");await panel.getByRole("alert").waitFor();
    assert.deepEqual(await mappings(),before);
    await browse("示例工具.exe");
    assert.equal((await mappings())[1],"打开 示例工具.exe");
    await click("试按");assert.equal(await f.getByLabel("试按结果").innerText(),"打开 示例工具.exe");await click("完成");
    await click("撤销上一步");assert.deepEqual(await mappings(),before);
    await click("应用程序");
    await click("最近选择 · 示例工具.exe");assert.equal((await mappings())[1],"打开 示例工具.exe");
    await click("撤销上一步");
    await f.locator('.l-board [data-key="ENC"]').click();
    await click("按下");await click("应用程序");await click("GitHub Desktop");
    assert.equal(await button("按下").getAttribute("aria-description"),"打开 GitHub Desktop");
    await click("撤销上一步");
    assert.deepEqual(errors,[]);
    console.log("四种选择器、最近选择、按名称排序、浏览本机、搜索、按法独立、试按和撤销均通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>test(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
