const { chromium } = require('playwright');
const [url, dur, out] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(url); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  const n = Math.round(+dur * 30);
  for (let i = 0; i < n; i++) { await p.evaluate((t) => renderAt(t), i / 30); await p.screenshot({ path: `${out}/f${String(i).padStart(4, '0')}.png` }); }
  console.log('frames', n, errs.length ? errs : 'no errors'); await b.close();
})();
