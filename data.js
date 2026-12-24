'use strict';
/* Reads GitHub straight from the browser. The key stays in this browser and goes only to api.github.com. */
const OWNER = 'pavjstn-ui', RUNNER = 'notebook-runner', RECORDS = 'self-improve-lab';
const API = 'https://api.github.com/', QUIET = 18e5, LOST_AFTER = 7 * 36e5;
const TEST_NAME = /\b(tests?|pytest|ci|checks?|lint|evals?|bench\w*)\b/i;
const WHERE = { actions: 'GitHub', kaggle: 'Kaggle GPU', colab: 'Colab GPU', manual: 'By hand' };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('lab.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lab.' + k, JSON.stringify(v)); } catch { /* full or blocked: the site still works, only slower */ } },
  drop() { try { Object.keys(localStorage).filter(k => k.startsWith('lab.')).forEach(k => localStorage.removeItem(k)); } catch { /* nothing stored */ } },
};
let token = store.get('token', '');

class GitHubError extends Error { constructor(status, text) { super(text); this.status = status; } }
async function gh(path, { raw, method = 'GET', body } = {}) {
  let r;
  try { r = await fetch(API + path, { method, cache: 'no-cache', headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' }, body: body && JSON.stringify(body) }); }
  catch { throw new GitHubError(0, 'GitHub cannot be reached. Check your connection.'); }
  if (!r.ok) {
    const limit = r.headers.get('x-ratelimit-remaining') === '0';
    throw new GitHubError(r.status, limit ? 'GitHub’s hourly limit is used up. It resets within an hour.' : r.status === 401 ? 'The key has expired or is wrong.' : r.status === 403 || r.status === 404 ? 'The key has no access to this.' : `GitHub answered ${r.status}.`);
  }
  return raw ? r.text() : r.status === 204 ? null : r.json();
}
const pool = async (items, size, fn) => { const q = [...items]; await Promise.all(Array.from({ length: size }, async () => { while (q.length) await fn(q.shift()); })); };
const pretty = p => p.split('/').pop().replace(/\.ipynb$/, '').replace(/[_-]+/g, ' ').trim();
const lost = (state, start) => state === 'running' && Date.now() - Date.parse(start) > LOST_AFTER ? 'lost' : state;

const Data = {
  repos: [], pushed: {}, checked: {}, actions: store.get('actions', {}), blobs: store.get('blobs', {}), tree: {}, runner: null, records: null, problems: {},

  async files(repo) { const t = await gh(`repos/${OWNER}/${repo}/git/trees/HEAD?recursive=1`); if (t.truncated) this.problems[repo] = `${repo} is too large to list fully, so some runs may be missing`; return new Map(t.tree.filter(x => x.type === 'blob').map(x => [x.path, x.sha])); },
  /* A file with the same content never has to be read twice. */
  async json(repo, sha) { if (!(sha in this.blobs)) { let v = null; const s = await gh(`repos/${OWNER}/${repo}/git/blobs/${sha}`, { raw: true }); try { v = JSON.parse(s); } catch { /* broken file, shown as a problem by the caller */ } this.blobs[sha] = v; } return this.blobs[sha]; },

  async readRunner() {
    const f = await this.files(RUNNER), get = async p => f.has(p) ? gh(`repos/${OWNER}/${RUNNER}/git/blobs/${f.get(p)}`, { raw: true }) : null;
    const [queue, off, ...states] = await Promise.all(['queue.yaml', 'inventory/off.json', 'actions_state.json', 'kaggle_state.json', 'colab_state.json'].map(get));
    const files = [...f].filter(([p]) => /^results\/[^/]+\/[^/]+\/run\.json$/.test(p)), found = [];
    await pool(files, 8, async ([p, sha]) => found.push([p, await this.json(RUNNER, sha)]));
    return runnerData((jsyaml.load(queue) || {}).notebooks || [], states.map(s => JSON.parse(s || '{}')), found, f, JSON.parse(off || '{}'));
  },
  async readRecords() {
    const f = await this.files(RECORDS), found = [];
    await pool([...f].filter(([p]) => /^runs\/[^/]+\.json$/.test(p)), 8, async ([p, sha]) => found.push([p, await this.json(RECORDS, sha)]));
    return recordData(found);
  },
  async attempt(name, fn) { try { const v = await fn(); delete this.problems[name]; return v; } catch (e) { if (e.status === 401) throw e; this.problems[name] = `${name}: ${e instanceof GitHubError ? e.message : 'could not be read.'}`; console.error(name, e); return null; } },

  async refresh() {
    const list = await this.attempt('Repo list', async () => { const out = []; for (let p = 1; ; p++) { const r = await gh(`user/repos?affiliation=owner&sort=full_name&per_page=100&page=${p}`); out.push(...r); if (r.length < 100) return out.filter(x => x.owner.login === OWNER); } });
    if (list) this.repos = list;
    const pushed = Object.fromEntries(this.repos.map(r => [r.name, r.pushed_at]));
    const [a, b] = await Promise.all([
      this.runner && this.tree[RUNNER] === pushed[RUNNER] ? null : this.attempt('Notebook runs', () => this.readRunner()),
      this.records && this.tree[RECORDS] === pushed[RECORDS] ? null : this.attempt('Test records', () => this.readRecords())]);
    if (a) { this.runner = a; this.tree[RUNNER] = pushed[RUNNER]; } if (b) { this.records = b; this.tree[RECORDS] = pushed[RECORDS]; }
    let failed = 0;
    await pool(this.repos, 8, async ({ name: n }) => {
      const old = this.actions[n], live = old?.runs.some(r => r.state === 'running');
      if (old && !live && n !== RUNNER && old.pushed === pushed[n] && Date.now() - old.at < QUIET) return;
      try { this.actions[n] = { at: Date.now(), pushed: pushed[n], runs: actionRuns(n, await gh(`repos/${OWNER}/${n}/actions/runs?per_page=30`)) }; } catch (e) { if (e.status === 401) throw e; failed++; }
    });
    if (failed) this.problems.actions = `GitHub test runs of ${failed} repos could not be read`; else delete this.problems.actions;
    store.set('actions', this.actions); store.set('blobs', this.blobs);
    return this.state();
  },
  state() {
    const q = this.runner || { runs: [], waiting: [], off: [], count: {}, barred: {} }, rec = this.records || { runs: [], bad: [] };
    const runs = [...q.runs, ...rec.runs, ...Object.values(this.actions).flatMap(a => a.runs)].map(r => ({ ...r, state: lost(r.state, r.start) })).sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
    return { owner: OWNER, problems: [...Object.values(this.problems), ...rec.bad.map(b => `${b} is not a valid record`)], runs, waiting: q.waiting, off: q.off, barred: q.barred,
      repos: this.repos.map(r => ({ name: r.name, about: r.description, pushed: r.pushed_at, archived: !!r.archived, url: r.html_url, notebooks: q.count[r.name] || [0, 0] })) };
  },
  start: (repo, again) => gh(`repos/${OWNER}/${RUNNER}/actions/workflows/run-repo.yml/dispatches`, { method: 'POST', body: { ref: 'main', inputs: { repo, again: String(again) } } }),
  stop: r => gh(`repos/${OWNER}/${r.repo}/actions/runs/${r.id.slice(3)}/cancel`, { method: 'POST' }),
  page: r => gh(`repos/${OWNER}/${RUNNER}/git/blobs/${r.page}`, { raw: true }),
};

function runnerData(queue, states, found, files, barred) {
  const rows = new Map(queue.map(x => [x.id, x])), runs = [], finished = new Set();
  for (const [p, r] of found) {
    if (!r) continue;
    const [, dir, stamp] = p.split('/'), id = r.notebook || dir, src = r.source || {};
    const state = { ran: 'passed', failed: 'failed' }[r.status] || (r.finished ? 'stopped' : 'running');
    if (state === 'passed') finished.add(id);
    if (!r.started) continue;
    runs.push({ id: `nb-${dir}-${stamp}`, item: id, kind: 'notebook', state, repo: (src.repo || RUNNER).split('/').pop(), name: pretty(src.path || id), path: src.path, start: r.started, end: r.finished, where: WHERE[r.route] || r.route,
      detail: r.error, commit: r.source_commit, page: files.get(`results/${dir}/${stamp}/index.html`), url: `https://github.com/${OWNER}/${RUNNER}/tree/main/results/${dir}/${stamp}` });
  }
  const key = x => `${x.id}@${(x.source_commit || 'unpinned').slice(0, 12)}${x.rerun ? '#' + x.rerun : ''}`;
  const done = new Set(states.flatMap(s => ['completed', 'submitted', 'failed'].flatMap(k => s[k] || []))), tried = new Set(runs.map(r => r.item)), waiting = [], off = [], count = {};
  for (const x of queue) {
    const src = x.source || {}, repo = (src.repo || RUNNER).split('/').pop(), c = count[repo] ||= [0, 0]; c[1]++; if (finished.has(x.id)) c[0]++;
    const item = { id: x.id, repo, name: pretty(src.path || x.id), path: src.path, route: x.route, where: WHERE[x.route] || x.route, blocked: x.blocked, priority: x.priority ?? 50, needs: (x.needs || []).filter(n => !finished.has(n)).map(n => pretty(rows.get(n)?.source?.path || n)) };
    if (x.enabled && !done.has(key(x)) && !done.has(x.id)) waiting.push(item); else if (!x.enabled && !tried.has(x.id)) off.push(item);
  }
  waiting.sort((a, b) => a.priority - b.priority);
  return { runs, waiting, off, count, barred };
}
/* Optional parts of a record that turn a run into a readable finding. Anything malformed is left out. */
function findingData(r) {
  const t = v => typeof v === 'string' ? v : null, num = v => Number.isFinite(v), c = r.chart;
  const ok = c && Array.isArray(c.series) && c.series.length <= 4 && Array.isArray(c.rows) && c.rows.every(x => t(x.label) && Array.isArray(x.values) && x.values.length === c.series.length && x.values.every(num));
  return { headline: t(r.headline), verdict: t(r.verdict), about: t(r.about), next: t(r.next), learned: Array.isArray(r.learned) ? r.learned.filter(t) : [],
    chart: ok ? { series: c.series.map(String), max: num(c.max) && c.max > 0 ? c.max : 100, note: t(c.note), rows: c.rows.map(x => ({ label: x.label, values: x.values, range: Array.isArray(x.range) && x.range.length === x.values.length && x.range.every(p => Array.isArray(p) && p.length === 2 && p.every(num)) ? x.range : null })) } : null };
}
function recordData(found) {
  const runs = [], bad = [];
  for (const [p, r] of found) {
    if (!r || !r.repo || !r.name || !['passed', 'failed', 'running', 'stopped'].includes(r.state) || !Date.parse(r.start)) { bad.push(p); continue; }
    const int = v => Number.isInteger(v) ? v : null;
    runs.push({ id: 'rec-' + p.slice(5, -5), item: `${r.repo}/${r.name}`, kind: 'test', state: r.state, repo: String(r.repo).split('/').pop(), name: String(r.name), start: r.start, end: r.end, where: r.where && String(r.where), detail: r.detail && String(r.detail), commit: r.commit && String(r.commit), passed: int(r.passed), total: int(r.total), ...findingData(r), url: `https://github.com/${OWNER}/${RECORDS}/blob/main/${p}` });
  }
  return { runs, bad };
}
const actionRuns = (repo, body) => (body.workflow_runs || []).filter(r => !['skipped', 'action_required'].includes(r.conclusion)).map(r => {
  const live = r.status !== 'completed';
  return { id: `gh-${r.id}`, item: `${repo}/${r.path}`, kind: TEST_NAME.test(`${r.name} ${r.path.split('/').pop()}`) ? 'test' : 'job', repo, name: r.name, state: live ? 'running' : { success: 'passed', failure: 'failed', timed_out: 'failed', startup_failure: 'failed' }[r.conclusion] || 'stopped', start: r.run_started_at || r.created_at, end: live ? null : r.updated_at, where: 'GitHub', detail: r.display_title, commit: r.head_sha, url: r.html_url };
});
if (typeof module !== 'undefined') module.exports = { runnerData, recordData, actionRuns, lost };
