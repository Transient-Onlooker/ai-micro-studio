// 使用独立浏览器上下文，不连接真实设备或操作桌面窗口。
const {chromium}=require(process.env.AI_MICRO_PLAYWRIGHT_MODULE||"playwright");
const assert=require("node:assert/strict");
const origin="http://127.0.0.1:14326/";

async function check(browser,platform){
  const page=await browser.newPage({viewport:{width:1320,height:840},reducedMotion:"reduce"});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const f=page.frameLocator("#studio");
  const button=name=>f.getByRole("button",{name,exact:true});
  const header=f.locator("header.studio-titlebar");
  const query="?titlebar="+platform;
  // 对照原版相同窗口、相同按键，避免压缩顶栏时放大键盘和圆环。
  async function editorGeometry(query){
    await page.goto(origin+query);
    await f.locator('.l-board [data-key=K08]').click();
    await f.locator(".orbit").waitFor();
    const result=[];
    for(const size of ["standard","compact"]){
      await page.getByLabel("窗口尺寸").selectOption(size);
      await page.locator('body[data-size="'+size+'"]').waitFor();
      result.push(await f.locator(".l-stage").evaluate(async stage=>{
        await Promise.all(stage.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations!==Infinity)
          .map(a=>a.finished.catch(()=>{})));
        return [".l-board",".ps-panel",".orbit"].map(selector=>{
          const {x,y,width,height}=stage.querySelector(selector).getBoundingClientRect();
          return [x,y,width,height].map(Math.round);
        });
      }));
    }
    return result;
  }
  const original=await editorGeometry("");
  assert.deepEqual(await editorGeometry(query),original);
  async function layout(online=true){
    const data=await header.evaluate(el=>{
      const positions=Array.from(el.querySelectorAll(".l-brand,.ls-live,.ps-save,.cp-inline,.pd-gear,.win-buttons"))
        .map(node=>{
          const r=node.getBoundingClientRect();
          return {live:node.classList.contains("ls-live"),left:r.left,right:r.right,y:r.top+r.height/2};
        }).sort((a,b)=>a.left-b.left);
      return {positions,width:el.clientWidth,height:el.clientHeight,overflow:el.scrollWidth-el.clientWidth};
    });
    assert.equal(data.height,48);
    assert.equal(data.overflow,0);
    assert.equal(await header.locator(".win-buttons").count(),platform==="windows"?1:0);
    if(platform==="macos"){
      assert.equal(data.positions[0].left,96);
      assert.equal(await header.locator(".mac-buttons-preview").count(),1);
    }
    for(const [i,r] of data.positions.entries()){
      assert.ok(Math.abs(r.y-24)<1);
      if(i)assert.ok(data.positions[i-1].right<=r.left);
    }
    const active=data.positions.find(r=>r.live);
    assert.equal(!!active,online);
    if(online)assert.ok(Math.abs((active.left+active.right-data.width)/2)<1,JSON.stringify(data));
  }
  await page.goto(origin+query);
  await f.locator(".ls-live").waitFor();
  await layout();
  await f.locator(".l-tab").filter({hasText:"WorkBuddy"}).locator(".l-layer").click();
  assert.equal(await header.locator(".ls-live b").innerText(),"Codex");
  await f.locator('.l-board [data-key=K07]').click();
  await button("双击").click();
  await button("系统控制").click();
  await f.getByRole("button",{name:/^静音切换/}).click();
  await header.locator(".ps-save").waitFor();
  await layout();
  await page.getByLabel("窗口尺寸").selectOption("compact");
  await layout();
  await page.getByLabel("模拟连接方式").selectOption("bluetooth");
  await button("断开连接").getByText("蓝牙",{exact:true}).waitFor();
  await layout();
  await page.getByLabel("模拟连接方式").selectOption("offline");
  await header.getByText("离线草稿").waitFor();
  await layout(false);
  await button("重新连接").click();
  await header.locator(".ps-save").waitFor();
  await layout();
  await button("设置").click();
  await f.getByText("自动休眠时间",{exact:true}).waitFor();
  await page.goto(origin);
  await f.locator(".l-header").waitFor();
  assert.equal(await header.count(),0);
  assert.deepEqual(errors,[]);
  await page.close();
}

(async()=>{
  const browser=await chromium.launch({channel:process.env.AI_MICRO_BROWSER||"chrome"});
  try {
    for(const platform of ["macos","windows"]){
      await check(browser,platform);
      console.log(platform+" 顶栏预览检查通过");
    }
  }
  finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
