// 只在隔离的本地原型里测试，所有输入和试按都不离开浏览器。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),root=f.locator(".tx-root"),field=root.locator("textarea");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const result=root.getByLabel("填入效果",{exact:true});
  const mappings=()=>f.locator(".gs-tabs button").evaluateAll(es=>es.map(e=>e.getAttribute("aria-description")));
  const shot=async name=>{
    await page.mouse.move(1,1);
    const area=await root.boundingBox();
    assert(area&&area.x>=0&&area.y>=0&&area.y+area.height<=height&&area.x+area.width<=width+1);
    assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),name+" 内容越界");
    if(dir)await page.screenshot({path:path.join(dir,"text-"+name+"-"+width+".png"),animations:"disabled"});
  };
  const literal="请检查这次修改。\n{{日期}} · {{时间}} · {{层名}}";
  const simple=async()=>{
    await field.waitFor();
    assert.equal(await root.locator("select,.sc-picker,.tx-chips,.tx-trigger").count(),0);
    assert.doesNotMatch(await root.innerText(),/插入变量|输入目标|当前 Agent 对话框|专注写作|实时对照/);
    assert.match(await root.innerText(),/仅填入光标处，不发送/);
    assert.equal(await result.count(),0);
  };
  try{
    for(const entry of ["A","B","C"]){
      await page.goto(origin+"/?desktop&text="+entry);await simple();
      assert.equal(await f.locator(".l-draft").count(),0);
      assert.doesNotMatch(await field.inputValue(),/{{/);
      if(entry!=="A")continue;
      await shot("A");
      await field.fill("甲".repeat(683));
      assert(await button("应用到草稿").isDisabled());
      await field.fill("  \n ");
      assert(await button("应用到草稿").isDisabled());
      assert(await button("预览").isDisabled());
      await field.fill(literal);
      await field.press("Control+Home");await field.press("ArrowRight");
      await click("预览");
      assert.equal(await result.textContent(),literal);
      assert(await field.isHidden());
      await shot("A-preview");
      await page.keyboard.press("Escape");await simple();
      assert.equal(await field.evaluate(el=>el.selectionStart),1);
      await click("预览");await click("编辑");
      assert.equal(await field.inputValue(),literal);
      await click("应用到草稿");
      assert.deepEqual(await mappings(),["跟随插件","文本输入","未分配"]);
      await click("试按");
      assert.match(await f.locator(".ps-trial").innerText(),/当前光标位置/);
      assert.equal(await f.getByLabel("试按结果").textContent(),literal);
      await click("完成");await click("文本输入");await simple();
      assert.equal(await field.inputValue(),literal);
      await click("返回上一级");
      assert(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes("请检查这次修改"));
      await click("撤销上一步");
      assert.equal(await f.locator(".l-draft").count(),0);
    }
    await page.goto(origin+"/?desktop");
    await f.locator('.l-board [data-key="K07"]').click();
    await click("双击");await click("搜索全部动作");
    const search=f.getByRole("searchbox",{name:"搜索动作"});
    for(const term of ["输入文本","输入提示词","prompt","文本输入"]){
      await search.fill(term);
      assert.equal(await f.locator(".combo-row").count(),1);
      assert.equal(await f.locator(".combo-row span").innerText(),"文本输入");
    }
    await search.press("Enter");await simple();
    assert.equal(await field.inputValue(),"");
    await field.press("Escape");await search.waitFor();
    await click("返回分类");await click("动作宏");
    assert.equal(await f.locator(".ml-root").getAttribute("data-variant"),"E");
    await click("文本");await simple();await field.fill(literal);
    await click("预览");assert.equal(await result.textContent(),literal);
    await click("确定步骤");await click("应用到草稿");await click("试按");
    assert((await f.getByLabel("试按结果").textContent()).includes(literal));
    await page.goto(origin+"/?desktop");
    await f.locator(".l-layer").nth(3).click();
    await f.locator('.l-board [data-key="K07"]').click();
    await click("双击");await click("文本输入");await simple();
    await shot("A-empty");
    await field.fill("普通文字");await click("应用到草稿");await click("试按");
    assert.match(await f.locator(".ps-trial").innerText(),/当前光标位置/);
    assert.equal(await f.getByLabel("试按结果").innerText(),"普通文字");
    assert.deepEqual(errors,[]);
    console.log("简洁输入、旧链接、预览、光标位置、搜索、撤销、通用层及宏原文通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
