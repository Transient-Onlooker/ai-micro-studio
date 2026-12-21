// 六种编辑方式都用独立的模拟布局，分别验证改键、试按和回读。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE || "playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const evidence=process.env.AI_MICRO_DESIGN_EVIDENCE;
const origin="http://127.0.0.1:14326";
const modes=["side","window","near","search","orbit","combo"];

async function run(browser, mode, width) {
  const page=await browser.newPage({viewport:{width,height:width===800?560:680},reducedMotion:"reduce"});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const frame=page.frameLocator("#studio");
  const button=name=>frame.getByRole("button",{name,exact:true});
  const shot=async name=>{
    if(!evidence) return;
    if(!name.startsWith("orbit-drag-"))await page.mouse.move(1,1);
    await page.screenshot({path:path.join(evidence,name+".png"),animations:"disabled"});
  };
  const panel=frame.locator(".ps-panel");
  const key=id=>frame.locator(".l-board [data-key="+id+"]");
  const search=frame.getByLabel("搜索动作",{exact:true});
  try {
    await page.goto(origin+"/?desktop&compare&editor="+mode);
    await key("K07").click();
    await button("双击").click();
    if(mode==="side")await panel.locator(".ps-select").click();
    await shot(mode+width);
    const box=await panel.boundingBox();
    assert(box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=page.viewportSize().height+1);
    if(mode==="window"){
      const grip=panel.locator(".ed-grip");
      const rect=await grip.boundingBox();
      await page.mouse.move(rect.x+10,rect.y+2);
      await page.mouse.down();await page.mouse.move(rect.x+49,rect.y+2,{steps:4});await page.mouse.up();
      assert((await panel.boundingBox()).x>box.x+25,"浮窗没有移动");
    }
    if(mode==="orbit"){
      const dial=panel.locator(".orbit");
      const move=async target=>{
        const box=await target.boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:6});
      };
      await move(dial);await page.mouse.down();await move(button("静音"));await move(dial);await page.mouse.up();
      assert.match(await button("双击").getAttribute("title"),/未分配/);
      await move(dial);await page.mouse.down();await move(button("静音"));
      await shot("orbit-drag-"+width);
      await page.mouse.up();
    } else if(mode==="combo"){
      const board=frame.locator(".l-board");
      const rect=await board.boundingBox();
      await button("应用程序").click();
      assert.deepEqual(await board.boundingBox(),rect,"选分类时键盘应留在原位");
      await frame.getByLabel("搜索应用",{exact:true}).fill("wechat");
      await page.keyboard.press("Enter");
      assert.match(await button("双击").getAttribute("title"),/微信/);
      await page.keyboard.press("Alt+5");
      await frame.locator('.ps-panel[data-mode="orbit"]').waitFor();
      await page.keyboard.press("Alt+6");
      await frame.locator(".combo-home").waitFor();
      assert.match(await button("双击").getAttribute("title"),/微信/);
      await button("恢复默认").click();
      await button("快捷键").click();
      await button("左 Ctrl").click();
      await button("K").click();
      await button("应用到草稿").click();
      assert.match(await button("双击").getAttribute("title"),/K/i);
      await button("动作宏").click();
      await button("等待").click();await button("确定步骤").click();
      await button("按键").click();
      await button("左 Ctrl").click();await button("V").click();await button("确定步骤").click();
      await shot("combo-macro-"+width);
      await button("预演").click();
      await frame.getByText("预演完成，未发送按键").waitFor();
      await button("应用到草稿").click();
      assert.match(await button("双击").getAttribute("title"),/按键宏/);
      await button("恢复默认").click();
      await button("系统控制").click();
      await frame.getByRole("button",{name:/^静音切换/}).click();
    } else if(mode==="near") await button("静音切换").click();
    else {
      if(mode==="search")assert(await search.evaluate(el=>el===el.ownerDocument.activeElement));
      await search.fill("静音");await search.press("Enter");
    }
    await button("撤销上一步").click();
    assert.match(await button("双击").getAttribute("title"),/未分配/);
    if(mode==="side")await panel.locator(".ps-select").click();
    if(mode==="combo"){
      await button("应用程序").click();
      await frame.getByRole("button",{name:/^手动填写应用路径/}).click();
    } else if(mode==="orbit")await button("打开应用").click();
    else {
      if(mode!=="near")await search.fill("打开软件");
      await frame.getByRole("button",{name:/^启动应用/}).click();
    }
    await frame.locator("textarea").fill("C:\\Windows\\notepad.exe");
    await shot(mode+width+"-app");
    if(mode==="combo")await button("应用到草稿").click();
    await button("试按").click();
    assert.match(await frame.getByLabel("试按结果").innerText(),/notepad.exe/);
    await button("完成").click();
    await button("撤销上一步").click();
    if(mode==="side")await panel.locator(".ps-select").click();
    if(mode==="orbit")await button("静音").click();
    else if(mode==="near")await button("静音切换").click();
    else {
      if(mode==="combo")await page.keyboard.press("Control+k");
      if(mode==="search"){
        await search.press("Control+ArrowRight");
        assert.equal(await button("长按").getAttribute("aria-pressed"),"true");
        await search.press("Control+ArrowLeft");
      }
      await search.fill("静音");await search.press("Enter");
    }
    await button("试按").click();
    assert.equal(await frame.getByLabel("试按结果").innerText(),"静音切换");
    await frame.getByRole("dialog").getByRole("button",{name:"单击"}).click();
    assert.equal(await frame.getByLabel("试按结果").innerText(),"跟随插件");
    await button("完成").click();
    await shot(mode+width+"-result");
    await button("保存到键盘").click();
    assert.equal(await frame.getByRole("dialog").count(),0);
    await frame.locator(".l-draft").waitFor({state:"hidden"});
    for(const [i,style] of modes.entries()){
      await frame.locator(".ed-modes button").nth(i).click();
      await frame.locator('.ps-panel[data-mode="'+style+'"]').waitFor();
      assert.equal(await button("双击").getAttribute("aria-pressed"),"true");
      assert.match(await button("双击").getAttribute("title"),/静音切换/);
    }
    await button("关闭按键设置").click();
    await frame.locator(".ed-modes button").nth(2).click();
    for (const id of ["ENC","JOY","K13","K11","K04"]){
      await key(id).click();
      const k=await key(id).boundingBox(), p=await panel.boundingBox();
      assert(p.x>=0 && p.x+p.width<=width && (p.x>=k.x+k.width || p.x+p.width<=k.x),id+" 菜单遮挡");
      await button("关闭按键设置").click();
    }
    assert.deepEqual(errors,[]);
    console.log(mode,width,"ok");
  } catch(e) {
    await shot(mode+width+"-failed");throw e;
  } finally {await page.close();}
}
(async()=>{
  const b=await chromium.launch({channel:process.env.AI_MICRO_BROWSER || "msedge",headless:true});
  try{
    for(const w of [1120,800]){
      const tests=await Promise.allSettled(modes.map(m=>run(b,m,w)));
      for(const t of tests)if(t.status==="rejected"){console.error(t.reason);process.exitCode=1;}
    }
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
