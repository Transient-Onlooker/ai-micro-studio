// 仅运行于独立预览上下文，不使用日常客户端的草稿。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || "playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326";
const dir=process.env.AI_MICRO_DESIGN_EVIDENCE;

async function test(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const frame=page.frameLocator("#studio");
  const key=id=>frame.locator(".l-board [data-key="+id+"]");
  const tip=frame.getByRole("tooltip");
  const click=name=>frame.getByRole("button",{name,exact:true}).click();
  const hidden=()=>tip.waitFor({state:"hidden"});
  const read=async(id,match)=>{
    await key(id).hover();
    await frame.locator('[data-key="'+id+'"][aria-describedby="key-peek"]').waitFor();
    assert.match(await tip.innerText(),match);
    assert.equal(await key(id).getAttribute("title"),null);
  };
  const expectGestures=async (single,double,hold)=>{
    const rows=await tip.locator(".peek-rows>div").evaluateAll(els=>els.map(el=>[el.children[0].innerText,el.children[1].innerText]));
    assert.deepEqual(rows,[["单击",single],["双击",double],["长按",hold]]);
  };
  const shot=async name=>{
    if(dir)await page.screenshot({path:path.join(dir,"peek-"+name+width+"x"+height+".png"),animations:"disabled"});
  };
  try{
    await page.goto(origin+"/?desktop&compare");
    await read("K01",/会话 1/);
    await expectGestures("会话 1","不适用","不适用");
    await page.waitForTimeout(1150); // 跨越一次模拟设备轮询
    assert.ok(await tip.isVisible());
    await page.keyboard.press("Escape");await hidden();
    await key("K01").press("Tab");
    assert.match(await tip.innerText(),/会话 2/);
    await page.keyboard.press("Escape");await hidden();
    await key("K07").hover();await page.mouse.move(2,2);
    await page.waitForTimeout(350);
    assert.equal(await tip.count(),0);
    await read("JOY",/上下左右/);
    await read("TOUCH",/回到第一层/);
    await read("K11",/跟随插件/);
    await expectGestures("跟随插件","未分配","未分配");
    await read("K07",/跟随插件/);
    for(const mode of ["near","strip","side"]){
      await frame.locator('[data-peek="'+mode+'"]').waitFor();
      await expectGestures("跟随插件","未分配","未分配");
      await frame.locator(".peek-notice").waitFor({state:"hidden"});
      await shot("default-"+mode);
      await page.keyboard.press("Alt+q");
    }
    await key("K07").click();await hidden();
    await click("双击");await click("系统控制");await click("静音切换");
    await click("长按");await click("应用程序");await frame.getByRole("button",{name:"微信",exact:true}).click();
    await click("关闭按键设置");
    await read("K07",/打开 微信/);
    const before=await frame.locator(".l-board").boundingBox();
    for(const mode of ["near","strip","side"]){
      await frame.locator('[data-peek="'+mode+'"]').waitFor();
      const text=await tip.innerText();
      for(const value of ["单击","跟随插件","双击","静音切换","长按","打开 微信"])assert.ok(text.includes(value));
      assert.deepEqual(await frame.locator(".l-board").boundingBox(),before);
      const box=await tip.boundingBox();
      const tab=await frame.locator(".l-tab[data-selected=true]").boundingBox();
      const k=await key("K07").boundingBox();
      assert.ok(box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<tab.y);
      if(mode==="side")assert.ok(box.x>before.x+before.width);
      if(mode==="strip")assert.ok(box.y>before.y+before.height);
      if(mode==="near")assert.ok(box.x+box.width<k.x || box.x>k.x+k.width);
      await frame.locator(".peek-notice").waitFor({state:"hidden"});
      await shot(mode);
      if(mode!=="side")await page.keyboard.press("Alt+q");
    }
    await page.keyboard.press("Control+z");
    await read("K07",/静音切换/);
    await expectGestures("跟随插件","静音切换","未分配");
    await click("第 4 层 · 办公快捷键");
    await read("ENC",/增加音量/);
    await shot("encoder");
    await read("JOY",/左/);
    await shot("joystick");
    await click("设置");await click("悬停速查");await click("B 底部速查条");await click("设置");
    await page.reload();
    await read("K07",/静音切换/);assert.equal(await tip.getAttribute("data-peek"),"strip");
    await click("添加层");await frame.getByRole("dialog").getByRole("button",{name:/自定义快捷键/}).click();
    await click("添加到草稿");
    await read("K07",/未分配/);
    for(const mode of ["strip","side","near"]){
      await frame.locator('[data-peek="'+mode+'"]').waitFor();
      await expectGestures("未分配","未分配","未分配");
      if(mode!=="near")await page.keyboard.press("Alt+q");
    }
    await read("K01",/未分配/);
    await expectGestures("未分配","未分配","未分配");
    await read("JOY",/未分配/);
    assert.equal(await tip.locator(".peek-rows>div").count(),4);
    await read("ENC",/未分配/);
    assert.equal(await tip.locator(".peek-rows>div").count(),3);
    // 比较页保存过 B 或 C 后，常规窗口仍固定使用 A。
    for (const other of ["strip","side"]) {
      await click("设置");await click("悬停速查");
      await click(other==="strip"?"B 底部速查条":"C 右侧速查卡");await click("设置");
      await page.goto(origin+"/?desktop");
      await read("K07",/静音切换/);
      await expectGestures("跟随插件","静音切换","未分配");
      assert.equal(await tip.getAttribute("data-peek"),"near");
      await page.keyboard.press("Alt+q");
      assert.equal(await tip.getAttribute("data-peek"),"near");
      await click("设置");
      assert.equal(await frame.getByRole("button",{name:"悬停速查"}).count(),0);
      await page.goto(origin+"/?desktop&compare");
      await read("K07",/静音切换/);
      assert.equal(await tip.getAttribute("data-peek"),other);
    }
    assert.deepEqual(errors,[]);
    console.log("速查通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER || "msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560],[800,680]].map(([w,h])=>test(browser,w,h)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
