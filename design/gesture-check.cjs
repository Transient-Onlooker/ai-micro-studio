// 仅用鼠标操作独立的模拟设备。验证切换呈现方式不会改变绑定、编辑位置或正在填写的内容。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || "playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const evidence=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 双行标签","B 微型键帽","C 纵向列表","D 盘内选择"];

async function check(browser,width,height) {
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  page.setDefaultTimeout(6000);
  const f=page.frameLocator("#studio"), panel=f.locator(".ps-panel");
  const key=id=>f.locator('[data-key="'+id+'"]').click();
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const values=()=>panel.locator(".gs-value").allTextContents();
  const pick=async name=>{
    await click(name);
    assert.equal(await panel.getAttribute("data-gesture"),name[0]);
    assert.equal(await button(name).getAttribute("aria-pressed"),"true");
  };
  const inspect=async name=>{
    const box=await panel.boundingBox(),dial=await panel.locator(".orbit").boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=width+1 && box.y>=0 && box.y+box.height<=height+1);
    assert.ok(dial.width>=194,"指令盘被挤压 "+dial.width);
    const hit=await panel.locator(".gs-tabs button,.orbit button,.gs-picker button").evaluateAll(buttons=>buttons.every(b=>{
      const rect=b.getBoundingClientRect();
      const hit=b.ownerDocument.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
      return b.contains(hit);
    }));
    assert.ok(hit,"按钮被遮挡 "+name);
    if(evidence){
      await page.mouse.move(2,2);
      await page.screenshot({path:path.join(evidence,"gestures-"+name+"-"+width+".png"),animations:"disabled"});
    }
  };
  try {
    await page.goto(origin+"/?desktop&gesture");
    await key("K07");
    assert.deepEqual(await values(),["跟随插件","未分配","未分配"]);
    await click("双击");await click("系统控制");await click("静音切换");
    const expected=["跟随插件","静音切换","未分配"];
    for(const mode of modes){
      await pick(mode);
      assert.deepEqual(await values(),expected);
      assert.equal(await button("双击").getAttribute("aria-pressed"),"true");
      await inspect(mode[0]);
      for(const gesture of ["长按","单击","双击"]){
        await click(gesture);
        assert.equal(await button(gesture).getAttribute("aria-pressed"),"true");
        await panel.locator(".combo-home").waitFor();
      }
      await click("试按");
      assert.equal(await f.getByLabel("试按结果").innerText(),"静音切换");
      await click("完成");
      await click("长按");await click("应用程序");
      await click("微信");
      assert.deepEqual(await values(),["跟随插件","静音切换","打开 微信"]);
      await click("撤销上一步");
      assert.deepEqual(await values(),expected);
      await click("双击");
    }
    await click("长按");await click("应用程序");
    await f.getByRole("button",{name:/^手动填写应用路径/}).click();
    const input=f.locator(".combo-input textarea");
    await input.fill("C:\\Windows\\notepad.exe");
    for(const mode of modes){
      await pick(mode);
      assert.equal(await input.inputValue(),"C:\\Windows\\notepad.exe");
    }
    await click("应用到草稿");await click("试按");
    assert.match(await f.getByLabel("试按结果").innerText(),/notepad.exe/);
    await click("完成");await click("关闭按键设置");
    for(const id of ["JOY","ENC","TOUCH","K01"]){
      await key(id);await panel.waitFor();
      assert.equal(await panel.locator(".gs-picker").count(),0);
      if(id==="JOY")await click("右");
      if(id==="ENC")await click("逆时针");
    }
    await click("功能");
    for(const mode of modes){
      await pick(mode);
      assert.deepEqual(await values(),["未分配","未分配","未分配"]);
      await inspect("upper-"+mode[0]);
    }
    await click("会话");
    assert.equal(await panel.locator(".gs-tabs").count(),0);
    await key("K07");
    assert.equal(await panel.getAttribute("data-gesture"),"D");
    assert.deepEqual((await values()).slice(0,2),expected.slice(0,2));
    // 同一模拟设备、同一份草稿。常规预览固定为 A，不读取或覆盖对比窗口的选择。
    assert.deepEqual(await values(),["跟随插件","静音切换","启动应用"]);
    // 模拟器跨页仅保留本机动作引用，程序路径只存在当次页面内。
    const draft=["跟随插件","静音切换","需要重新绑定"];
    await page.goto(origin+"/?desktop");await key("K07");
    assert.equal(await panel.getAttribute("data-gesture"),"A");
    assert.equal(await panel.locator(".gs-picker").count(),0);
    assert.deepEqual(await values(),draft);
    for(const name of ["单击","双击","长按"]){
      await click(name);
      assert.equal(await button(name).getAttribute("aria-pressed"),"true");
      assert.deepEqual(await values(),draft);
    }
    await inspect("default");
    await key("K10");
    const initial=await values();
    assert.deepEqual(initial,["跟随插件","未分配","未分配"]);
    assert.match(await button("单击").getAttribute("title"),/Codex Micro/);
    await inspect("follow-K10");
    await click("高级操作");
    const command=panel.getByRole("textbox",{name:"执行命令"});
    await command.waitFor();
    assert.equal(await panel.locator(".combo-row").count(),0);
    assert(await command.evaluate(e=>e===e.ownerDocument.activeElement));
    assert(await button("应用到草稿").isDisabled());
    await page.mouse.move(2,2);
    if(evidence)await page.screenshot({path:path.join(evidence,"advanced-K10-"+width+".png"),animations:"disabled"});
    await command.fill("echo preview");await click("返回上一级");
    await panel.locator(".orbit").waitFor();assert.deepEqual(await values(),initial);
    await click("高级操作");await command.press("Escape");await panel.locator(".orbit").waitFor();
    await click("搜索全部动作");
    const query=panel.getByRole("searchbox",{name:"搜索动作"});
    await query.fill("执行命令");await query.press("Enter");
    await command.press("Escape");assert.equal(await query.inputValue(),"执行命令");
    await query.press("Enter");await command.fill("echo preview");await click("应用到草稿");
    await click("高级操作");assert.equal(await command.inputValue(),"echo preview");
    await click("返回上一级");await click("恢复跟随插件");assert.deepEqual(await values(),initial);
    const disable=button("停用此动作");
    await click("双击");assert.equal(await disable.count(),0);
    await click("长按");assert.equal(await disable.count(),0);
    await click("单击");await click("系统控制");await click("静音切换");
    await inspect("override-K10");
    assert.equal(await panel.locator(".combo-access").getByRole("button",{name:"停用此动作"}).count(),1);
    await disable.click();assert.deepEqual(await values(),["已停用",...initial.slice(1)]);
    assert.equal(await disable.count(),0);
    await click("恢复跟随插件");assert.deepEqual(await values(),initial);
    await disable.click();await click("撤销上一步");assert.deepEqual(await values(),initial);
    await key("K01");await click("功能");
    assert.equal(await panel.locator(".gs-picker").count(),0);
    assert.deepEqual(await values(),["未分配","未分配","未分配"]);
    await click("会话");
    await page.goto(origin+"/?desktop&gesture");await key("K07");
    assert.equal(await panel.getAttribute("data-gesture"),"D");
    assert.deepEqual(await values(),draft);
    assert.deepEqual(errors,[]);
    console.log("四种按法布局通过",width,height);
  } finally {await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>check(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
