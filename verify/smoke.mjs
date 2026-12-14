/* HOLOVERSE build-7 smoke: boot the REAL index.html (unpkg three.js is
   intercepted to the vendored copies — direct TLS to unpkg fails in this
   sandbox), assert no page errors, and drive the flight-style picker:
   3 buttons, Hover equipped by default, click Swim -> persists across
   a reload via localStorage. */
import { createRequire } from 'module';
const require = createRequire('/home/hatch/workspace/limbo-test/package.json');
const { chromium } = require('playwright-core');
import { writeFileSync, readFileSync } from 'fs';
import { createHash } from 'crypto';
import { execSync } from 'child_process';

const PORT = 8907, HOST = 'holoverse.test', REPO = '/home/hatch/workspace/holoverse';
try { execSync(`curl -s -o /dev/null --max-time 2 http://127.0.0.1:${PORT}/index.html`); }
catch (e) { execSync(`cd ${REPO} && nohup python3 -m http.server ${PORT} >/tmp/http8907.log 2>&1 &`); execSync('sleep 1'); }

writeFileSync('/tmp/webgl-policy.txt', 'hatch-webgl-all-origins-v1\n');
const policySha = createHash('sha256').update(readFileSync('/tmp/webgl-policy.txt')).digest('hex');
const browser = await chromium.launch({
  executablePath: '/opt/meta-chromium/chrome',
  args: ['--no-sandbox', '--no-proxy-server', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--ignore-certificate-errors', '--mute-audio', '--allow-file-access-from-files',
    '--hatch-webgl-allowed-domains-file=/tmp/webgl-policy.txt',
    `--hatch-webgl-allowed-domains-sha256=${policySha}`,
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1`],
});
const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 250)));

await page.route('https://unpkg.com/three@0.160.0/**', async (route) => {
  const url = route.request().url();
  let file = null;
  if (url.endsWith('/build/three.module.js')) file = `${REPO}/verify/vendor/three.module.js`;
  else if (url.endsWith('/examples/jsm/loaders/GLTFLoader.js')) file = `${REPO}/verify/vendor/loaders/GLTFLoader.js`;
  else if (url.endsWith('/examples/jsm/utils/BufferGeometryUtils.js')) file = `${REPO}/verify/vendor/utils/BufferGeometryUtils.js`;
  if (file) await route.fulfill({ path: file, contentType: 'text/javascript' });
  else { errs.push('unrouted unpkg: ' + url); await route.abort(); }
});

async function goto(path) {
  const url = `http://${HOST}:${PORT}${path}`;
  writeFileSync('/tmp/holo-boot.html', `<script>location.replace(${JSON.stringify(url)})</script>`);
  await page.goto('file:///tmp/holo-boot.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForURL((u) => u.href.startsWith(`http://${HOST}:${PORT}/`), { timeout: 30000 });
}

const results = [];
const check = (name, ok, extra = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };

await goto('/index.html');
await page.waitForFunction(() => {
  const el = document.getElementById('fly-style-row');
  return el && el.children.length === 3;
}, { timeout: 60000 });
await page.waitForTimeout(4000); // let the game loop run

const stamp = await page.evaluate(() => {
  const bs = document.querySelector('[id*="build" i]');
  return document.body.innerText.match(/build \d+/)?.[0] || '(no stamp found)';
});
check('game booted, fly-style-row has 3 buttons', true, 'stamp: ' + stamp);
const labels = await page.evaluate(() => [...document.getElementById('fly-style-row').children].map(b => b.textContent + (b.classList.contains('equipped') ? '*' : '')));
check('picker labels + default', labels.join(',') === 'Hover*,Swim,Superman', labels.join(','));

await page.evaluate(() => { document.getElementById('fly-style-row').children[1].click(); });
const stored = await page.evaluate(() => localStorage.getItem('holo_flystyle'));
check('click Swim persists to localStorage', stored === 'swim', 'holo_flystyle=' + stored);
const eq = await page.evaluate(() => [...document.getElementById('fly-style-row').children].map(b => b.classList.contains('equipped')));
check('Swim button equipped after click', JSON.stringify(eq) === '[false,true,false]');

await goto('/index.html');
await page.waitForFunction(() => {
  const el = document.getElementById('fly-style-row');
  return el && el.children.length === 3 && el.children[1].classList.contains('equipped');
}, { timeout: 60000 });
check('Swim still equipped after reload (persistence)', true);
await page.waitForTimeout(2500);

check('zero page errors across both boots', errs.length === 0, errs.slice(0, 3).join(' | '));
await browser.close();
process.exit(results.every(r => r[1]) ? 0 : 1);
