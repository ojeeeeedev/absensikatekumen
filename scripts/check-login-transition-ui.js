import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const port = 6600 + process.pid % 300;
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['app.js'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port) },
  stdio: 'ignore',
});

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(baseUrl)).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Local server did not start');
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  let releaseLogin;
  const loginGate = new Promise(resolve => { releaseLogin = resolve; });
  await page.route('**/api/absensi', async route => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    await loginGate;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'ok', expiresAt: Math.floor(Date.now() / 1000) + 3600 }),
    });
  });
  await page.addInitScript(() => {
    window.__loginAnimationStarts = [];
    document.addEventListener('animationstart', event => {
      if (event.target.id === 'login-section' || event.target.id === 'app-container') {
        window.__loginAnimationStarts.push({ id: event.target.id, name: event.animationName });
      }
    }, true);
  });

  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  if (!(await page.locator('#app-container').evaluate(element => element.classList.contains('state-auth')))) {
    throw new Error('Expected the login screen on first load');
  }

  await page.fill('#login-input', 'secret');
  await page.click('#login-btn');
  await page.waitForFunction(() => document.getElementById('login-btn').classList.contains('is-busy'));
  await page.waitForTimeout(250);

  const busy = await page.evaluate(() => {
    const button = document.getElementById('login-btn');
    return {
      isBusy: button.classList.contains('is-busy'),
      ariaBusy: button.getAttribute('aria-busy'),
      disabled: button.disabled,
      spinnerOpacity: getComputedStyle(button.querySelector('.btn-spinner')).opacity,
      iconOpacity: getComputedStyle(button.querySelector('re-icon')).opacity,
    };
  });
  if (!busy.isBusy || busy.ariaBusy !== 'true' || busy.disabled ||
      busy.spinnerOpacity !== '1' || busy.iconOpacity !== '0') {
    throw new Error(`Login button busy state is wrong: ${JSON.stringify(busy)}`);
  }

  releaseLogin();
  await page.waitForFunction(() => document.getElementById('login-section').classList.contains('is-leaving'));
  const leaving = await page.evaluate(() => {
    const section = document.getElementById('login-section');
    return {
      computedAnimation: getComputedStyle(section).animationName,
      animations: section.getAnimations().map(animation => animation.animationName),
    };
  });
  if (leaving.computedAnimation !== 'loginLeave' || !leaving.animations.includes('loginLeave')) {
    throw new Error(`Login leave animation did not win the cascade: ${JSON.stringify(leaving)}`);
  }

  await page.waitForFunction(() => document.getElementById('app-container').classList.contains('state-scanning'));
  await page.waitForTimeout(250);
  const handoff = await page.evaluate(() => {
    const button = document.getElementById('login-btn');
    return {
      container: document.getElementById('app-container').className,
      stillLeaving: document.getElementById('login-section').classList.contains('is-leaving'),
      isBusy: button.classList.contains('is-busy'),
      ariaBusy: button.getAttribute('aria-busy'),
      inputAriaBusy: document.getElementById('login-input').getAttribute('aria-busy'),
      animations: window.__loginAnimationStarts,
    };
  });
  if (!handoff.container.includes('state-scanning') || handoff.stillLeaving ||
      handoff.isBusy || handoff.ariaBusy !== null || handoff.inputAriaBusy !== null ||
      !handoff.animations.some(animation => animation.id === 'login-section' && animation.name === 'loginLeave')) {
    throw new Error(`Login hand-off did not complete cleanly: ${JSON.stringify(handoff)}`);
  }
  console.log('Login busy state and hand-off check passed');
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
