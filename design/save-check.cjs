// 使用独立浏览器上下文，不读取或覆盖桌面预览中的个人草稿。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const origin="http://127.0.0.1:14326";
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const frame=page.frameLocator("#studio");
  const btn=name=>frame.getByRole("button",{name,exact:true});
  const click=name=>btn(name).click();
  const key=id=>frame.locator('.l-board [data-key="'+id+'"]').click();
  const dialog=frame.locator("dialog[open]");
  const snapshot=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")||"null"));
  const generation=async n=>page.waitForFunction(v=>JSON.parse(localStorage.getItem("ai-micro.design.v1")||"null")?.generation===v,n);
  const mute=async()=>{await click("系统控制");await frame.getByRole("button",{name:/^静音切换/}).click();};
  const shot=async name=>{
    await page.mouse.move(1,1);
    const dims=await frame.locator(".l-header").evaluate(el=>[el.clientWidth,el.scrollWidth]);
    assert(dims[1]<=dims[0]+1,name+" 顶部越界 "+dims);
    if(dir)await page.screenshot({path:path.join(dir,"save-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    const save=frame.locator(".l-header .ps-save");
    const clean=async()=>{
      await frame.locator(".ls-live").waitFor();
      assert.equal(await frame.locator(".ps-save,.sv-picker,.sv-float,.sv-state,.l-draft").count(),0);
    };
    const dirty=async()=>{
      await save.waitFor();
      assert.equal(await frame.locator(".ps-save").count(),1);
      assert.equal(await save.innerText(),"保存到键盘");
      assert(await frame.locator(".l-brand h1").isVisible());
      assert(await frame.getByRole("button",{name:"断开连接",exact:true}).isVisible());
      assert.equal(await frame.locator(".sv-picker,.sv-float,.sv-state").count(),0);
    };
    for(const link of ["?desktop&save=A","?desktop&save=C","?desktop&save=D","?desktop"]){
      await page.goto(origin+"/"+link);await clean();
      await key("K07");await click("双击");await mute();
      await dirty();await page.waitForTimeout(1300);await dirty();
      assert.equal(await snapshot(),null,"等待不应触发写入");
      await click("撤销上一步");await clean();
    }
    await shot("clean");await mute();await dirty();await shot("dirty");
    await key("K08");await click("双击");await mute();await dirty();
    await click("关闭按键设置");await dirty();
    await page.reload();await dirty();assert.equal(await snapshot(),null);
    await click("保存到键盘");await generation(2);await clean();
    assert.equal(await dialog.count(),0);
    for(const id of ["K07:double","K08:double"])assert.deepEqual((await snapshot()).layout.layers[0].keys[id],["mute"]);
    await page.goto(origin+"/?desktop&save=D");await clean();
    await key("K09");await click("双击");await click("快捷键");await click("左 Ctrl");await click("S");
    await clean();await click("应用到草稿");await dirty();
    await click("长按");await click("文本输入");
    await frame.locator(".tx-root textarea").fill("只作模拟测试");
    await click("应用到草稿");await click("动作宏");await click("文本");
    await frame.locator(".tx-root textarea").fill("模拟步骤");await click("确定步骤");await click("应用到草稿");
    await page.waitForTimeout(1300);await dirty();assert.equal((await snapshot()).generation,2);
    await click("保存到键盘");await generation(3);await clean();
    assert(!JSON.stringify(await snapshot()).includes("只作模拟测试"));
    await click("设置");await click("灯光设置");
    const slider=frame.locator("#level");
    const box=await slider.boundingBox();
    await page.mouse.move(box.x+box.width*.27,box.y+box.height/2);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.44,box.y+box.height/2,{steps:3});await page.mouse.up();
    await page.waitForTimeout(1300);assert.equal((await snapshot()).generation,3);
    await click("取消");await clean();
    await click("设置");await click("灯光设置");await slider.fill("42");await click("完成");
    await dirty();await page.waitForTimeout(1300);assert.equal((await snapshot()).generation,3);
    await click("保存到键盘");await generation(4);assert.equal((await snapshot()).layout.brightness,42);
    await click("关闭按键设置");await frame.locator(".l-layer").nth(1).click();
    await key("K07");await click("双击");await mute();await dirty();
    await click("保存到键盘");await generation(5);assert.equal((await snapshot()).layer,1);
    await frame.locator(".ls-apply").click();assert.equal((await snapshot()).layer,2);
    await click("关闭按键设置");await frame.locator(".l-tab").nth(1).locator(".l-more").click();
    await dialog.getByRole("textbox",{name:"层名称"}).fill("开发");
    assert.equal(await dialog.getByRole("button",{name:/^(完成|取消)$/}).count(),0);
    await page.keyboard.press("Escape");
    await dirty();await page.waitForTimeout(1300);assert.equal((await snapshot()).generation,5);
    await click("保存到键盘");await generation(6);await clean();
    assert.equal((await snapshot()).layout.layers[1].name,"开发");
    assert.deepEqual(errors,[]);
    console.log("全局手动保存、撤销隐藏、旧链接、刷新保留、文字与宏、灯光、层名与生效层通过",width,height);
  }finally{await page.close();}
}
async function reconnect(browser){
  const page=await browser.newPage({viewport:{width:1366,height:850},reducedMotion:"reduce"});
  page.setDefaultTimeout(6000);
  try{
    await page.goto(origin+"/?save=D");
    const f=page.frameLocator("#studio");
    const click=name=>f.getByRole("button",{name,exact:true}).click();
    const connection=page.getByLabel("模拟连接方式");
    await f.locator(".ls-live").waitFor();
    await connection.selectOption("offline");await f.getByText('离线编辑',{exact:true}).first().waitFor();
    await f.locator('.l-board [data-key="K07"]').click();await click("双击");await click("系统控制");
    await f.getByRole("button",{name:/^静音切换/}).click();await f.getByText("离线草稿",{exact:true}).first().waitFor();
    await page.getByRole("button",{name:"模拟另一台电脑修改"}).click();
    await click("重新连接");await click("核对差异");
    await f.getByRole("table").waitFor();await click("取消");
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")).generation),2);
    await click("核对差异");await click("确认写入键盘");
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")).generation===3);
    await click("添加层");
    const chooser=page.waitForEvent("filechooser");
    await click("从本地文件导入单层");
    const file={device:"AI Micro",version:1,kind:"layer",platform:"windows",content:{
      agent:"",name:"导入测试",enabled:true,sessions:false,color:"#4294FF",keys:{K07:["mute"]}}};
    await (await chooser).setFiles({name:"layer.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(file))});
    await click("添加到草稿");await click("核对差异");await click("取消");
    await page.reload();
    await click("核对差异");await click("确认写入键盘");
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")).generation===4);
    const last=await page.evaluate(()=>JSON.parse(localStorage.getItem("ai-micro.design.v1")));
    assert.equal(last.layout.layers.at(-1).name,"导入测试");
    console.log("断线保留、重连冲突、单层导入、刷新后核对及确认通过");
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([run(browser,1120,680),run(browser,800,560),reconnect(browser)]);
    for(const result of results)if(result.status==="rejected"){console.error(result.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
