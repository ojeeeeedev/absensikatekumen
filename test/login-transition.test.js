import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const style = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const scriptSource = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function parseCssRules(css) {
  const rules = [];
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of cleaned.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectorText = match[1].trim();
    if (selectorText.startsWith('@')) continue;
    rules.push({
      selectors: selectorText.split(',').map(selector => selector.trim()),
      body: match[2],
      order: rules.length,
    });
  }
  return rules;
}

function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) || []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) || []).length;
  const types = (selector.match(/(^|[\s>+~])(?:[a-zA-Z][\w-]*)/g) || []).length;
  return [ids, classes, types];
}

function compareSpecificity(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function animationName(body) {
  const match = body.match(/(?:^|;)\s*animation(?:-name)?\s*:\s*([^;]+)/);
  if (!match) return null;
  const value = match[1].replace(/!important/gi, '').trim();
  return value.startsWith('var(') ? value : value.split(/\s+/)[0];
}

function createClassList() {
  const classes = new Set();
  return {
    add(...names) { names.forEach(name => classes.add(name)); },
    remove(...names) { names.forEach(name => classes.delete(name)); },
    toggle(name, force) {
      const enabled = force === undefined ? !classes.has(name) : Boolean(force);
      if (enabled) classes.add(name);
      else classes.delete(name);
      return enabled;
    },
    contains(name) { return classes.has(name); },
  };
}

function createElement(id) {
  const attributes = new Map();
  const classList = createClassList();
  return {
    id,
    value: '',
    type: 'password',
    textContent: '',
    innerHTML: '',
    disabled: false,
    hidden: false,
    inert: false,
    dataset: {},
    style: {
      display: '',
      width: '',
      animation: '',
      justifyContent: '',
      setProperty() {},
      removeProperty() {},
    },
    classList,
    _animations: [],
    getAnimations() { return this._animations; },
    animate() { return { finished: Promise.resolve(), cancel() {} }; },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    removeAttribute(name) { attributes.delete(name); },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { height: 200, top: 0, bottom: 200, left: 0, right: 300, width: 300 }; },
    focus() {},
    appendChild() {},
    remove() {},
    setPointerCapture() {},
    releasePointerCapture() {},
  };
}

function createStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    clear() { values.clear(); },
  };
}

function loadLoginScript() {
  const elements = new Map([
    ['login-input', createElement('login-input')],
    ['login-btn', createElement('login-btn')],
    ['login-error-box', createElement('login-error-box')],
    ['login-section', createElement('login-section')],
  ]);
  const document = {
    readyState: 'complete',
    cookie: '',
    documentElement: createElement('html'),
    body: { dataset: {} },
    getElementById(id) { return elements.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tagName) { return createElement(tagName); },
    addEventListener() {},
    removeEventListener() {},
  };
  const sandbox = {
    console,
    document,
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    fetch: async () => { throw new Error('fetch not configured'); },
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    requestAnimationFrame() { return 0; },
    matchMedia: () => ({ matches: false }),
    createSearchCombobox: () => ({ setItems() {}, setValue() {}, close() {}, open() {} }),
    STATIC_TOPICS: [],
    navigator: { locks: undefined },
    atob,
    Date,
    Promise,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Error,
    RegExp,
    URL,
    decodeURIComponent,
    encodeURIComponent,
    parseInt,
    isFinite,
    isNaN,
    location: { pathname: '/', replaceState() {}, pushState() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.hasActiveSession = () => false;
  sandbox.beginSession = () => true;
  sandbox.navigateToAppView = async () => {};
  sandbox.checkTopicExpiry = () => {};
  vm.runInNewContext(scriptSource, sandbox, { filename: 'public/script.js' });
  return { window: sandbox, elements };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function flushMicrotasks(rounds = 12) {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

describe('login busy state and hand-off', () => {
  it('gives #login-btn the busy state and aria-busy while signing in', async () => {
    const { window, elements } = loadLoginScript();
    const input = elements.get('login-input');
    const button = elements.get('login-btn');
    const errorBox = elements.get('login-error-box');
    input.value = 'secret';

    const response = deferred();
    let fetchCalls = 0;
    window.fetch = () => {
      fetchCalls += 1;
      return response.promise;
    };

    const login = window.handleLogin();
    expect(fetchCalls).toBe(1);
    expect(button.classList.contains('is-busy')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(input.getAttribute('aria-busy')).toBe('true');

    // Re-submitting while the request is in flight must be ignored.
    await window.handleLogin();
    expect(fetchCalls).toBe(1);

    response.resolve({ ok: false, status: 401, json: async () => ({ message: 'Password salah' }) });
    await login;

    expect(button.classList.contains('is-busy')).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(input.getAttribute('aria-busy')).toBeNull();
    expect(errorBox.textContent).toBe('Password salah');
    expect(errorBox.style.display).toBe('block');
  });

  it('waits for the loginLeave animation before showing the app, then clears the busy state', async () => {
    const { window, elements } = loadLoginScript();
    const input = elements.get('login-input');
    const button = elements.get('login-btn');
    const loginSection = elements.get('login-section');
    input.value = 'secret';

    const leaveAnimation = deferred();
    loginSection._animations = [{ finished: leaveAnimation.promise }];
    const navigations = [];
    window.navigateToAppView = async (view, options) => {
      navigations.push({ view, options });
    };
    window.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok', expiresAt: Math.floor(Date.now() / 1000) + 3600 }),
    });

    const login = window.handleLogin();
    await flushMicrotasks();

    expect(loginSection.classList.contains('is-leaving')).toBe(true);
    expect(navigations).toHaveLength(0);
    expect(button.classList.contains('is-busy')).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');

    leaveAnimation.resolve();
    await login;

    expect(navigations).toEqual([{ view: 'scan', options: { historyMode: 'replace', focus: false } }]);
    expect(loginSection.classList.contains('is-leaving')).toBe(false);
    expect(button.classList.contains('is-busy')).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(input.getAttribute('aria-busy')).toBeNull();
  });

  it('releases the busy state when the app hand-off throws', async () => {
    const { window, elements } = loadLoginScript();
    const input = elements.get('login-input');
    const button = elements.get('login-btn');
    const loginSection = elements.get('login-section');
    input.value = 'secret';

    window.navigateToAppView = async () => { throw new Error('hand-off failed'); };
    window.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok', expiresAt: Math.floor(Date.now() / 1000) + 3600 }),
    });

    await expect(window.handleLogin()).rejects.toThrow('hand-off failed');

    expect(loginSection.classList.contains('is-leaving')).toBe(false);
    expect(button.classList.contains('is-busy')).toBe(false);
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(input.getAttribute('aria-busy')).toBeNull();
  });

  it('uses the loginLeave animation over the enterAnimation at matched specificity', () => {
    const rules = parseCssRules(style);
    const matching = [];
    for (const rule of rules) {
      const name = animationName(rule.body);
      if (!name) continue;
      for (const selector of rule.selectors) {
        if (!selector.includes('#login-section')) continue;
        matching.push({
          selector,
          name,
          specificity: specificity(selector),
          order: rule.order,
        });
      }
    }
    expect(matching.length).toBeGreaterThanOrEqual(2);

    const winner = [...matching].sort((a, b) => {
      const bySpecificity = compareSpecificity(a.specificity, b.specificity);
      return bySpecificity !== 0 ? bySpecificity : a.order - b.order;
    }).at(-1);
    const enterRule = matching.find(entry => entry.name === 'enterAnimation');

    expect(enterRule).toBeTruthy();
    expect(winner.name).toBe('loginLeave');
    expect(compareSpecificity(winner.specificity, enterRule.specificity)).toBeGreaterThan(0);
    expect(style).toMatch(/@keyframes\s+loginLeave\s*\{[\s\S]*?opacity:\s*0/);
  });

  it('wires the busy spinner and accessible busy attributes in the login markup', () => {
    const rules = parseCssRules(style);
    const declarationFor = selector => rules
      .filter(rule => rule.selectors.includes(selector))
      .map(rule => rule.body)
      .join(';');

    expect(declarationFor('#login-btn.is-busy .btn-spinner')).toMatch(/opacity:\s*1/);
    expect(declarationFor('#login-btn.is-busy re-icon')).toMatch(/opacity:\s*0/);
    expect(index).toMatch(/id="login-btn"[^>]*onclick="handleLogin\(\)"/);
    expect(index).toMatch(/<app-spinner[^>]*btn-spinner[^>]*aria-hidden="true"/);
  });
});
