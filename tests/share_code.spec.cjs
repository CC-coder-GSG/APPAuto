// Run: node tests/share_code.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// Real component in Chromium with a stub API; never contacts the cloud.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const uploads = [];
    let reads = 0;
    let hold = 0;
    await page.route('http://omniqa.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<input id="f" type="file" accept=".dwg,.dxf" multiple>
        <a href="#" id="outer"><span id="share"></span></a><span id="pick"></span><div id="group"></div>
        <script type="module">import '/static/js/api.js'; import '/static/js/components/share-code.js';
          share.innerHTML = OmniQAShareCode.shareButton('/file/1', '图纸.dwg'); pick.innerHTML = OmniQAShareCode.pickButton('#f');
          group.innerHTML = ['a.dwg', 'b.dwg'].map((n) => OmniQAShareCode.shareGroup('<a href="#">' + n + '</a>', '/file/' + n, n, { label: '' })).join('');
          window.outerClicks = 0; outer.onclick = () => { outerClicks++; }; window.changes = 0; f.onchange = () => { changes++; }; window.ready = true;</script>` });
      if (url.pathname.startsWith('/static/')) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(root, url.pathname.slice(8)), 'utf8') });
      if (url.pathname === '/file/1') { reads++; return route.fulfill({ body: 'dwg' }); }
      if (url.pathname === '/api/share-code/shares') { uploads.push(route.request().postData()); if (hold) { await new Promise((r) => setTimeout(r, hold)); return route.abort().catch(() => {}); } return route.fulfill({ json: { code: '0551', filename: /filename="([^"]+)"/.exec(uploads.at(-1))[1], size: 3, expires_at: new Date(Date.now() + 3600e3).toISOString(), qr_text: 'https://cloud.test/?code=0551' } }); }
      if (url.pathname === '/api/share-code/shares/0551') return route.fulfill({ json: { code: '0551', filename: '图纸.dwg', cloud_name: '__F_E01A00.ShareAppUnrecognitionFile.图纸.dwg', size: 3 } });
      if (url.pathname === '/api/share-code/shares/0551/download') return route.fulfill({ body: 'dwg' });
      return route.fulfill({ status: 404, json: { detail: '分享码不存在或已过期' } });
    });
    await page.goto('http://omniqa.test/');
    await page.waitForFunction(() => window.ready);

    // 文件并排时，每个文件和自己的分享按钮成一组，按钮说明里带文件名
    assert.deepEqual(await page.$$eval('#group .sc-group', (els) => els.map((el) => [el.children.length, el.firstElementChild.textContent, el.lastElementChild.dataset.scName, el.lastElementChild.title.includes(el.firstElementChild.textContent)])),
      [[2, 'a.dwg', 'a.dwg', true], [2, 'b.dwg', 'b.dwg', true]]);

    // 生成：外层链接不触发；有效期内复用同一个码
    await page.click('[data-sc-share]');
    await page.waitForSelector('.sc-qr svg');
    assert.equal(await page.textContent('[data-sc-code]'), '0551');
    await page.keyboard.press('Escape');
    await page.click('[data-sc-share]');
    await page.waitForSelector('[data-sc-code]');
    assert.equal(uploads.length, 1);
    await page.click('[data-sc-redo]');
    await page.waitForFunction(() => document.querySelector('[data-sc-code]'));
    assert.equal(uploads.length, 2);

    // 改后缀：按新名称重新上传，不重复读文件；名字没变时沿用原来的码；再次打开给改名后的码
    const readsBefore = reads;
    await page.click('[data-sc-rename]');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'shareCodeExt');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-sc-code]');
    assert.equal(uploads.length, 2);
    await page.click('[data-sc-rename]');
    await page.click('[data-sc-ext="zip"]');
    await page.click('[data-sc-ok]');
    await page.waitForSelector('[data-sc-code]');
    assert.equal(uploads.length, 3);
    assert.match(uploads[2], /filename="图纸\.zip"/);
    assert.equal(reads, readsBefore);
    await page.keyboard.press('Escape');
    await page.click('#share [data-sc-share]');
    assert.match(await page.textContent('[data-sc-sub]'), /图纸\.zip/);
    assert.equal(uploads.length, 3);
    // 上传途中改名：作废的那次不能盖掉改名界面
    hold = 300;
    await page.click('[data-sc-redo]');
    await page.waitForFunction(() => /正在上传/.test(document.querySelector('.sc-busy')?.textContent));
    await page.click('[data-sc-rename]');
    hold = 0;
    await page.waitForTimeout(500);
    assert.equal(await page.inputValue('#shareCodeExt'), 'zip');
    await page.click('[data-sc-back]');
    await page.waitForSelector('[data-sc-code]');
    // 多套了一层后缀
    await page.click('[data-sc-rename]');
    await page.fill('#shareCodeName', '点.csv');
    await page.fill('#shareCodeExt', 'txt');
    await page.click('[data-sc-inner]');
    assert.deepEqual([await page.inputValue('#shareCodeName'), await page.inputValue('#shareCodeExt')], ['点', 'csv']);
    assert.deepEqual(await page.evaluate(() => ['app-5.0.1.apk', 'a.dwg', '点.csv.txt'].map((n) => OmniQAShareCode.innerName(n))), ['', '', '点.csv']);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => outerClicks), 0);

    // 取回：错误码提示 → 去前缀 → 类型不符时拦住 → 改名后放进输入框，保留已选文件
    await page.setInputFiles('#f', { name: 'old.dxf', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
    await page.click('[data-sc-pick]');
    await page.fill('#shareCodeInput', '9999');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /已过期/.test(document.querySelector('#shareCodeDialog .tod-err').textContent));
    await page.fill('#shareCodeInput', 'https://cloud.test/fc/s3/shared/download?code=0551');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#shareCodeName');
    assert.deepEqual([await page.inputValue('#shareCodeName'), await page.inputValue('#shareCodeExt')], ['图纸', 'dwg']);
    assert.deepEqual(await page.$$eval('[data-sc-ext]', (els) => els.map((el) => el.dataset.scExt)), ['dwg', 'dxf']);
    await page.fill('#shareCodeExt', '.exe');
    await page.keyboard.press('Enter');
    assert.match(await page.textContent('#shareCodeDialog .tod-err'), /不支持 \.exe/);
    await page.click('[data-sc-ext="dxf"]');
    await page.fill('#shareCodeName', '桥梁');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#shareCodeDialog', { state: 'detached' });
    assert.deepEqual(await page.evaluate(() => [...f.files].map((x) => x.name)), ['old.dxf', '桥梁.dxf']);
    assert.equal(await page.evaluate(() => changes), 2);
    console.log('share code spec passed');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
