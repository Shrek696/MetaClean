import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import exifr from 'exifr';
import { samples } from './samples.mjs';

const channel = process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const browser = await chromium.launch({ channel, headless: true });
const server = process.env.TEST_URL ? undefined : await preview({ preview: { port: 0, host: '127.0.0.1' } });
const base = process.env.TEST_URL ?? server.resolvedUrls.local[0];
const context = await browser.newContext({ viewport: { width: 1440, height: 810 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const errors = [];
const requests = [];
const output = 'output/playwright';
await mkdir(output, { recursive: true });
const fixtures = await samples();
const select = page.locator('#input');
const jpeg = { name: 'private.jpg', mimeType: 'image/jpeg', buffer: fixtures.jpeg };
const png = { name: '<img onerror=alert(1)>.png', mimeType: 'image/png', buffer: fixtures.png };
const webp = { name: 'alpha.webp', mimeType: 'image/webp', buffer: fixtures.webp };
const click = (selector) => page.locator(selector).click();
const visible = (selector) => page.locator(selector).first().waitFor({ state: 'visible' });
const screenshot = (file) => page.screenshot({ path: output + '/' + file + '.png', animations: 'disabled' });
const text = (selector) => page.locator(selector).innerText();
const clipboardFile = async (target, action) => {
  await page.evaluate(
    ({ bytes, action }) => {
      const file = new File([new Uint8Array(bytes)], 'test.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      if (action === 'drop')
        document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
      else if (action === 'paste')
        document.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: transfer }));
      else {
        // Only substitute the OS clipboard boundary in the test browser.
        Object.defineProperty(navigator, 'clipboard', {
          value: { read: async () => [new ClipboardItem({ 'image/png': file })] },
        });
      }
    },
    { bytes: Array.from(target.buffer), action },
  );
  if (action === 'button') await click('#paste');
};
async function download(selector) {
  const wait = page.waitForEvent('download');
  await click(selector);
  const d = await wait;
  return { name: d.suggestedFilename(), data: await readFile(await d.path()) };
}
async function pixels(data) {
  return sharp(data).autoOrient().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
async function chooseLanguage(code) {
  await click('#language');
  await click('#choices [lang=' + code + ']');
  await page.evaluate(() => document.fonts.ready);
}
async function checkLayout(code) {
  const problems = await page.evaluate(() => {
    const issues = [];
    const all = document.querySelectorAll(
      'h1,.card,.card-head,.actions,.summary,.original,.row,.downloads,button:not([hidden])',
    );
    for (const element of all) {
      if (!element.clientWidth) continue;
      // The headline's painted underline intentionally extends below its text.
      if (
        element.scrollWidth > element.clientWidth + 2 ||
        (element.tagName !== 'H1' && element.scrollHeight > element.clientHeight + 2)
      ) {
        issues.push([
          element.id || element.className || element.tagName,
          element.scrollWidth - element.clientWidth,
          element.scrollHeight - element.clientHeight,
        ]);
      }
    }
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight + 2)
      issues.push(['page', root.scrollWidth, root.scrollHeight]);
    return issues;
  });
  assert.deepEqual(problems, [], code + ' ' + JSON.stringify(problems));
}
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
page.on('dialog', async (d) => {
  errors.push(d.message());
  await d.dismiss();
});
context.on('request', (req) => {
  if (/^https?:/.test(req.url())) requests.push([req.method(), req.url(), req.postData()]);
});
page.setDefaultTimeout(7500);
try {
  await page.goto(base, { waitUntil: 'networkidle' });
  assert.equal(await text('h1'), 'What does your photo reveal?');
  assert.equal(await text('.badge'), '100% Free • No sign-up');
  assert.ok(await page.locator('#remove').isDisabled());
  assert.ok(
    (await page.locator('meta[http-equiv=Content-Security-Policy]').getAttribute('content')).includes(
      "connect-src 'none'",
    ),
  );
  await checkLayout('initial');
  await screenshot('home');
  await click('#language');
  assert.equal(await page.locator('#choices button').count(), 20);
  assert.equal(await page.locator('#choices button').last().getAttribute('lang'), 'sv');
  await page.locator('#query').fill('francais');
  assert.equal(await text('#choices button'), 'Français');
  await page.locator('#query').fill('nonsuch');
  assert.equal(await page.locator('#choices button').count(), 0);
  await page.keyboard.press('Escape');
  await click('#theme');
  assert.ok(await page.locator('html.light').count());
  await click('#help');
  assert.ok((await text('#guide')).includes('visible'));
  await page.keyboard.press('Escape');
  await click('#theme');
  console.log('PASS initial view, language search, help, light and dark modes');

  await select.setInputFiles(jpeg);
  await visible('button.gps');
  assert.equal(await text('button.gps'), 'Hidden');
  assert.ok(!(await page.content()).includes('23.500000'));
  await click('button.gps');
  assert.ok((await text('button.gps')).includes('23.500000, -36.250000'));
  await click('button.gps');
  assert.ok(!(await page.content()).includes('23.500000'));
  assert.match(await text('.rows'), /21:34/);
  const codes = 'en es fr de ar hi pt zh ja ko ru tr it id nl pl vi fa ur sv'.split(' ');
  for (const code of codes) {
    await chooseLanguage(code);
    assert.equal(await page.locator('html').getAttribute('lang'), code);
    assert.equal(
      await page.locator('html').getAttribute('dir'),
      ['ar', 'fa', 'ur'].includes(code) ? 'rtl' : 'ltr',
    );
    assert.doesNotMatch(await text('body'), /\{[^}]+\}|undefined|\[object Object\]/);
    assert.equal(await page.locator('.row').count(), 4);
    assert.equal(await page.locator('.gps').getAttribute('aria-pressed'), 'false');
    await checkLayout(code);
    if (['ar', 'ru', 'ur', 'sv', 'hi'].includes(code)) await screenshot('locale-' + code);
  }
  console.log('PASS 20 live language switches, including 3 RTL layouts and hidden GPS');
  await chooseLanguage('en');
  await click('#remove');
  await visible('.downloads .primary');
  assert.equal(await text('.summary h3'), 'Verified');
  assert.equal(await page.locator('.removed').count(), 4);
  await click('.comparison button:first-child');
  assert.equal(await text('button.gps'), 'Hidden');
  await click('.comparison button:last-child');
  const result = await download('.downloads .primary');
  assert.equal(result.name, 'private-clean.jpg');
  assert.equal((await sharp(result.data).metadata()).exif, undefined);
  assert.equal(await exifr.gps(result.data), undefined);
  assert.deepEqual(await pixels(result.data), await pixels(jpeg.buffer));
  await click('#clear');
  console.log('PASS verified single download, independent readers and identical decoded pixels');

  const baseline = requests.length;
  await context.setOffline(true);
  await select.setInputFiles([jpeg, png, webp, jpeg]);
  await visible('#remove:enabled');
  await click('#next');
  assert.ok((await text('.rows')).includes('<img src=x onerror=alert(1)>'));
  assert.equal(await page.locator('.rows img,#filename img').count(), 0);
  await click('#queue');
  assert.equal(await page.locator('#file-list button').count(), 4);
  await click('#file-list button:nth-child(3)');
  assert.equal(await text('#position'), '3 / 4');
  await click('#remove');
  await visible('.downloads .icon-zip');
  const archive = await download('.downloads .primary');
  assert.equal(archive.name, 'MetaClean.zip');
  const zip = unzipSync(archive.data);
  assert.equal(Object.keys(zip).length, 4);
  assert.ok(zip['private-clean-2.jpg']);
  for (const [name, data] of Object.entries(zip)) {
    assert.doesNotMatch(name, /[<>/\\]/);
    const details = await sharp(data).metadata();
    assert.equal(details.exif, undefined);
    assert.equal(details.xmp, undefined);
    assert.deepEqual(await pixels(data), await pixels(fixtures[details.format]));
  }
  await click('#queue');
  await click('#clear-all');
  assert.equal(await text('.state strong'), 'No image selected');
  assert.equal(await page.locator('#photo').getAttribute('src'), null);
  console.log('PASS offline batch, duplicate names, XSS-safe rendering, ZIP and transparency');

  for (const action of ['paste', 'button', 'drop']) {
    await clipboardFile(png, action);
    await visible('#remove:enabled');
    assert.ok((await text('.rows')).includes('Test Artist'));
    await click('#clear');
  }
  await select.setInputFiles({ name: 'portrait.jpg', mimeType: 'image/jpeg', buffer: fixtures.rotated });
  await visible('#remove:enabled');
  await click('#remove');
  await visible('.retained');
  const rotated = await download('.downloads .primary');
  assert.equal((await sharp(rotated.data).metadata()).orientation, 6);
  assert.deepEqual(await pixels(rotated.data), await pixels(fixtures.rotated));
  await click('#clear');
  console.log('PASS drag-and-drop and clipboard events, paste-button adapter, retained orientation');

  await select.setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: fixtures.png.subarray(0, 40),
  });
  await visible('.state.warning');
  assert.ok(await page.locator('#remove').isDisabled());
  assert.equal(await page.locator('.downloads').count(), 0);
  await click('#clear');
  await select.setInputFiles(Array(21).fill(jpeg));
  await visible('#toast');
  assert.ok((await text('#toast')).includes('limit'));
  assert.equal(await text('.state strong'), 'No image selected');
  assert.equal(requests.length, baseline, 'unexpected HTTP request during offline processing');
  assert.ok(
    requests.every(
      ([method, url, body]) =>
        method === 'GET' && new URL(url).origin === new URL(base).origin && body === null,
    ),
  );
  assert.deepEqual(
    await page.evaluate(async () => [
      localStorage.length,
      sessionStorage.length,
      (await indexedDB.databases()).length,
      (await caches.keys()).length,
      document.cookie,
    ]),
    [0, 0, 0, 0, ''],
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS corrupt input, limits, no third-party traffic, zero requests during offline processing and empty storage',
  );
} catch (error) {
  console.error(errors);
  await screenshot('failure');
  throw error;
} finally {
  await browser.close();
  await server?.close();
}
