#!/usr/bin/env node
/* Monthly link check for the Citizen Services Portal.
   Reads every official site from index.html (the same list the fake-site checker uses),
   checks each one, and writes link-report.md and link-report.json.
   Usage: node tools/linkcheck.mjs [path/to/index.html]   (Node 18+) */
import fs from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2] || new URL('../index.html', import.meta.url).pathname;
const html = fs.readFileSync(file, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const app = scripts[scripts.length - 1];

// Run the app script with minimal stubs so the data and officialList() are built.
const noop = () => {};
const hook = v => [typeof v === 'function' ? v() : v, noop];
const React = { createElement: () => null, Fragment: 'f', useState: hook, useEffect: noop, useMemo: f => f(), useRef: () => ({}), useCallback: f => f };
const store = {};
const win = {
  React, ReactDOM: { createRoot: () => ({ render: noop }) },
  localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
  matchMedia: () => ({ matches: false }), addEventListener: noop, removeEventListener: noop,
  location: { hash: '', protocol: 'file:' }, navigator: { onLine: true, userAgent: 'node' },
  document: { getElementById: () => ({ style: {} }), documentElement: { setAttribute: noop, removeAttribute: noop, style: {} }, querySelector: () => null, addEventListener: noop, removeEventListener: noop }
};
win.window = win; win.self = win; win.globalThis = win;
Object.assign(win, { setTimeout, clearTimeout, setInterval, clearInterval, Intl, Date, Math, JSON, URL, Map, Set, Array, Object, String, Number, console });
vm.createContext(win);
vm.runInContext(app, win, { filename: 'index.html' });
const sites = win.__NSP_OFFICIAL();
console.log(`Checking ${sites.length} sites…`);

const TIMEOUT = 20000, CONCURRENCY = 8;
async function check(site) {
  const url = 'https://' + site.domain + '/';
  for (const method of ['HEAD', 'GET']) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const res = await fetch(url, { method, redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (link check; Nagarik Sewa Portal)' } });
      clearTimeout(timer);
      if (method === 'HEAD' && (res.status === 405 || res.status === 403 || res.status >= 500)) continue;
      const finalHost = new URL(res.url).hostname.replace(/^www\./, '');
      const moved = finalHost !== site.domain && !finalHost.endsWith('.' + site.domain);
      return { ...site, url, status: res.status, ok: res.ok, moved, finalUrl: res.url };
    } catch (e) {
      clearTimeout(timer);
      if (method === 'GET') return { ...site, url, status: 0, ok: false, error: e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message) };
    }
  }
}
const results = []; let i = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (i < sites.length) { const s = sites[i++]; results.push(await check(s)); } }));
results.sort((a, b) => a.domain.localeCompare(b.domain));

// Only some failures mean the link is wrong. Most .gov.np servers drop or time out connections from
// overseas machines such as GitHub's runners, and many use certificates Node rejects but browsers in
// Nepal open. Those are listed separately and do not open an issue.
const GONE = new Set(['ENOTFOUND']);                 // the domain no longer exists
const isGone = r => !r.ok && (GONE.has(r.error) || r.status === 404 || r.status === 410);
const gone = results.filter(isGone);
const moved = results.filter(r => r.ok && r.moved);
const unreachable = results.filter(r => !r.ok && !isGone(r));
const date = new Date().toISOString().slice(0, 10);
const why = r => {
  const e = r.error || '';
  if (r.status) return 'HTTP ' + r.status;
  if (e === 'ENOTFOUND') return 'domain does not exist';
  if (/TIMEOUT|timeout|ECONNRESET|ECONNREFUSED|EAI_AGAIN/.test(e)) return 'no response from GitHub (often blocked outside Nepal)';
  if (/CERT|SELF_SIGNED|LEAF|ALTNAME/.test(e)) return 'security certificate problem (' + e + ')';
  return e;
};
const row = r => `| ${r.en} | ${r.domain} | ${why(r)} | ${r.moved ? r.finalUrl : ''} |`;
const md = [`# Link check ${date}`, '',
  `Checked ${results.length} sites: ${results.length - gone.length - moved.length - unreachable.length} working, ${gone.length} broken, ${moved.length} moved, ${unreachable.length} could not be checked from GitHub.`, '',
  '## Broken: fix these', '', 'The domain no longer exists or the page is missing. Find the new official address and update `index.html`.', '',
  '| Site | Domain | Problem | |', '|---|---|---|---|', ...(gone.length ? gone.map(row) : ['| none | | | |']), '',
  '## Moved to another domain: update these', '', '| Site | Domain | Status | Now at |', '|---|---|---|---|', ...(moved.length ? moved.map(row) : ['| none | | | |']), '',
  `<details><summary>Could not be checked from GitHub (${unreachable.length}). Usually fine; check by hand from Nepal before changing anything.</summary>`, '',
  '| Site | Domain | Result | |', '|---|---|---|---|', ...unreachable.map(row), '', '</details>'].join('\n');
fs.writeFileSync('link-report.md', md);
fs.writeFileSync('link-report.json', JSON.stringify({ date, results }, null, 1));
console.log(md.split('\n').slice(0, 3).join('\n'));
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `broken=${gone.length}\nmoved=${moved.length}\n`);
