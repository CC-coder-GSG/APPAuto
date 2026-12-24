// Run: node tests/video_player.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 视频在线播放：预览弹窗里的入口、播放、拖动、关闭、失败提示。真实组件 + 桩接口，不访问禅道。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');
const file = (id, title) => ({ id, title, url: `/zentao/files/${id}`, extension: title.split('.').pop(), is_image: false, size: 2048 });
const bug = { id: 77, title: '崩溃', status: 'active', status_zh: '激活', severity: 2, pri: 1, zentao_url: 'http://z.invalid/', actions: [],
  steps: '<p><a href="/zentao/files/5">正文.webm</a><video src="/zentao/files/6" onerror="window.xss=1"></video><video src="javascript:1"></video></p>',
  files: [file(1, '现场"录屏.webm'), file(2, '坏的.mp4'), file(3, '过期.mp4'), file(8, '残缺.webm'), file(4, '旧格式.avi')] };

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let clip = null;
    let expired = true;
    const plays = [];
    await page.route('http://omniqa.test/**', async (route) => {
      const req = route.request();
      const { pathname } = new URL(req.url());
      if (pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css"><button id="opener">x</button>
        <script type="module">for (const m of ['api.js', 'components/share-code.js', 'components/video-player.js', 'components/entity-preview-modal.js']) await import('/static/js/' + m); window.ready = true;</script>` });
      }
      if (pathname.startsWith('/static/')) {
        return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, pathname.slice(8)), 'utf8') });
      }
      if (pathname === '/zentao/bugs/77/preview') return route.fulfill({ json: bug });
      if (pathname === '/api/media/play') {
        const body = req.postDataJSON();
        plays.push(body.url);
        return route.fulfill({ json: { url: `/api/media/stream/${body.url.split('/').pop()}` } });
      }
      if (pathname === '/api/media/stream/3' && expired) return route.fulfill({ status: 404, json: { detail: '播放缓存已清理，请重新打开' } });
      if (pathname.startsWith('/api/media/stream/')) {
        const data = pathname.endsWith('/2') ? Buffer.alloc(4000, 'x') : pathname.endsWith('/8') ? clip.subarray(0, 110) : clip;
        const start = Number(/bytes=(\d+)/.exec(req.headers().range || '')?.[1] || 0);
        return route.fulfill({ status: 206, contentType: 'video/webm', headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${data.length - 1}/${data.length}` }, body: data.subarray(start) });
      }
      return route.fulfill({ status: 404, json: { detail: 'not found' } });
    });
    await page.goto('http://omniqa.test/');
    await page.waitForFunction(() => window.ready);
    clip = Buffer.from(await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 360, height: 1600 });
      const ctx = canvas.getContext('2d');
      const timer = setInterval(() => { ctx.fillStyle = `hsl(${performance.now() % 360},60%,50%)`; ctx.fillRect(0, 0, 360, 1600); }, 40);
      const rec = new MediaRecorder(canvas.captureStream(25), { mimeType: 'video/webm;codecs=vp8' });
      const parts = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      const stopped = new Promise((r) => { rec.onstop = r; });
      rec.start(100);
      const size = () => parts.reduce((n, p) => n + p.size, 0);
      for (let i = 0; i < 60 && size() < 3000; i += 1) await new Promise((r) => setTimeout(r, 100)); // 机器忙时多等几帧
      await new Promise((r) => setTimeout(r, 400)); rec.stop(); await stopped; clearInterval(timer);
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
    }));
    assert.ok(clip.length > 1000, '测试视频没有录到画面');
    const video = '#omniqaVideoPlayer video';
    const failText = async () => { await page.waitForSelector('.vp-state strong'); return page.textContent('.vp-state'); };

    await page.evaluate(() => OmniQAPreview.openBug(77));
    await page.waitForSelector('.vp-tile');
    // 正文链接、正文内嵌视频、附件都能播；浏览器放不了的 avi 只保留下载；javascript: 地址被丢弃
    assert.deepEqual(await page.$$eval('[data-video-play]', (els) => els.map((e) => e.dataset.videoName)),
      ['正文.webm', '正文视频.mp4', '现场"录屏.webm', '坏的.mp4', '过期.mp4', '残缺.webm']);
    assert.equal(await page.locator('.epv-body video, .epv-panel video').count(), 0);

    await page.locator('.vp-tile').first().click();
    await page.waitForSelector(video, { state: 'visible' });
    assert.deepEqual(plays, ['/zentao/files/1']);
    assert.equal(await page.$eval(video, (v) => v.videoWidth), 360);
    // 竖屏长视频随窗口缩放，始终完整留在屏幕内，不挡标题栏
    for (const [width, height] of [[1200, 900], [900, 420], [420, 760], [1200, 900]]) {
      await page.setViewportSize({ width, height });
      const [box, bar] = await page.evaluate((s) => [document.querySelector(s), document.querySelector('.vp-bar')].map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }), video);
      assert.ok(box.l >= 0 && box.t >= bar.b && box.r <= width && box.b <= height && box.b > height - 40, JSON.stringify({ width, height, box }));
    }
    // 录屏文件没写时长也能拖动进度条；在画面外松手不会关掉播放器
    assert.ok(await page.$eval(video, (v) => Number.isFinite(v.duration) && v.duration > 0));
    await page.$eval(video, (v) => { v.pause(); v.currentTime = 0; });
    const rect = await page.locator(video).boundingBox();
    const y = rect.y + rect.height - 22;
    await page.mouse.move(rect.x + 40, y);
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * 0.5, y, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction((s) => { const v = document.querySelector(s); const at = v.currentTime / v.duration; return at > 0.3 && at < 0.7; }, video);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width + 8, y, { steps: 6 });
    await page.mouse.up();
    assert.equal(await page.locator('#omniqaVideoPlayer').count(), 1);
    assert.equal(await page.getAttribute('[data-vp-download]', 'href'), '/api/media/stream/1?download=1');
    await page.keyboard.press('Escape'); // 只关播放器，预览弹窗还在，焦点回到封面
    assert.equal(await page.locator('#omniqaVideoPlayer').count(), 0);
    assert.ok(await page.locator('.epv-panel').isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.dataset.videoName), '现场"录屏.webm');

    await page.locator('.vp-tile').nth(1).click();
    assert.match(await failText(), /无法解码/);
    await page.click('[data-vp-close]');

    await page.locator('.vp-tile').nth(3).click(); // 只有文件头：不能一直转圈
    assert.match(await failText(), /无法解码/);
    await page.click('[data-vp-close]');

    await page.locator('.vp-tile').nth(2).click();
    assert.match(await failText(), /播放缓存已清理/);
    expired = false;
    await page.click('[data-vp-retry]');
    await page.waitForSelector(video, { state: 'visible' });
    assert.equal(plays.filter((u) => u === '/zentao/files/3').length, 2); // 重试会换新的播放地址

    await page.mouse.click(6, 500); // 真正点空白处仍可关闭
    assert.equal(await page.locator('#omniqaVideoPlayer').count(), 0);
    assert.equal(await page.evaluate(() => window.xss), undefined);
    assert.deepEqual(errors, []);
    console.log('video player: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
