// 使用隔离的浏览器存储和模拟键盘。拖放、预演都不会触发系统动作。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 步骤列表","B 时间轴","C 积木","D 句子","E 组合列表"];
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),panel=f.locator(".ps-panel"),root=panel.locator(".ml-root");
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const row=i=>root.locator(".ml-step").nth(i);
  const values=()=>root.locator(".ml-value b").allTextContents();
  const undo=()=>click("撤销宏编辑");
  const shot=async name=>{
    await page.mouse.move(2,2);
    const area=await panel.boundingBox(),bar=await f.locator(".l-list").boundingBox();
    assert(area&&area.x>=0&&area.y>=0&&area.y+area.height<bar.y&&area.x+area.width<=width+1,name+" 面板溢出");
    assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),name+" 内容溢出");
    if(dir)await page.screenshot({path:path.join(dir,"macro-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    for(const mode of modes){
      await page.goto(origin+"/?desktop&macro="+mode[0]);
      await root.waitFor();
      assert.equal(await button(mode).getAttribute("aria-pressed"),"true");
      assert.equal(await button("双击").getAttribute("aria-pressed"),"true");
      assert.equal(await f.locator(".l-draft").count(),0);
      const initial=await values();
      assert.deepEqual(initial,["Ctrl + C","200 ms","Ctrl + V"]);
      await shot(mode[0]);
      await row(1).locator(".ml-value").click();
      const ms=root.getByRole("spinbutton");await ms.fill("5001");
      assert(await button("确定步骤").isDisabled());await click("500 ms");await click("确定步骤");
      assert.equal((await values())[1],"500 ms");
      if(["A","C","E"].includes(mode[0])){
        await row(1).hover();await row(1).getByRole("button",{name:"上移"}).click();
      }else await click("上移");
      assert.equal((await values())[0],"500 ms");
      await undo();assert.equal((await values())[1],"500 ms");
      await click("预演");assert(await button("应用到草稿").isDisabled());await click("停止");
      await undo();assert.deepEqual(await values(),initial);
    }
    // E 既能从行间插入，也可把底部动作拖到指定位置，移动已有行时按间隙计算新序号。
    const gap=i=>root.locator(".ml-gap").nth(i);
    const sample=await values();
    await page.mouse.move(1,1);
    assert.equal(await root.locator(".ml-tools:visible").count(),0);
    await gap(0).hover();assert.equal(await gap(0).locator(">button").evaluate(el=>getComputedStyle(el).opacity),"1");
    if(dir)await page.screenshot({path:path.join(dir,"macro-E-gap-"+width+".png"),animations:"disabled"});
    await click("在第 1 步后插入");await root.locator(".ml-insert").waitFor();
    await page.keyboard.press("Escape");assert.equal(await root.locator(".ml-insert").count(),0);
    await click("在第 1 步后插入");await click("插入等待");await click("500 ms");await click("确定步骤");
    assert.deepEqual(await values(),["Ctrl + C","500 ms","200 ms","Ctrl + V"]);
    await click(modes[0]);await click(modes[4]);await undo();assert.deepEqual(await values(),sample);
    await button("文本").dragTo(gap(1));await panel.getByRole("textbox",{name:"输入文本"}).fill("插在中间");await click("确定步骤");
    assert.deepEqual(await values(),["Ctrl + C","200 ms","插在中间","Ctrl + V"]);
    assert.match(await root.locator(".ml-meta").innerText(),/需 Studio/);await undo();
    await row(0).locator(".ml-grip").dragTo(gap(1));
    assert.deepEqual(await values(),["200 ms","Ctrl + C","Ctrl + V"]);await undo();
    await row(2).locator(".ml-grip").dragTo(row(0),{targetPosition:{x:42,y:6}});
    assert.deepEqual(await values(),["Ctrl + V","Ctrl + C","200 ms"]);await undo();
    await row(0).locator(".ml-grip").dragTo(row(2),{targetPosition:{x:42,y:27}});
    assert.deepEqual(await values(),["200 ms","Ctrl + V","Ctrl + C"]);await undo();
    await row(1).hover();await row(1).getByRole("button",{name:"复制步骤"}).click();
    assert.equal((await values()).length,4);
    await row(2).hover();await row(2).getByRole("button",{name:"删除步骤"}).click();
    assert.deepEqual(await values(),sample);
    await click(modes[2]);
    await button("等待").dragTo(row(1));
    await click("100 ms");await click("确定步骤");
    assert.deepEqual(await values(),["Ctrl + C","100 ms","200 ms","Ctrl + V"]);
    await undo();
    await row(0).locator(".ml-grip").dragTo(row(2));
    assert.deepEqual(await values(),["200 ms","Ctrl + V","Ctrl + C"]);
    await undo();
    await click("应用");await root.locator(".ap-recent").waitFor();await shot("apps");
    await click("计算器");
    assert.match(await root.locator(".ml-meta").innerText(),/需 Studio/);
    await click("文本");await panel.getByRole("textbox",{name:"输入文本"}).fill("示例输入");await click("确定步骤");
    const mixed=await values();assert.deepEqual(mixed.slice(-2),["计算器","示例输入"]);
    for(const mode of modes){await click(mode);assert.deepEqual(await values(),mixed);}
    await click("应用到草稿");assert.match(await button("双击").getAttribute("title"),/需 Studio/);
    await click("试按");assert.match(await f.getByLabel("试按结果").innerText(),/打开 计算器 → 输入 示例输入/);
    await click("完成");await click("动作宏");assert.deepEqual(await values(),mixed);
    await click("返回分类");await click("撤销上一步");
    assert.equal(await f.locator(".l-draft").count(),0);
    await click("动作宏");await root.locator(".ml-sample").click();
    await click("按键");await click("左 Ctrl");await click("K");await click("确定步骤");
    assert.equal((await values()).at(-1),"Ctrl + K");await undo();
    await click("预演");await f.getByText("预演完成，未发送按键").waitFor();
    await click("应用到草稿");await click("动作宏");
    assert.deepEqual(await values(),["Ctrl + C","200 ms","Ctrl + V"]);
    await click(modes[3]);
    for(let i=3;i<16;i++)await click("复制步骤");
    assert(await button("等待").isDisabled());assert(await button("复制步骤").isDisabled());
    await click(modes[4]);
    assert.equal(await root.locator(".ml-gap>button").count(),0);assert(await button("等待").isDisabled());
    await row(15).hover();await row(15).getByRole("button",{name:"删除步骤"}).click();
    assert.equal((await values()).length,15);
    assert.equal(await root.locator(".ml-gap>button").count(),14);
    await page.goto(origin+"/?desktop");
    await f.locator('.l-board [data-key="K07"]').click();await click("双击");await click("动作宏");
    assert.equal(await root.getAttribute("data-variant"),"E");
    assert.equal(await root.locator(".sc-picker").count(),0);
    assert.deepEqual(errors,[]);
    console.log("五种宏编辑、行间插入、双向拖放、预演、撤销、混合步骤、重开与上限通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
