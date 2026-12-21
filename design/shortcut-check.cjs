// 使用隔离的浏览器和模拟设备。既有快捷键和系统动作不会实际执行。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const output=process.env.AI_MICRO_DESIGN_EVIDENCE;
async function test(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.setDefaultTimeout(6000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),lab=f.locator(".sc-lab");
  const btn=name=>f.getByRole("button",{name,exact:true});
  const click=name=>btn(name).click();
  const method=async name=>{
    await click(name);await f.locator('.sc-lab[data-method="'+name[0]+'"]').waitFor();
  };
  const check=async (...keys)=>assert.deepEqual(await lab.locator(".sc-caps button").allTextContents(),keys);
  const shot=async name=>{
    const box=await lab.boundingBox();
    assert(box.y>=0&&box.y+box.height<=height&&box.x>=0&&box.x+box.width<=width);
    const overflow=await lab.locator(".sc-body").evaluate(el=>el.scrollHeight-el.clientHeight);
    assert(overflow<=1,name+" 录入区溢出 "+overflow);
    if(output){
      await page.mouse.move(3,3);
      await page.screenshot({path:path.join(output,"shortcut-"+name+"-"+width+".png"),animations:"disabled"});
    }
  };
  try{
    await page.goto(origin+"/?desktop&shortcut=A");
    await f.locator('[data-key="K07"]').click();await click("双击");await click("快捷键");
    await lab.locator(".sc-record:focus").waitFor();
    assert(await btn("应用到草稿").isDisabled());
    await page.keyboard.down("Control");await page.keyboard.down("Shift");await page.keyboard.down("s");
    await check("Ctrl","Shift","S");
    await page.keyboard.up("s");await page.keyboard.up("Shift");
    assert(await btn("应用到草稿").isDisabled());
    await page.keyboard.up("Control");await check("Ctrl","Shift","S");
    await shot("A");
    await click("重新录入");await page.keyboard.press("Escape");await check("Ctrl","Shift","S");
    await click("重新录入");await click("取消录入");await check("Ctrl","Shift","S");
    for(const key of ["k","z"]){
      await click("重新录入");await page.keyboard.press("Control+"+key);
      await check("Ctrl",key.toUpperCase());
    }
    await method("B 鼠标拼键");await click("清空");
    await click("左 Ctrl");await click("左 Shift");await click("S");
    await check("Ctrl","Shift","S");await shot("B");
    await click("移除 S");await click("V");await check("Ctrl","Shift","V");
    await click("清空");await click("右侧修饰键");await click("右 Alt");await click("数字区");
    await click("小键盘 1");await check("右 Alt","小键盘 1");
    await click("清空");await click("字母");
    for(const key of "ABCDEF")await lab.getByRole("button",{name:key,exact:true}).click();
    assert(await lab.getByRole("button",{name:"G",exact:true}).isDisabled());
    await method("C 常用组合");await click("复制 Ctrl+C");await check("Ctrl","C");await shot("C");
    await method("D 粘贴文本");
    const input=lab.locator("input");
    assert.equal(await input.inputValue(),"Ctrl + C");
    for(const invalid of ["Ctrl+","Ctrl+Foo","Alt+Alt+S","Ctrl+S+S","A+B+C+D+E+F+G"]){
      await input.fill(invalid);
      assert(await btn("应用到草稿").isDisabled());
      assert.equal(await input.getAttribute("aria-invalid"),"true");
    }
    await input.fill("⌘⇧S");await check("Shift","Win","S");
    await input.fill("Ctrl + Shift + S");await check("Ctrl","Shift","S");await shot("D");
    await method("A 直接录入");await check("Ctrl","Shift","S");
    // 即使旧预览记住了 A，常规窗口仍直接打开鼠标拼键，无需实际按下要配置的组合。
    await page.evaluate(()=>localStorage.setItem("ai-micro.preview.shortcut-method","A"));
    await page.goto(origin+"/?desktop");
    await f.locator('[data-key="K07"]').click();await click("双击");await click("快捷键");
    await lab.locator(".sc-mouse").waitFor();
    assert.deepEqual(await lab.locator(".sc-filters button").allTextContents(),["字母","数字","功能","编辑","符号","数字区","更多"]);
    assert(await btn("左侧修饰键").isVisible()&&await btn("右侧修饰键").isVisible());
    assert.equal(await f.getByRole("group",{name:"快捷键分类布局"}).count(),0);
    assert.equal(await f.locator(".sc-picker,.sc-record").count(),0);
    await check();
    await click("左 Ctrl");await click("左 Shift");await click("S");
    await check("Ctrl","Shift","S");await shot("default");
    await click("应用到草稿");await click("试按");
    assert.match(await f.getByLabel("试按结果").innerText(),/Ctrl.*Shift.*S/);
    await click("完成");await click("快捷键");await check("Ctrl","Shift","S");
    await click("移除 左 Shift");await check("Ctrl","S");await click("还原");await check("Ctrl","Shift","S");
    await click("返回分类");
    await click("保存到键盘");
    await f.locator(".l-draft").waitFor({state:"hidden"});
    await page.reload();await f.locator('[data-key="K07"]').click();await click("双击");await click("快捷键");
    await check("Ctrl","Shift","S");
    assert.deepEqual(errors,[]);
    console.log("四种录入、试按、保存和重新读取通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>test(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
