// Isolated browser regression: synthetic student data only; never contacts production.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
const root = path.resolve('web');
const date = '2026-12-29';
let rows = [];
const report = () => ({ date, label: '29 декабря', rows, summary: { total: rows.length, students: rows.length, byClass: rows.length ? [{ class: rows[0].class, count: rows.length, students: rows.length }] : [], byDay: [], topStudents: rows.map(r=>({studentId:r.studentId,name:r.name,class:r.class,count:1})) } });
const server = createServer(async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  const send = data => { res.setHeader('content-type','application/json'); res.end(JSON.stringify(data)); };
  if (url.pathname === '/config.js') { res.setHeader('content-type','text/javascript'); return res.end('window.LATING_API_BASE=location.origin; window.LATING_APP_VERSION="1.0.0";'); }
  if (url.pathname === '/api/config') return send({schoolName:'Школа №12', today:date, shift:1, shiftClasses:['1А','1Б','4А','8А','9А','10А','11А'], timezone:'Asia/Aqtobe', editsAllowed:true});
  if (url.pathname === '/api/report') return send(report());
  if (url.pathname === '/api/students/known') return send({students:[]});
  if (url.pathname === '/api/students') return send({students:[]});
  if (url.pathname === '/api/dates') return send({dates: rows.length ? [{date,count:rows.length}] : []});
  if (url.pathname === '/api/health') return send({ok:true});
  if (url.pathname === '/api/checkins' && req.method === 'POST') {
    let body=''; for await (const chunk of req) body+=chunk;
    const student={id:1,...JSON.parse(body)};
    const checkin={time:'08:15:00',studentId:1,date};
    rows=[{...student,...checkin}];
    return send({student,checkin,isNew:true,report:report()});
  }
  const file=path.resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
  if (!file.startsWith(root+path.sep)) return res.writeHead(403).end();
  try {
    const ext=path.extname(file); res.setHeader('content-type',{'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json'}[ext]||'application/octet-stream');
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--no-sandbox','--disable-setuid-sandbox','--disable-gpu']});
  for (const [w,h,native,expected,dark] of [[600,960,true,true,false],[800,1280,true,true,false],[1280,800,true,true,false],[1024,600,true,true,true],[390,844,true,false,false],[844,390,true,false,false],[1366,900,false,false,false]]) {
    const page=await browser.newPage();
    await page.setViewport({width:w,height:h,isMobile:native,hasTouch:native,deviceScaleFactor:1});
    await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:dark?'dark':'light'}]);
    await page.evaluateOnNewDocument((w,h,native)=>{
      Object.defineProperty(screen,'width',{value:w});
      Object.defineProperty(screen,'height',{value:h});
      if(native) window.Capacitor={isNativePlatform:()=>true,getPlatform:()=> 'android',Plugins:{}};
    },w,h,native);
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+server.address().port+'/',{waitUntil:'networkidle0'});
    await page.waitForFunction(()=>document.querySelector('#school-name').textContent==='Школа №12');
    const layout=await page.evaluate(()=>{
      const visible=s=>!!document.querySelector(s).getClientRects().length;
      const box=s=>document.querySelector(s).getBoundingClientRect().toJSON();
      return {tablet:document.documentElement.classList.contains('tablet-redesign'),intro:visible('.tablet-intro'),report:visible('.view-mark>.report'),days:visible('.history-days-card'),input:box('#name-input'),chip:box('.chip'),submit:box('#submit-btn'),viewport:innerWidth,scroll:document.documentElement.scrollWidth,token:getComputedStyle(document.documentElement).getPropertyValue('--openui-interactive-accent-default')};
    });
    assert.equal(layout.tablet,expected,`${w}x${h} detection`);
    assert.equal(layout.intro,expected);
    assert.equal(layout.report,!expected);
    if(expected) assert.equal(layout.days,false,'history dates hidden on check-in');
    assert.ok(layout.scroll<=layout.viewport+1,`${w}x${h} overflow ${layout.scroll}`);
    if(expected) {
      assert.ok(layout.input.height>=52 && layout.chip.height>=44 && layout.submit.height>=56);
      assert.ok(layout.token.trim(),'OpenUI token active');
      if(w===800) {
        const cls=await page.$eval('.chip',el=>el.dataset.cls);
        await page.type('#name-input','Тестов Ученик');
        await page.click(`.chip[data-cls="${cls}"]`);
        await page.click('#submit-btn');
        await page.waitForFunction(()=>!document.querySelector('#result-card').hidden);
        assert.match(await page.$eval('#result-card',el=>el.textContent),/Ученик добавлен/);
      }
      if(process.env.SCREENSHOT_DIR && (w===800||w===1280||dark)) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,`tablet-${w}x${h}-mark.png`),fullPage:true});
      await page.click('[data-view="history"]');
      await page.waitForFunction(()=>!document.querySelector('#view-history').hidden && !document.querySelector('#history-table').hidden || !document.querySelector('#history-empty').hidden);
      assert.equal(await page.$eval('#view-mark',el=>getComputedStyle(el).display),'none');
      assert.equal(await page.$eval('#view-history',el=>getComputedStyle(el).display),'grid');
      assert.ok(await page.$eval('#btn-download',el=>!!el.getClientRects().length));
      if(rows.length) assert.match(await page.$eval('#history-table',el=>el.textContent),/Тестов Ученик/);
      if(process.env.SCREENSHOT_DIR && w===1280) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'tablet-history.png'),fullPage:true});
      await page.click('#open-settings');
      assert.equal(await page.$eval('#settings-sheet',el=>el.hidden),false);
    }
    assert.deepEqual(errors,[]);
    console.log('✓',w+'×'+h,expected?'tablet':'unchanged',dark?'dark':'light');
    await page.close();
  }
} finally { if(browser) await browser.close(); await new Promise(resolve=>server.close(resolve)); }
