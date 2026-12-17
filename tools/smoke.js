// Browser smoke test: serves the site locally and opens it in headless Chromium.
//
//   node tools/smoke.js            (needs the playwright package and its Chromium; CI installs both)
//
// Checks, at phone and desktop width in each theme: the page starts a game with no errors and nothing
// scrolls sideways. Then checks that reloading the page resumes the game instead of dealing a new one, and that
// every practice tab gives a puzzle that can be answered.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json'
};

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.join(root, rel);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const failures = [];
const check = (ok, msg) => {
  if (!ok) failures.push(msg);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
};

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  // Fonts come from Google; the page must not depend on them, so block outside requests.
  const open = async (viewport, settings) => {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    await page.route(
      u => !u.href.startsWith(url),
      r => r.abort()
    );
    await page.addInitScript(s => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('rmj-settings', s);
        sessionStorage.setItem('seeded', '1');
      }
    }, JSON.stringify(settings));
    await page.goto(url);
    await page.waitForSelector('#hand .tile');
    return { page, errors };
  };

  for (const theme of ['light', 'dark', 'classic', 'parlor', 'tatami', 'lacquer']) {
    for (const [name, viewport] of [
      ['phone', { width: 390, height: 844 }],
      ['desktop', { width: 1440, height: 900 }]
    ]) {
      const { page, errors } = await open(viewport, { theme, speed: 'fast' });
      const tiles = await page.locator('#hand .tile').count();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(
        tiles >= 13 && errors.length === 0 && overflow <= 0,
        `${theme} ${name}: ${tiles} tiles in hand, ${overflow > 0 ? overflow + 'px sideways scroll' : 'no sideways scroll'}${errors.length ? ', errors: ' + errors.join(' | ') : ''}`
      );
      await page.close();
    }
  }

  // You are dealer in the first round, so the game waits for your first discard. The save holds the turn
  // start; reloading must deal nothing new and show the same 14 tiles.
  const { page, errors } = await open({ width: 1280, height: 900 }, { speed: 'fast', lang: 'en' });
  const hand = () =>
    page.$$eval('#hand .tile[data-id]', els =>
      els
        .map(e => +e.dataset.id)
        .sort((a, b) => a - b)
        .join()
    );
  const before = await hand();
  await page.reload();
  await page.waitForSelector('#hand .tile');
  const after = await hand();
  const logText = await page.locator('#log').innerText();
  check(
    before === after && /Resumed/.test(logText) && errors.length === 0,
    `reload resumes the game: hand ${before === after ? 'unchanged' : 'changed'}, log ${/Resumed/.test(logText) ? 'says resumed' : 'has no resume line'}`
  );

  // Keyboard: an arrow key brings focus into the hand, Enter twice discards; ? opens the list of keys.
  {
    const { page, errors } = await open({ width: 1280, height: 900 }, { lang: 'en' });
    const river = () => page.evaluate(() => G.players[0].river.length);
    const before = await river();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForFunction(n => G.players[0].river.length > n, before, { timeout: 5000 }).catch(() => {});
    const after = await river();
    const label = await page.locator('#hand .tile[data-id]').first().getAttribute('aria-label');
    await page.waitForFunction(() => UI.mode === 'discard', null, { timeout: 15000 }).catch(() => {});
    await page.keyboard.press('?');
    const help = await page.locator('#modal:not([hidden]) .kblist').count();
    check(
      after === before + 1 && !!label && help === 1 && errors.length === 0,
      `keyboard: ${after === before + 1 ? 'discarded with Enter' : 'no discard'}, tiles ${label ? 'labelled' : 'unlabelled'}, ${help ? 'key list opens' : 'no key list'}`
    );
  }

  // 3D table: the WebGL scene draws the table at both widths, your discard lands in it, and the header button
  // switches to 2D and back.
  for (const [name, viewport] of [
    ['phone', { width: 390, height: 844 }],
    ['desktop', { width: 1440, height: 900 }]
  ]) {
    const { page, errors } = await open(viewport, { lang: 'en', view: '3d', oneTap: true });
    await page.waitForSelector('.table.v3d canvas.table3d', { timeout: 15000 }).catch(() => {});
    const shown = await page.evaluate(() => V3.on && V3.tiles.size > 0);
    await page.waitForFunction(() => UI.mode === 'discard', null, { timeout: 15000 }).catch(() => {});
    // Click your first hand tile where the scene draws it (one-tap discard).
    const hit = await page.evaluate(() => {
      const id = V3.hand[0],
        m = V3.tiles.get(id),
        r = document.querySelector('canvas.table3d').getBoundingClientRect(),
        v = m.g.position.clone();
      v.y += 0.5;
      v.project(V3.cam);
      return { id, x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    });
    const id = hit.id;
    await page.mouse.click(hit.x, hit.y);
    await page.waitForFunction(i => G.players[0].river.some(r => r.id === i), id, { timeout: 5000 }).catch(() => {});
    await page.waitForFunction(i => V3.tiles.get(i) && V3.tiles.get(i).pose, id, { timeout: 5000 }).catch(() => {});
    const landed = await page.evaluate(
      i => G.players[0].river.some(r => r.id === i) && !!(V3.tiles.get(i) && V3.tiles.get(i).g.visible),
      id
    );
    await page.click('#btnView');
    const flat = await page.evaluate(
      () => !document.querySelector('.table').classList.contains('v3d') && S.view === '2d'
    );
    await page.click('#btnView');
    await page.waitForSelector('.table.v3d', { timeout: 5000 }).catch(() => {});
    const back = await page.evaluate(() => V3.on);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(
      shown && landed && flat && back && overflow <= 0 && errors.length === 0,
      `3D table ${name}: ${shown ? 'drawn' : 'not drawn'}, clicking your tile in the scene ${landed ? 'discards it into the pond' : 'did not discard'}, ${flat && back ? 'switches 2D and back' : 'switch failed'}${overflow > 0 ? ', sideways scroll' : ''}${errors.length ? ', errors: ' + errors.join(' | ') : ''}`
    );
    await page.close();
  }

  // Practice: every tab produces a puzzle that can be answered without errors.
  {
    const { page, errors } = await open({ width: 390, height: 844 }, { lang: 'en' });
    await page.click('#btnPractice');
    const answered = [];
    const tabs = ['eff', 'waits', 'score', 'fu', 'defense', 'daily', 'learn'];
    for (const tab of tabs) {
      await page.click(`[data-tab="${tab}"]`);
      const kind = await page.evaluate(() => PR.p.kind);
      if (kind === 'waits') {
        await page.locator('[data-wait]').first().click();
        await page.click('[data-act="confirm"]');
      } else if (['score', 'fu', 'choice'].includes(kind)) await page.locator('[data-opt]').first().click();
      else await page.locator('[data-pick]').first().click();
      if (await page.locator('.pverdict').count()) answered.push(tab);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    check(
      answered.length === tabs.length && errors.length === 0 && overflow <= 0,
      `practice: answered ${answered.join(', ') || 'nothing'}${overflow > 0 ? ', sideways scroll' : ''}${errors.length ? ', errors: ' + errors.join(' | ') : ''}`
    );
  }

  await browser.close();
  server.close();
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
