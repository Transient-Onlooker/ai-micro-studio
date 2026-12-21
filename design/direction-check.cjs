// 仅使用浏览器的隔离模拟器，不向设备写入，也不向系统派发快捷键。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const origin="http://127.0.0.1:14326",dir=process.env.AI_MICRO_DESIGN_EVIDENCE;
const modes=["A 方向标签","B 方位图","C 动作清单"];
const controls={ENC:["逆时针","按下","顺时针"],JOY:["上","下","左","右"]};
async function run(browser,width,height){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const f=page.frameLocator("#studio"),panel=f.locator(".ps-panel");
  const key=id=>f.locator('.l-board [data-key="'+id+'"]');
  const button=name=>f.getByRole("button",{name,exact:true});
  const click=name=>button(name).click();
  const values=()=>panel.locator(".dc-options button[data-id]").evaluateAll(els=>els.map(el=>el.getAttribute("aria-description")));
  const shot=async name=>{
    await page.mouse.move(2,2);
    const area=await panel.boundingBox(),bar=await f.locator(".l-list").boundingBox();
    assert(area && area.y>=0 && area.y+area.height<bar.y && area.x>=0 && area.x+area.width<=width+1,name+" 超出可用区域");
    assert(await panel.evaluate(el=>el.scrollHeight<=el.clientHeight+2 && el.scrollWidth<=el.clientWidth+2),name+" 内容溢出");
    if(dir)await page.screenshot({path:path.join(dir,"directions-"+name+"-"+width+".png"),animations:"disabled"});
  };
  try{
    // 老预览留下的偏好只对对比页生效。
    await page.addInitScript(()=>localStorage.setItem("ai-micro.preview.direction","C"));
    await page.goto(origin+"/?desktop");
    for(const [control,labels] of Object.entries(controls)){
      await key(control).click();
      await panel.locator(".dc-A").waitFor();
      assert.equal(await panel.locator(".dc-picker").count(),0);
      assert.equal((await values()).length,labels.length);
      await click(labels[0]);
      assert.equal(await button(labels[0]).getAttribute("aria-pressed"),"true");
      await shot("default-"+control);
    }
    await page.goto(origin+"/?desktop&direction");
    await f.locator(".l-layer").nth(3).click();
    for(const [control,labels] of Object.entries(controls)){
      await key(control).click();
      assert.equal(await button(modes[2]).getAttribute("aria-pressed"),"true");
      const original=await values();
      assert.equal(original.length,labels.length);
      for(const mode of modes){
        await click(mode);await shot(mode[0]+"-"+control);
        for(const [i,label] of labels.entries()){
          await click(label);
          if(mode===modes[2]){
            const search=panel.getByRole("searchbox");
            await search.fill("提高屏幕亮度");
            await panel.locator(".combo-row").filter({hasText:"提高屏幕亮度"}).click();
          }else{
            await click("系统控制");
            await panel.locator(".combo-row").filter({hasText:"提高屏幕亮度"}).click();
          }
          const updated=original.slice();updated[i]="提高屏幕亮度";
          assert.deepEqual(await values(),updated);
          assert.equal(await button(label).getAttribute("aria-pressed"),"true");
          await click("试按");assert.equal(await f.getByLabel("试按结果").innerText(),"提高屏幕亮度");
          await click("完成");await click("撤销上一步");assert.deepEqual(await values(),original);
        }
      }
    }
    await click(modes[1]);await key("ENC").click();await click("编辑旋钮按下");
    assert.equal(await panel.locator(".dc-back strong").innerText(),"按下");
    await click("应用程序");await click("手动填写应用路径");
    const input=panel.locator(".combo-input textarea");
    await input.fill("C:\\Windows\\notepad.exe");
    for(const mode of modes){
      await click(mode);assert.equal(await input.inputValue(),"C:\\Windows\\notepad.exe");
    }
    await click("应用到草稿");
    assert.equal(await button("按下").getAttribute("aria-pressed"),"true");
    await click("试按");assert.match(await f.getByLabel("试按结果").innerText(),/notepad.exe/);
    await click("完成");await click("撤销上一步");
    await key("K07").click();assert.equal(await f.locator(".dc-picker").count(),0);
    await key("JOY").click();assert.equal(await button(modes[2]).getAttribute("aria-pressed"),"true");
    await click("左");await click("返回方向选择");
    await click(modes[1]);await click("右");await page.keyboard.press("Escape");await panel.locator(".dc-B").waitFor();
    for(const mode of modes){
      const control=mode===modes[1]?"JOY":"ENC";
      await page.goto(origin+"/?desktop&direction="+mode[0]+"&control="+control);
      await panel.locator(".dc-options").waitFor();
      assert.equal(await button(mode).getAttribute("aria-pressed"),"true");
      assert.equal(await key(control).getAttribute("aria-pressed"),"true");
      assert.equal(await f.locator(".l-draft").count(),0);
      await shot(mode[0]+"-link");
    }
    assert.deepEqual(errors,[]);
    console.log("旋钮三种操作、摇杆四向、三方案、试按撤销、输入保留与直达预览通过",width,height);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"msedge"});
  try{
    const results=await Promise.allSettled([[1120,680],[800,560]].map(size=>run(browser,...size)));
    for(const r of results)if(r.status==="rejected"){console.error(r.reason);process.exitCode=1;}
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
