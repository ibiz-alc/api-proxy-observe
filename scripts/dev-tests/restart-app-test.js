#!/usr/bin/env node
// Dev-test ปุ่ม "🔄 รีสตาร์ทแอปที่เปิดอยู่" บนการ์ด device (แท็บ ⚙️ Status) กับ adb ปลอม (ไม่ต้องมีมือถือ)
//   S=<scratch>; echo '{"settings":{},"reverse":[]}' > $S/fa.json
//   PORT=3100 PROXY_PORT=9199 SHARE_PORT=8999 ADB=<repo>/scripts/dev-tests/fake-adb.js FAKE_ADB_STATE=$S/fa.json node server.js &
//   FAKE_ADB_STATE=$S/fa.json PORT=3100 node scripts/dev-tests/restart-app-test.js
// เช็ค: 1 แอปบนจอ → force-stop + start ด้วย launcher activity ของแอปนั้น · 2 อยู่หน้า Home → 409 ไม่แตะอะไร
//       3 ไม่ส่ง serial → 400 · 4 ปุ่มโชว์เฉพาะการ์ดที่เชื่อมแล้ว · 5 กดแล้วการ์ดบอกชื่อแอปที่รีสตาร์ท
//       6 Home → alert error ชัด · 7 ไม่มี JS error
const fs = require('fs');
const path = require('path');
const puppeteer = require(require.resolve('puppeteer-core', { paths: [path.join(__dirname, '..', '..'), process.cwd()] }));

const PORT = process.env.PORT || 3100;
const BASE = `http://localhost:${PORT}`;
const STATE = process.env.FAKE_ADB_STATE;
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PKG = 'com.thaivivat.claimonapp.develop';

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readSt = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const setSt = (patch) => fs.writeFileSync(STATE, JSON.stringify({ ...readSt(), ...patch }, null, 2));
const post = async (body) => {
  const r = await fetch(`${BASE}/api/devices/restart-app`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};

const dev = (serial, model, connected) => ({
  serial, model, connected, proxy: connected ? '127.0.0.1:8888' : null, mode: connected ? 'usb' : null,
  posternRunning: false, transport: 'usb', emulator: false, reverse: connected ? true : null,
  systemCa: null, ownNet: true, netShare: false, shareVia: null,
});
const STATUS = {
  ok: true,
  services: { apitester: { up: true, port: PORT }, mitmproxy: { up: true, port: 8888 }, mcp: { up: false, port: 7333, url: '' } },
  devices: [dev('FAKE123', 'Phone On', true), dev('OTHER9', 'Phone Off', false)],
  iosSims: [], iosProxy: { active: false, service: null, macCaTrusted: false },
  muted: false, mutedDropped: 0, flows: { count: 0, lastAt: null }, autoReconnect: {}, lanIp: '192.168.1.10',
};

(async () => {
  // --- API ---
  setSt({ top: `${PKG}/com.thaivivat.claimonapp.MainActivity`, am: [] });
  let r = await post({ serial: 'FAKE123' });
  check('1 แอปบนจอ → ok + บอกชื่อแอป', r.status === 200 && r.body.ok && r.body.pkg === PKG, JSON.stringify(r.body));
  const am = readSt().am || [];
  check('1 force-stop ก่อน แล้ว start launcher activity', am.length === 2
    && am[0] === `am force-stop ${PKG}` && am[1] === `am start -n ${PKG}/.MainActivity`, JSON.stringify(am));

  setSt({ top: 'com.sec.android.app.launcher/.activities.LauncherActivity', am: [] });
  r = await post({ serial: 'FAKE123' });
  check('2 อยู่หน้า Home → 409 + ไม่ force-stop อะไรเลย', r.status === 409 && !r.body.ok
    && (readSt().am || []).length === 0, JSON.stringify(r.body));

  r = await post({});
  check('3 ไม่ส่ง serial → 400', r.status === 400, JSON.stringify(r.body));

  // --- UI ---
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const dialogs = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.url().endsWith('/api/status')) {
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(STATUS) });
    }
    req.continue();
  });
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.evaluate(() => document.querySelector('[data-tab="status"]')?.click());
  await sleep(1200);

  const cards = () => page.evaluate(() => [...document.querySelectorAll('#status-cards .st-card')]
    .filter((c) => c.querySelector('.st-title').textContent.includes('Phone'))
    .map((c) => ({
      title: c.querySelector('.st-title').textContent,
      lines: [...c.querySelectorAll('.st-line')].map((l) => l.textContent),
      btn: [...c.querySelectorAll('.st-action')].some((b) => b.textContent.includes('รีสตาร์ทแอป')),
    })));
  let cs = await cards();
  const on = cs.find((c) => c.title.includes('Phone On'));
  const off = cs.find((c) => c.title.includes('Phone Off'));
  check('4 ปุ่มโชว์บนการ์ดที่เชื่อมแล้วเท่านั้น', on?.btn === true && off?.btn === false, JSON.stringify(cs.map((c) => [c.title, c.btn])));

  const clickRestart = () => page.evaluate(() => {
    const card = [...document.querySelectorAll('#status-cards .st-card')]
      .find((c) => c.querySelector('.st-title').textContent.includes('Phone On'));
    [...card.querySelectorAll('.st-action')].find((b) => b.textContent.includes('รีสตาร์ทแอป')).click();
  });

  setSt({ top: `${PKG}/com.thaivivat.claimonapp.MainActivity`, am: [] });
  await clickRestart();
  await sleep(1500);
  cs = await cards();
  const line = (cs.find((c) => c.title.includes('Phone On'))?.lines || []).find((l) => l.includes('รีสตาร์ท'));
  check('5 กดแล้วการ์ดบอกแอปที่รีสตาร์ท + adb ถูกเรียกจริง', !!line && line.includes(PKG)
    && (readSt().am || []).length === 2 && dialogs.length === 0, `${line} · dialogs=${JSON.stringify(dialogs)}`);
  await page.screenshot({ path: path.join(process.cwd(), 'restart-app.png') });

  setSt({ top: 'com.sec.android.app.launcher/.activities.LauncherActivity', am: [] });
  await clickRestart();
  await sleep(1500);
  check('6 หน้า Home → alert บอกให้เปิดแอปก่อน', dialogs.some((d) => d.includes('Home')), JSON.stringify(dialogs));

  check('7 ไม่มี JS error', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
