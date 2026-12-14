/* HOLOVERSE avatar harness driver — runs verify/armtest.html in headless
   Chromium (WebGL policy switches per the workspace pattern), prints the
   metrics JSON, and/or captures pose screenshots.

   Usage:
     node armtest.mjs            -> metrics (axis probe + walk cycle)
     node armtest.mjs fly        -> flight-style metrics
     node armtest.mjs shots      -> screenshots: walkA walkB hover swim superman
   Server: python3 -m http.server 8907 in the repo root (started if absent).
*/
import { createRequire } from 'module';
const require = createRequire('/home/hatch/workspace/limbo-test/package.json');
const { chromium } = require('playwright-core');
import { writeFileSync, readFileSync, existsSync } from 'fs';
import { createHash } from 'crypto';
import { execSync } from 'child_process';

const PORT = 8907;
const HOST = 'holoverse.test';
const REPO = '/home/hatch/workspace/holoverse';
const mode = process.argv[2] || 'metrics';

try { execSync(`curl -s -o /dev/null --max-time 2 http://127.0.0.1:${PORT}/index.html`); }
catch (e) {
  execSync(`cd ${REPO} && nohup python3 -m http.server ${PORT} >/tmp/http8907.log 2>&1 &`);
  execSync('sleep 1');
}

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

const page = await browser.newPage({ viewport: { width: 700, height: 700 } });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 300)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });

async function goto(path) {
  const url = `http://${HOST}:${PORT}${path}`;
  writeFileSync('/tmp/holo-boot.html', `<script>location.replace(${JSON.stringify(url)})</script>`);
  await page.goto('file:///tmp/holo-boot.html', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForURL((u) => u.href.startsWith(`http://${HOST}:${PORT}/`), { timeout: 30000 });
}

if (mode === 'shots') {
  const shots = [
    // legacy build-7 set (T-pose VRM 1.0)
    ['walkA', 'test1.vrm', 'arm-walkA.png'], ['walkB', 'test1.vrm', 'arm-walkB.png'],
    ['hover', 'test1.vrm', 'arm-hover.png'], ['swim', 'test1.vrm', 'arm-swim.png'],
    ['superman', 'test1.vrm', 'arm-superman.png'],
    // build-8 T-vs-A comparison set
    ['idle', 'test1.vrm', 'arm-T-idle.png'], ['walkA', 'test1.vrm', 'arm-T-walk.png'],
    ['superman', 'test1.vrm', 'arm-T-superman.png'],
    ['idle', 'test1a.vrm', 'arm-A-idle.png'], ['walkA', 'test1a.vrm', 'arm-A-walk.png'],
    ['superman', 'test1a.vrm', 'arm-A-superman.png'],
  ];
  for (const [kind, file, name] of shots) {
    await goto(`/verify/armtest.html?shot=${kind}&file=${file}`);
    await page.waitForFunction(() => document.title.startsWith('SHOT-READY') || document.title === 'ERROR', { timeout: 60000 });
    const title = await page.title();
    if (title === 'ERROR') { console.log(kind, file, 'ERROR', await page.textContent('#out')); continue; }
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${REPO}/verify/${name}` });
    console.log('shot', kind, file, '->', name, 'ok');
  }
} else {
  const path = mode === 'fly' ? '/verify/armtest.html?fly=1' : '/verify/armtest.html';
  await goto(path);
  await page.waitForFunction(() => document.title === 'METRICS-DONE' || document.title === 'ERROR', { timeout: 90000 });
  console.log(await page.textContent('#out'));
}
if (errs.length) console.log('PAGE ERRORS:', errs.slice(0, 6).join(' | '));
await browser.close();
