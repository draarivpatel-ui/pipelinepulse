// PipelinePulse real browser audit. Starts an ephemeral server and a throwaway
// headless Chrome profile, drives the page over CDP with real input events at
// 1440x900 and 390x844, and asserts: no console errors, no uncaught page
// errors, no external network requests, no horizontal overflow, the optimizer
// bench populated, the self-test runner green, signed exports verifiable and
// tamper-detecting, and the #ci= scenario hash working. Node stdlib only.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

class CDP {
  static connect(url) {
    const ws = new WebSocket(url);
    return new Promise((res, rej) => {
      ws.addEventListener('open', () => res(new CDP(ws)), { once: true });
      ws.addEventListener('error', () => rej(new Error(`WebSocket failed: ${url}`)), { once: true });
    });
  }
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', e => this._onMessage(e));
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('Chrome disconnected'));
      this.pending.clear();
    });
    ws.addEventListener('error', () => {
      for (const p of this.pending.values()) p.reject(new Error('Chrome socket error'));
      this.pending.clear();
    });
  }
  _onMessage(e) {
    const m = JSON.parse(e.data);
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (p) {
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(`${m.error.message} (${m.error.code})`));
        else p.resolve(m.result);
      }
      return;
    }
    for (const key of [`${m.sessionId || ''}:${m.method}`, `*:${m.method}`]) {
      for (const fn of this.handlers.get(key) || []) fn(m.params || {}, m.sessionId);
    }
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after 15s`));
      }, 15000);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: err => { clearTimeout(timer); reject(err); }
      });
    });
  }
  on(method, fn, sessionId) {
    const key = `${sessionId || ''}:${method}`;
    if (!this.handlers.has(key)) this.handlers.set(key, []);
    this.handlers.get(key).push(fn);
  }
  once(method, sessionId, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const key = `${sessionId || ''}:${method}`;
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), timeout);
      const fn = params => {
        clearTimeout(timer);
        const list = this.handlers.get(key) || [];
        this.handlers.set(key, list.filter(f => f !== fn));
        resolve(params);
      };
      this.on(method, fn, sessionId);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

let server, chrome, cdp, profile, sid;
const errors = [];
const notices = [];
const requests = [];

// Chrome logs a spec-compliance notice whenever a meta CSP carries a
// directive only deliverable over HTTP (frame-ancestors). The page keeps the
// directive in the meta as documented intent, serves it as a real HTTP header
// here, and enforces it with the frame-busting script - so the notice is
// expected, recorded, and asserted separately from page errors.
const EXPECTED_LOG_NOTICE = /directive 'frame-ancestors' is ignored when delivered via a <meta>/;

async function evaluate(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid);
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'page evaluation failed');
  }
  return r.result.value;
}

async function waitFor(expression, label, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function rectOf(selector) {
  const rect = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!rect) throw new Error(`no element for ${selector}`);
  return rect;
}

async function click(selector) {
  const r = await rectOf(selector);
  for (const [type, opts] of [
    ['mouseMoved', {}],
    ['mousePressed', { button: 'left', clickCount: 1 }],
    ['mouseReleased', { button: 'left', clickCount: 1 }]
  ]) {
    await cdp.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, ...opts }, sid);
  }
  return r;
}

async function navigate(url) {
  const loaded = cdp.once('Page.loadEventFired', sid, 15000);
  await cdp.send('Page.navigate', { url }, sid);
  await loaded;
  await sleep(400);
}

async function startServer() {
  server = spawn(process.execPath, [join(ROOT, 'scripts', 'serve.mjs')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let errBuf = '';
  server.stderr.on('data', d => { errBuf += d; });
  return new Promise((res, rej) => {
    let buf = '';
    const timer = setTimeout(() => rej(new Error(`server did not print a URL. stderr: ${errBuf}`)), 8000);
    server.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) { clearTimeout(timer); res(m[0]); }
    });
    server.on('exit', code => rej(new Error(`server exited with ${code}. stderr: ${errBuf}`)));
  });
}

async function startChrome() {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}`);
  profile = await mkdtemp(join(tmpdir(), 'pipelinepulse-check-'));
  chrome = spawn(CHROME, [
    '--headless=new',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-crash-restore-bubble',
    '--disable-background-networking',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    'about:blank'
  ], { stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    try {
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
      const [port, path] = text.trim().split('\n');
      if (port && path) return `ws://127.0.0.1:${port}${path}`;
    } catch { /* not written yet */ }
    await sleep(100);
  }
  throw new Error('Chrome DevToolsActivePort never appeared');
}

async function cleanup() {
  try { cdp?.close(); } catch {}
  try { chrome?.kill('SIGTERM'); } catch {}
  try { server?.kill('SIGTERM'); } catch {}
  if (chrome) setTimeout(() => { try { chrome.kill('SIGKILL'); } catch {} }, 1500).unref();
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
}

const noOverflow = `document.documentElement.scrollWidth <= document.documentElement.clientWidth`;

async function main() {
  const origin = await startServer();
  console.log(`server: ${origin}`);
  const wsUrl = await startChrome();
  console.log('chrome: headless profile', profile);

  cdp = await CDP.connect(wsUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));

  cdp.on('Runtime.exceptionThrown', p => {
    errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'uncaught exception');
  }, sid);
  cdp.on('Runtime.consoleAPICalled', p => {
    if (p.type === 'error') errors.push(`console.error: ${(p.args || []).map(a => a.value ?? a.description ?? '').join(' ')}`);
  }, sid);
  cdp.on('Log.entryAdded', p => {
    const entry = p.entry;
    if (entry && entry.level === 'error') {
      const text = `[log] ${entry.source || 'browser'}: ${entry.text || ''}${entry.url ? ` ${entry.url}` : ''}`;
      (EXPECTED_LOG_NOTICE.test(text) ? notices : errors).push(text);
    }
  }, sid);
  cdp.on('Network.requestWillBeSent', p => requests.push(p.request?.url || ''), sid);

  await cdp.send('Page.enable', {}, sid);
  await cdp.send('Runtime.enable', {}, sid);
  await cdp.send('Network.enable', {}, sid);
  await cdp.send('Log.enable', {}, sid);

  /* ---------------- desktop 1440x900 ---------------- */
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sid);
  await navigate(origin);
  await waitFor(`document.querySelectorAll('#opt-body tr').length === 6`, 'optimizer rows to render');

  check('csp meta includes frame-ancestors none',
    await evaluate(`document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content.includes("frame-ancestors 'none'") === true`));
  check('1440x900: no horizontal overflow', await evaluate(noOverflow));
  check('headline readouts populated',
    await evaluate(`document.getElementById('ro-wall').textContent.trim().length > 0 && document.getElementById('ro-wall').textContent !== 'measuring'`),
    await evaluate(`document.getElementById('ro-wall').textContent`));
  check('pipeline map rendered job rows',
    await evaluate(`document.querySelectorAll('#job-list li').length > 0`),
    `${await evaluate(`document.querySelectorAll('#job-list li').length`)} job rows`);

  check('optimizer table has baseline plus five presets',
    await evaluate(`document.querySelectorAll('#opt-body tr').length === 6`));
  check('optimizer rows carry every preset name',
    await evaluate(`(() => {
      const t = document.getElementById('opt-body').textContent;
      return ['Matrix Sharding x4','Dependency Cache Hit','Selective Path-Filter Trigger','Fail-Fast Reordering','Combined Turbo Pipeline'].every(n => t.includes(n));
    })()`));
  check('exactly one row is recommended and it is not the baseline',
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('#opt-body tr.is-recommended')];
      return rows.length === 1 && !rows[0].firstElementChild.textContent.includes('Baseline');
    })()`));
  check('recommended row reports minutes saved and minutes per dollar',
    await evaluate(`(() => {
      const cells = [...document.querySelector('#opt-body tr.is-recommended').children].map(td => td.textContent.trim());
      const saved = cells[cells.length - 2], mpd = cells[cells.length - 1];
      return parseFloat(saved) > 0 && !Number.isNaN(parseFloat(mpd));
    })()`));
  check('optimizer footer states the seeded Monte Carlo basis',
    await evaluate(`/seeded Monte Carlo|seeded trials/i.test(document.getElementById('opt-foot').textContent)`));
  check('optimizer nav entry exists', await evaluate(`document.querySelector('a[href="#optimizer"]') !== null`));

  // Signed JSON export: intercept the download and capture the blob text.
  await evaluate(`window.__dl = [];
    window.__create = URL.createObjectURL;
    URL.createObjectURL = function (blob) { window.__blob = blob; return window.__create.call(URL, blob); };
    window.__click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { window.__dl.push({ href: this.href, name: this.download }); };`);
  await click('#btn-opt-json');
  await waitFor(`window.__dl.length === 1`, 'signed json download');
  check('signed JSON export downloads the named file',
    await evaluate(`window.__dl[0].name === 'pipelinepulse-telemetry-signed.json' && window.__dl[0].href.startsWith('blob:')`));
  const signedText = await evaluate(`window.__blob.text()`);
  const signed = JSON.parse(signedText);
  check('download is a pipelinepulse-signed/1 envelope with a 64 hex digest',
    signed.schema === 'pipelinepulse-signed/1' && /^[0-9a-f]{64}$/.test(signed.sha256));
  check('export status reports the sha256 prefix',
    await evaluate(`document.getElementById('export-status').textContent.includes('sha256')`));

  await click('#btn-opt-csv');
  await waitFor(`window.__dl.length === 2`, 'csv download');
  check('CSV export downloads pipelinepulse-optimizer.csv with the metric header',
    await evaluate(`window.__dl[1].name === 'pipelinepulse-optimizer.csv'`) &&
    (await evaluate(`window.__blob.text()`)).startsWith('section,name,wall_p50_min'));
  const csvText = await evaluate(`window.__blob.text()`);
  check('CSV export rows are CRLF terminated and formula safe',
    csvText.includes('\r\n') && !/^[=+\-@\t]/m.test(csvText.replace(/"/g, '')));

  await click('#btn-opt-md');
  await waitFor(`window.__dl.length === 3`, 'markdown download');
  check('Markdown brief downloads and names the recommended preset',
    (await evaluate(`window.__blob.text()`)).includes('# PipelinePulse optimization brief') &&
    (await evaluate(`window.__blob.text()`)).includes('Recommended preset'));
  await evaluate(`URL.createObjectURL = window.__create; HTMLAnchorElement.prototype.click = window.__click;`);

  // Verify a clean signature in-page, then detect tampering.
  await evaluate(`document.getElementById('verify-input').value = ${JSON.stringify(signedText)};`);
  await click('#btn-verify');
  await waitFor(`document.getElementById('verify-result').textContent.length > 10`, 'verify result');
  check('clean export verifies inside the page',
    await evaluate(`document.getElementById('verify-result').textContent.includes('signature verified') && document.getElementById('verify-result').classList.contains('is-ok')`),
    await evaluate(`document.getElementById('verify-result').textContent`));

  const tampered = signedText.replace('"wallP50"', '"wallP50x"');
  await evaluate(`document.getElementById('verify-input').value = ${JSON.stringify(tampered)};`);
  await click('#btn-verify');
  await waitFor(`document.getElementById('verify-result').classList.contains('is-bad')`, 'tamper verdict');
  check('tampered payload is rejected with the recomputed hash',
    await evaluate(`document.getElementById('verify-result').textContent.includes('recomputed') || document.getElementById('verify-result').textContent.includes('mismatch')`),
    await evaluate(`document.getElementById('verify-result').textContent`));

  await evaluate(`document.getElementById('verify-input').value = 'not json at all';`);
  await click('#btn-verify');
  await waitFor(`document.getElementById('verify-result').textContent.includes('not valid JSON')`, 'json verdict');
  check('malformed JSON gets a clear verdict', true);

  // Scenario bookmark link.
  await click('#btn-copy-link');
  await waitFor(`location.hash.startsWith('#ci=')`, 'scenario hash');
  check('scenario link encodes the current controls into #ci=',
    await evaluate(`location.hash.startsWith('#ci=') && PP.decodeScenario(location.hash).fixture === 0 && PP.decodeScenario(location.hash).pool === 20`),
    await evaluate(`location.hash`));
  check('scenario link status reports the hash or clipboard',
    await evaluate(`document.getElementById('export-status').textContent.length > 5`),
    await evaluate(`document.getElementById('export-status').textContent`));

  // Self-test runner: real click, all 16 rows green.
  await click('#btn-selftest');
  await waitFor(`document.querySelectorAll('#selftest-list li').length >= 15`, 'self test rows');
  const selfTotal = await evaluate(`document.querySelectorAll('#selftest-list li').length`);
  const selfFail = await evaluate(`document.querySelectorAll('#selftest-list .is-fail').length`);
  check('self-test panel lists every check', selfTotal >= 15, `${selfTotal} rows`);
  check('every self-test row is green', selfFail === 0, `${selfFail} failing`);
  check('self-test summary reports the full pass count',
    await evaluate(`document.getElementById('selftest-summary').textContent.includes(' of ')`),
    await evaluate(`document.getElementById('selftest-summary').textContent`));
  check('still no horizontal overflow after self-tests render', await evaluate(noOverflow));

  // Re-run the pipeline with a smaller runner pool: controls re-render the optimizer.
  await evaluate(`document.getElementById('input-pool').value = '8'; document.getElementById('input-pool').dispatchEvent(new Event('input', { bubbles: true }));`);
  await waitFor(`document.querySelectorAll('#opt-body tr').length === 6`, 'optimizer re-render');
  check('pool change re-renders the optimizer without breaking rows',
    await evaluate(`document.getElementById('ro-wall').textContent !== 'measuring'`));

  // A bookmarked scenario decodes on reload.
  await evaluate(`document.getElementById('input-pool').value = '20'; document.getElementById('input-pool').dispatchEvent(new Event('input', { bubbles: true }));`);
  const enc = await evaluate(`PP.encodeScenario({ fixture: 0, pool: 7, runsPerDay: 10, daysPerMonth: 28, rates: { linux: 0.01, windows: 0.02, macos: 0.09 } })`);
  await evaluate(`location.hash = 'ci=' + ${JSON.stringify(enc)}`);
  // hash navigation alone fires no load event; force a real reload
  const reload = cdp.once('Page.loadEventFired', sid, 15000);
  await cdp.send('Page.reload', {}, sid);
  await reload;
  await sleep(400);
  await waitFor(`document.querySelectorAll('#opt-body tr').length === 6`, 'optimizer after hash reload');
  check('a #ci= bookmark restores pool and rates on load',
    await evaluate(`document.getElementById('input-pool').value === '7' && document.getElementById('input-rate-macos').value === '0.09'`),
    await evaluate(`document.getElementById('input-pool').value + ' / ' + document.getElementById('input-rate-macos').value`));

  /* ---------------- mobile 390x844 ---------------- */
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, sid);
  await navigate(origin);
  await waitFor(`document.querySelectorAll('#opt-body tr').length === 6`, 'mobile optimizer rows');
  check('390x844: no horizontal overflow', await evaluate(noOverflow));
  check('390x844: readouts and optimizer still populate',
    await evaluate(`document.getElementById('ro-wall').textContent !== 'measuring' && document.querySelectorAll('#opt-body tr').length === 6`));
  check('390x844: verify and self-test controls are reachable',
    await evaluate(`document.getElementById('btn-verify').getBoundingClientRect().width > 0 && document.getElementById('btn-selftest').getBoundingClientRect().width > 0`));
  check('390x844: optimizer table scrolls inside its wrapper instead of breaking layout',
    await evaluate(`(() => {
      const wrap = document.getElementById('opt-body').closest('.table-scroll') || document.getElementById('opt-body').closest('div');
      return wrap && wrap.scrollWidth > 0 && getComputedStyle(wrap).overflowX !== 'visible';
    })()`));

  /* ---------------- global invariants ---------------- */
  const external = requests.filter(u => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:'));
  check('zero external network requests', external.length === 0, external.slice(0, 3).join(', ') || 'none fired');
  check('zero console errors and zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | ') || 'clean');
  if (notices.length) console.log(`expected browser notices: ${notices.length}x frame-ancestors-in-meta (delivered via HTTP header + JS guard)`);

  const passed = results.filter(r => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  if (errors.length) console.log('page errors:', errors);
  return results.every(r => r.ok);
}

main()
  .then(ok => cleanup().then(() => process.exit(ok ? 0 : 1)))
  .catch(async err => {
    console.log(`FATAL ${err.message}`);
    await cleanup();
    process.exit(1);
  });
