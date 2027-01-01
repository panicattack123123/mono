// Offline regression: run with node --test tests/release-cache.test.cjs.
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('    async function loadGitHubData() {');
const end = html.indexOf('    loadGitHubData();', start);
assert.ok(start >= 0 && end > start);
const code = html.slice(start, end);

async function lookup(cache, failure = new Set()) {
  const calls = [];
  const applied = [];
  let stored = JSON.stringify(cache);
  const old = Date.now() - 3_600_000;
  const repos = ['monohub', 'monocap'];
  const ctx = vm.createContext({
    CACHE_KEY: 'test',
    CACHE_TTL_MS: 1_800_000,
    SUITE_REPOS: repos,
    STAR_REPOS: new Set(repos),
    OWNER: 'fake',
    localStorage: {
      getItem: () => stored,
      setItem: (_key, value) => { stored = value; }
    },
    fetch: async url => {
      const repo = url.includes('/users/') ? 'stars' : url.split('/').slice(-3)[0];
      calls.push(repo);
      if (failure.has(repo)) return { ok: false };
      return { ok: true, json: async () => repo === 'stars'
        ? [{name: 'monohub', stargazers_count: 7}]
        : { tag_name: 'v2', assets: [], html_url: 'https://example.invalid/release' } };
    },
    applyReleaseData: data => applied.push(JSON.parse(JSON.stringify(data)))
  });
  await vm.runInContext(code + '\nloadGitHubData();', ctx);
  return { calls, applied, cache: JSON.parse(stored), old };
}

test('inline scripts parse offline', () => {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type\s*=\s*["']application\/ld\+json["']/i.test(match[1])) {
      assert.doesNotThrow(() => JSON.parse(match[2]));
    } else {
      assert.doesNotThrow(() => new vm.Script(match[2]));
    }
  }
});

test('partial refresh keeps stale releases, their stamps, and stars', async () => {
  const ts = Date.now() - 3_600_000;
  const initial = {
    ts, releases: { monohub: {tag:'v1'}, monocap: {tag:'v1'} }, totalStars: 5
  };
  const partial = await lookup(initial, new Set(['monocap', 'stars']));
  assert.equal(partial.cache.releases.monohub.tag, 'v2');
  assert.equal(partial.cache.releases.monocap.tag, 'v1');
  assert.equal(partial.cache.releaseTs.monocap, ts);
  assert.ok(partial.cache.releaseTs.monohub > ts);
  assert.equal(partial.cache.totalStars, 5);
  assert.equal(partial.cache.starsTs, ts);
  const next = await lookup(partial.cache);
  assert.deepEqual(next.calls.sort(), ['monocap', 'stars']);
  assert.equal(next.cache.releases.monocap.tag, 'v2');
  assert.equal(next.cache.totalStars, 7);
  const fresh = await lookup(next.cache);
  assert.deepEqual(fresh.calls, []);
});

test('all failures leave old cache unchanged', async () => {
  const initial = {
    ts: Date.now() - 3_600_000,
    releases: { monohub: {tag:'v1'}, monocap: {tag:'v1'} },
    totalStars: 5
  };
  const result = await lookup(initial, new Set(['monohub', 'monocap', 'stars']));
  assert.deepEqual(result.cache, initial);
  assert.equal(result.applied[0].releases.monocap.tag, 'v1');
});
