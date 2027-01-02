// Browser test of the offline artifact in an isolated, headless context.
const {chromium}=require("playwright-core")
const {pathToFileURL,fileURLToPath}=require("node:url")
const path=require("node:path")
const fs=require("node:fs")
const assert=require("node:assert/strict")

async function main() {
  const [report,work]=process.argv.slice(2)
  assert.ok(/^D:\\Temp\\/i.test(fs.realpathSync(work)))
  const home=fs.realpathSync(work)
  const file=pathToFileURL(path.resolve(report)).href
  const browser=await chromium.launch({
    headless:true,channel:process.env.REPORT_CHANNEL||"chrome",
    env:{...process.env,TEMP:home,TMP:home},
    args:["--disable-background-networking","--disable-component-update","--disable-gpu"]
  })
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1100},offline:true})
    const errors=[]
    page.on("pageerror",e=>errors.push(e.message))
    page.on("request",r=>{if(!r.url().startsWith("file:///"))errors.push(r.url())})
    await page.goto(file)
    assert.deepEqual(errors,[])
    await page.locator("#numbers .stat").first().waitFor()
    assert.equal(await page.locator("#cards .output").count(),3)
    assert.equal(await page.locator("#numbers .stat").count(),4)
    assert.equal(await page.locator("#cer tbody tr").count(),6)
    assert.equal(await page.locator("#words tbody tr").count(),4)
    assert.equal(await page.locator("#autoRows tbody tr").count(),29)
    assert.equal(await page.locator("#riskRows tbody tr").count(),6)
    assert.match(await page.locator("#autoSummary").textContent(),/20 条合成录音/u)
    assert.equal(/NaN|undefined|Infinity/.test(await page.locator("main").textContent()),false)
    assert.match(await page.locator("#cards .output").first().textContent(),/说吧\s*4B/u)
    assert.ok((await page.locator("#cards .output details").count())===1)
    const assets=await page.locator('a:not([href^="#"])').evaluateAll(elements=>elements.map(a=>a.href))
    assert.equal(assets.length,4)
    for (const link of assets) {
      const filename=fileURLToPath(link)
      assert.equal(path.dirname(filename).toLowerCase(),path.dirname(path.resolve(report)).toLowerCase())
      assert.ok(fs.statSync(filename).size>100)
    }
    await page.screenshot({path:path.join(work,"report-wide.png")})
    const player=page.locator("#player audio")
    if(await player.count()){
      assert.equal(await page.locator("#player button").count(),8)
      assert.ok(await player.evaluate(el=>el.paused&&el.src.startsWith("file:///")))
      const duration=await player.evaluate(audio=>new Promise((resolve,reject)=>{
        audio.muted=true
        audio.addEventListener('error',()=>reject(new Error('local WAV unavailable')),{once:true})
        audio.onloadedmetadata=()=>resolve(audio.duration)
        audio.load()
      }))
      assert.ok(Math.abs(duration-70)<.01)
      await player.evaluate(el=>{el.play=()=>{el.dataset.play="requested";return Promise.resolve()}})
      await page.locator("#player button").nth(5).click()
      await page.waitForFunction(()=>document.querySelector("#player button:nth-child(6)").getAttribute('aria-pressed')==='true')
      assert.ok(await player.evaluate(el=>el.dataset.play==="requested"&&el.paused&&Math.abs(el.currentTime-45.85)<.1))
    }
    const dims=async()=>page.evaluate(()=>({
      hasOverflow:document.documentElement.scrollWidth>window.innerWidth+1,
      cards:[...document.querySelectorAll(".output")].map(t=>t.getBoundingClientRect().width),
      width:document.documentElement.clientWidth
    }))
    assert.equal(await page.locator('#problems button').count(),4)
    await page.locator('#problems button').filter({hasText:"X12"}).click()
    assert.match(await page.locator('#picker option:checked').textContent(),/X12/)
    assert.equal(await page.locator('#cards .output .badge.C').count(),2)
    const sizes=[1,20,12,16]
    for(let i=0;i<sizes.length;i++){
      await page.locator("#groups button").nth(i).click()
      assert.equal(await page.locator("#picker option").count(),sizes[i])
      for(let j=0;j<sizes[i];j++) {
        await page.selectOption("#picker",String(j))
        const cards=await page.locator("#cards .output").allTextContents()
        assert.equal(cards.length,i<2?3:2)
        if(i>0)assert.equal(await page.locator("#player").count(),0)
        assert.ok(cards.every(s=>s.trim().length>15&&!s.includes("undefined")))
        assert.equal((await dims()).hasOverflow,false)
      }
      assert.ok(await page.locator("#next").isDisabled())
      if(i!==0){
        await page.locator("#prev").click()
        assert.equal(await page.inputValue("#picker"),String(sizes[i]-2))
        await page.locator("#next").click()
        assert.ok(await page.locator("#next").isDisabled())
      }
    }
    await page.locator("#groups button").first().click()
    await page.locator("#cards details").last().locator("summary").click()
    assert.ok(await page.locator("#cards details").last().locator(".transcript").first().isVisible())
    await page.locator("#auto > summary").click()
    assert.ok(await page.locator("#auto table").isVisible())
    await page.locator("#risk > summary").click()
    assert.ok(await page.locator("#risk table").isVisible())
    await page.evaluate(()=>document.documentElement.style.scrollBehavior="auto")
    await page.evaluate(()=>window.scrollTo(0,0))
    for(const width of [1280,960,768,540,390,360]){
      await page.setViewportSize({width,height:1024})
      const view=await dims()
      assert.equal(view.hasOverflow,false,JSON.stringify(view))
      assert.ok(Math.min(...view.cards)>180)
      if(width===390)await page.screenshot({path:path.join(work,"report-small.png")})
    }
    assert.deepEqual(errors,[])
    console.log("49 cases, 4 groups, native select, prev/next, details, 7 widths, offline OK")
  } finally {await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
