'use strict';
const $ = i => document.getElementById(i);
/* All data goes in as text, never as markup. */
const E = (tag, p = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(p)) {
    if (v == null || v === false) continue;
    if (k === 'on') e.addEventListener('click', v);
    else if (k === 'style') Object.assign(e.style, v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
};
const WORD = { passed: 'Passed', failed: 'Failed', running: 'Running', stopped: 'Stopped', lost: 'Lost contact', none: 'No record' };
const KIND = { notebook: 'Notebook', test: 'Test', job: 'Background job' };
let S = null, checked = 0, busy = false, dead = false, print = '', notice = null, span = '7d', kind = 'tests', only = 'all', repoOnly = 'all', sort = ['last', -1], pick = null;

const T = s => s ? Date.parse(s) : 0;
const ago = s => { const m = (Date.now() - (+s || T(s))) / 6e4; return m < 1 ? 'just now' : m < 60 ? `${m | 0} min ago` : m < 1440 ? `${m / 60 | 0} h ago` : m < 2880 ? 'yesterday' : new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: m > 4e5 ? 'numeric' : undefined }); };
const full = s => s ? new Date(s).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const took = r => { if (!r.end) return ''; const s = Math.max(0, Math.round((T(r.end) - T(r.start)) / 1e3)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${s / 3600 | 0} h ${Math.round(s % 3600 / 60)} min`; };
const n = (c, one, many = one + 's') => `${c} ${c === 1 ? one : many}`;
const st = (s, word) => E('span', { class: `st ${s}` }, word || WORD[s]);
const bad = r => r.state === 'failed' || r.state === 'lost';
const real = r => r.kind !== 'job';
const repoUrl = r => `#/repo/${encodeURIComponent(r)}`;
const query = () => $('q').value.trim().toLowerCase();
const hit = (...t) => query().split(/\s+/).every(w => t.join(' ').toLowerCase().includes(w));

/* The newest run of each thing decides whether it still needs you. Runs arrive newest first. */
const latest = () => { const m = new Map(); for (const r of S.runs) if (!m.has(r.item)) m.set(r.item, r); return [...m.values()]; };
const score = r => r.total != null ? `${r.passed} of ${r.total}` : '';
const runRow = r => E('a', { class: 'row', href: `#/run/${encodeURIComponent(r.id)}` }, st(r.state, r.verdict), E('strong', {}, r.name, E('span', { class: 'dim', style: { fontWeight: 400 } }, `  ${r.repo}`)),
  E('span', { class: 't', title: full(r.start) }, [score(r), ago(r.start)].filter(Boolean).join(', ')), r.detail && bad(r) ? E('span', { class: 'why' }, r.detail) : null);
/* A finding is drawn from the numbers in the record: before, after and any comparison, with the spread between runs. */
const pct = v => `${Math.round(v)}%`;
function finding(r) {
  const c = r.chart, max = c?.max || 100;
  return [c ? E('div', { class: 'box chart' }, E('div', { class: 'key' }, c.series.map((s, i) => E('span', {}, E('i', { class: `s${i}` }), s))),
    c.rows.map(x => E('div', { class: 'grp' }, E('h3', {}, x.label), x.values.map((v, i) => E('div', { class: 'line' }, E('span', { class: 'who' }, c.series[i]), E('span', { class: 'track', title: x.range?.[i] ? `Lowest ${pct(x.range[i][0])}, highest ${pct(x.range[i][1])}` : null }, E('i', { class: `s${i}`, style: { width: `${v / max * 100}%` } })), E('b', {}, pct(v)))))),
    c.note ? E('p', { class: 'dim' }, c.note) : null) : null,
    r.learned.length ? [head('What this teaches'), E('ul', { class: 'box facts-list' }, r.learned.map(t => E('li', {}, t)))] : null,
    r.next ? [head('What comes next'), E('p', { class: 'box facts-list' }, r.next)] : null].flat();
}
const list = (rows, none) => E('div', { class: 'box' }, rows.length ? rows : none);
const empty = (b, ...t) => E('div', { class: 'empty' }, E('b', {}, b), ...t);
const head = (t, ...x) => E('div', { class: 'head' }, E('h2', {}, t), ...x);
const seg = (label, opts, val, set) => E('div', { class: 'seg', role: 'group', 'aria-label': label }, opts.map(([k, t]) => E('button', { type: 'button', 'aria-pressed': String(k === val), on: () => { set(k); render(); } }, t)));

const SPAN = { '24h': [36e5, 24], '7d': [216e5, 28], '30d': [864e5, 30] };
function activity() {
  const [size, cols] = SPAN[span], d = new Date(); d.setMinutes(0, 0, 0);
  if (span === '7d') d.setHours(d.getHours() - d.getHours() % 6); if (span === '30d') d.setHours(0);
  const from = +d + size - size * cols, lanes = new Map();
  for (const r of S.runs) { if (!real(r)) continue; const b = Math.floor((T(r.start) - from) / size); if (b < 0 || b >= cols) continue; if (!lanes.has(r.repo)) lanes.set(r.repo, []); (lanes.get(r.repo)[b] ||= []).push(r); }
  const grid = kids => E('div', { class: 'bins', style: { gridTemplateColumns: `repeat(${cols},minmax(0,1fr))` } }, kids);
  const box = E('div', { class: 'box act' });
  if (!lanes.size) box.append(empty('No tests or notebooks ran in this period.', 'Choose a longer period.'));
  for (const [repo, bins] of lanes) box.append(E('div', { class: 'lane' }, E('a', { href: repoUrl(repo), title: repo }, repo), grid(Array.from({ length: cols }, (_, i) => {
    const rs = bins[i]; if (!rs) return E('span');
    const c = ['failed', 'lost', 'running', 'stopped', 'passed'].map(s => [s, rs.filter(r => r.state === s).length]).filter(x => x[1]), t = `${repo}, ${full(from + i * size)}: ${c.map(([s, k]) => `${k} ${WORD[s].toLowerCase()}`).join(', ')}`;
    return E('button', { class: 'bin', type: 'button', title: t, 'aria-label': t, on: () => { pick = { repo, a: from + i * size, b: from + (i + 1) * size }; kind = 'tests'; only = 'all'; location.hash = '#/runs'; } }, c.map(([s, k]) => E('i', { class: s, style: { width: `${k / rs.length * 100}%` } })), rs.length > 1 ? E('b', {}, String(rs.length)) : null);
  }))));
  if (lanes.size) box.append(E('div', { class: 'lane axis' }, E('span'), grid(Array.from({ length: cols }, (_, i) => { const t = new Date(from + i * size);
    const show = span === '24h' ? t.getHours() % 6 === 0 : span === '7d' ? t.getHours() < 6 : i % 7 === 1;
    return E('span', {}, show ? t.toLocaleString('en-GB', span === '24h' ? { hour: '2-digit', minute: '2-digit' } : span === '7d' ? { weekday: 'short' } : { day: 'numeric', month: 'short' }) : ''); }))));
  return box;
}

const why = i => i.blocked ? (typeof i.blocked === 'string' ? i.blocked : 'Blocked') : i.needs.length ? `Waits for ${i.needs.join(', ')}` : i.where === 'Colab GPU' ? 'Starts when Colab has a free GPU, 22:00 to 12:00' : 'Ready to start';
const queueRow = (i, k) => E('a', { class: 'row', href: repoUrl(i.repo) }, E('span', { class: 't' }, k == null ? i.where : `${k + 1}. ${i.where}`), E('strong', {}, i.name, E('span', { class: 'dim', style: { fontWeight: 400 } }, `  ${i.repo}`)), E('span', { class: 't' }, k == null ? 'Switched off' : why(i)));

function overview() {
  const now = latest(), found = S.runs.find(r => r.headline), run = S.runs.filter(r => r.state === 'running'), need = now.filter(bad), nb = S.repos.reduce((a, r) => [a[0] + r.notebooks[0], a[1] + r.notebooks[1]], [0, 0]);
  const tested = new Set(S.runs.filter(real).map(r => r.repo)), live = S.repos.filter(r => !r.archived);
  return [E('h1', {}, `${run.length ? n(run.length, 'run') + ' in progress' : 'Nothing is running'}, ${S.waiting.length ? S.waiting.length + ' waiting' : 'nothing is queued'}, ${need.length ? n(need.length, 'thing') + (need.length === 1 ? ' needs' : ' need') + ' fixing' : 'nothing is broken'}.`),
    E('p', { class: 'sub' }, `${nb[0]} of ${n(nb[1], 'notebook')} have run. ${live.filter(r => tested.has(r.name)).length} of ${n(live.length, 'repo')} have a recorded test.`),
    found ? head('Newest finding', E('a', { class: 'more', href: `#/run/${encodeURIComponent(found.id)}` }, 'See the numbers')) : null,
    found ? E('a', { class: 'box find', href: `#/run/${encodeURIComponent(found.id)}` }, E('strong', {}, found.headline), E('span', { class: 'dim' }, `${found.name}, ${found.repo}, ${ago(found.start)}`)) : null,
    run.length ? [head('Running now'), list(run.map(runRow))] : null,
    head('Activity', seg('Period', [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']], span, v => span = v)), activity(),
    E('div', { class: 'cols' },
      E('section', {}, head('Up next', E('a', { class: 'more', href: '#/queue' }, 'Open queue')), S.waiting.length ? list(S.waiting.slice(0, 8).map(queueRow)) : list([empty('The queue is empty.', S.off.length ? `${n(S.off.length, 'notebook')} never ran and are switched off. These are some of them.` : 'Every notebook has run.'), ...S.off.filter((x, i, a) => a.findIndex(y => y.repo === x.repo) === i).slice(0, 6).map(i => queueRow(i))])),
      E('section', {}, head('Needs fixing', need.length > 8 && E('a', { class: 'more', href: '#/runs', on: () => { only = 'bad'; kind = 'all'; } }, 'Show all')), list(need.slice(0, 8).map(runRow), empty('Nothing is broken.', 'The newest run of everything passed.')))),
    head('Latest results', E('a', { class: 'more', href: '#/runs' }, 'All runs')), list(S.runs.filter(r => real(r) && r.state !== 'running').slice(0, 10).map(runRow), empty('No results yet.'))].flat();
}

function runs() {
  let rs = S.runs.filter(r => (kind === 'all' || (kind === 'tests' ? real(r) : !real(r))) && (only === 'all' || (only === 'bad' ? bad(r) : r.state === only)) && hit(r.name, r.repo, r.detail || ''));
  if (pick) rs = rs.filter(r => r.repo === pick.repo && T(r.start) >= pick.a && T(r.start) < pick.b);
  return [E('h1', {}, 'Runs'), pick ? E('p', { class: 'sub' }, `${pick.repo}, ${full(pick.a)} to ${full(pick.b)}. `, E('a', { href: '#/runs', style: { color: 'var(--link)' }, on: e => { e.preventDefault(); pick = null; render(); } }, 'Show all times')) : null,
    head(n(rs.length, 'run'), seg('Kind', [['tests', 'Tests and notebooks'], ['jobs', 'Background jobs'], ['all', 'Both']], kind, v => kind = v), seg('Result', [['all', 'Any result'], ['bad', 'Failed'], ['passed', 'Passed'], ['running', 'Running']], only, v => only = v)),
    list(rs.slice(0, 300).map(runRow), empty('No run matches.', 'Clear the search or the filters.')), rs.length > 300 ? E('p', { class: 'sub' }, 'Showing the newest 300. Search to narrow it down.') : null];
}

function queue() {
  const w = S.waiting.filter(i => hit(i.name, i.repo, i.where)), o = S.off.filter(i => hit(i.name, i.repo, i.where));
  return [E('h1', {}, S.waiting.length ? `${n(S.waiting.length, 'notebook')} waiting` : 'The queue is empty'), E('p', { class: 'sub' }, 'These start in order, by themselves. To add notebooks, open a repo and press Run.'),
    w.length ? [head('Waiting, in order'), list(w.map(queueRow))] : null, head(`Never run, switched off (${o.length})`), list(o.map(i => queueRow(i)), empty('Nothing here.'))].flat();
}

function repoFacts() {
  const m = new Map(S.repos.map(r => [r.name, { ...r, runs: [], last: null }]));
  for (const r of S.runs) if (real(r)) m.get(r.repo)?.runs.push(r);
  for (const r of m.values()) { const seen = new Set(), cur = r.runs.filter(x => !seen.has(x.item) && seen.add(x.item)); r.last = r.runs[0] || null; r.state = !r.last ? 'none' : cur.some(x => x.state === 'running') ? 'running' : cur.some(bad) ? 'failed' : r.last.state; }
  return [...m.values()];
}
const hist = rs => E('span', { class: 'hist', role: 'img', 'aria-label': `Last ${rs.length} runs, ${rs.filter(bad).length} failed` }, rs.slice(0, 20).reverse().map(r => E('i', { class: r.state, title: `${r.name}: ${WORD[r.state]}, ${full(r.start)}` })));
const nbBar = ([a, b]) => b ? E('span', { class: 'bar' }, E('u', {}, E('i', { style: { width: `${a / b * 100}%` } })), `${a} of ${b}`) : E('span', { class: 'dim' }, 'None listed');
const RANK = { failed: 0, lost: 0, running: 1, passed: 2, stopped: 3, none: 4 };
function repos() {
  const all = repoFacts(), F = { all: () => true, failed: r => r.state === 'failed', tested: r => r.last, none: r => !r.last && !r.archived, nb: r => r.notebooks[1] > r.notebooks[0] };
  const by = { name: r => r.name.toLowerCase(), state: r => RANK[r.state], last: r => T(r.last?.start) || T(r.pushed) / 1e6, nb: r => r.notebooks[1], pushed: r => T(r.pushed) }, [k, dir] = sort;
  const rs = all.filter(r => F[repoOnly](r) && hit(r.name, r.about || '')).sort((a, b) => { const x = by[k](a), y = by[k](b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
  const th = (id, t) => E('th', { 'aria-sort': k === id ? (dir > 0 ? 'ascending' : 'descending') : null }, E('button', { type: 'button', on: () => { sort = [id, k === id ? -dir : id === 'name' || id === 'state' ? 1 : -1]; render(); } }, t + (k === id ? (dir > 0 ? ' ↑' : ' ↓') : '')));
  const c = f => all.filter(F[f]).length;
  return [E('h1', {}, `${all.length} repos`), head('', seg('Show', [['all', 'All'], ['failed', `Needs fixing (${c('failed')})`], ['tested', `Has a record (${c('tested')})`], ['none', `No record (${c('none')})`], ['nb', `Notebooks left to run (${c('nb')})`]], repoOnly, v => repoOnly = v)),
    rs.length ? E('div', { class: 'box' }, E('table', {}, E('thead', {}, E('tr', {}, th('name', 'Repo'), th('state', 'State'), th('last', 'Last test'), E('th', {}, E('button', { type: 'button', disabled: true, style: { cursor: 'default' } }, 'History')), th('nb', 'Notebooks run'), th('pushed', 'Last change'))),
      E('tbody', {}, rs.map(r => E('tr', {}, E('td', {}, E('a', { href: repoUrl(r.name) }, r.name), r.archived ? E('span', { class: 'dim' }, ' archived') : null, r.about ? E('small', { title: r.about }, r.about) : null), E('td', {}, st(r.state)), E('td', { class: 'dim', title: full(r.last?.start) }, r.last ? ago(r.last.start) : ''), E('td', {}, hist(r.runs)), E('td', {}, nbBar(r.notebooks)), E('td', { class: 'dim', title: full(r.pushed) }, r.pushed ? ago(r.pushed) : '')))))) : list([], empty('No repo matches.', 'Clear the search or choose All.'))];
}

/* Starting is two presses: the first shows exactly what will run. */
let asking = null;
const RUNS = ['actions', 'kaggle', 'colab'], SKIP = /(^|\/)(_template|untitled|copy of)|_executed\.ipynb$|a[-_ ]?prime/i; // same rules as run_repo.py
const startable = off => off.filter(i => RUNS.includes(i.route) && !i.blocked && !SKIP.test(i.path || ''));
function startButtons(r, off, waiting) {
  const why = S.barred[r.name], fresh = startable(off).length;
  const b = (t, again, cls) => E('button', { type: 'button', class: `btn ${cls}`, 'aria-expanded': String(asking?.repo === r.name && asking.again === again), on: () => { asking = asking?.repo === r.name && asking.again === again ? null : { repo: r.name, again }; render(); } }, t);
  return E('div', { class: 'btns' }, why || r.archived ? null : [b(fresh ? `Run ${n(fresh, 'new notebook')}` : 'Look for new notebooks and run them', false, 'go'), r.notebooks[0] ? b('Run all again', true, '') : null],
    E('a', { class: 'btn', href: r.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub'), why ? E('p', { class: 'sub' }, `Runs are blocked for this repo. ${why}`) : null);
}
function confirmBox(r, off) {
  if (asking?.repo !== r.name) return null;
  const list = startable(off), colab = list.some(i => i.route === 'colab');
  const go = async e => { e.currentTarget.disabled = true; const { again } = asking; try { await Data.start(r.name, again); say(`Started for ${r.name}. The first notebooks appear here in one to three minutes.`); asking = null; setTimeout(refresh, 8e3); } catch (x) { say(x.message, true); } render(); };
  return E('div', { class: 'box ask' }, E('p', {}, asking.again ? `This runs every notebook of ${r.name} again, also the ones that already ran.` : list.length ? `This starts ${n(list.length, 'notebook')} of ${r.name}:` : `This looks for new notebooks in ${r.name} and starts them.`),
    !asking.again && list.length ? E('ul', {}, list.map(i => E('li', {}, `${i.name}, on ${i.where}`))) : null,
    colab || asking.again ? E('p', { class: 'dim' }, 'Colab notebooks start tonight after 22:00 and can use your paid Colab units.') : null, E('p', { class: 'dim' }, 'Copies, duplicates, templates and notebooks that need a key by hand are left out.'),
    E('div', { class: 'btns' }, E('button', { type: 'button', class: 'btn go', on: go }, 'Start now'), E('button', { type: 'button', class: 'btn', on: () => { asking = null; render(); } }, 'Cancel')));
}
const say = (text, bad) => { notice = { text, bad }; banner(); };
function banner() {
  const e = $('problems'), p = notice ? [notice.text] : S?.problems || [];
  e.hidden = !p.length; e.className = notice && !notice.bad ? 'good' : ''; e.replaceChildren(p.join('. ').replace(/\.\. /g, '. '), notice ? E('button', { type: 'button', on: () => { notice = null; banner(); } }, 'Close') : '');
}

function repo(name) {
  const r = repoFacts().find(x => x.name === name); if (!r) return [empty('This repo is not in your GitHub account.', E('a', { href: '#/repos' }, 'See all repos'))];
  const w = S.waiting.filter(i => i.repo === name), o = S.off.filter(i => i.repo === name), jobs = S.runs.filter(x => x.repo === name && !real(x));
  return [E('p', { class: 'crumb' }, E('a', { href: '#/repos' }, 'Repos')), E('h1', {}, name), r.about ? E('p', { class: 'sub' }, r.about) : null, startButtons(r, o, w), confirmBox(r, o),
    E('dl', { class: 'box facts', style: { marginTop: '22px' } }, E('dt', {}, 'State'), E('dd', {}, st(r.state)), E('dt', {}, 'History'), E('dd', {}, r.runs.length ? hist(r.runs) : 'No tests yet'), E('dt', {}, 'Notebooks run'), E('dd', {}, nbBar(r.notebooks)), E('dt', {}, 'Last change'), E('dd', {}, full(r.pushed) || 'Unknown')),
    w.length ? [head('Up next'), list(w.map(queueRow))] : null, head('Tests and notebooks'), list(r.runs.slice(0, 100).map(runRow), empty('No test is recorded here yet.', 'Runs made by hand in Colab show up only when someone reports them.')),
    o.length ? [head(`Never run, switched off (${o.length})`), list(o.map(i => queueRow(i)))] : null, jobs.length ? [head('Background jobs'), list(jobs.slice(0, 15).map(runRow))] : null].flat();
}

function run(id) {
  const r = S.runs.find(x => x.id === id); if (!r) return [empty('This run is no longer listed.', E('a', { href: '#/runs' }, 'See all runs'))];
  const other = S.runs.filter(x => x.item === r.item && x !== r), row = (k, v) => v ? [E('dt', {}, k), E('dd', {}, v)] : [];
  return [E('p', { class: 'crumb' }, E('a', { href: repoUrl(r.repo) }, r.repo)), E('h1', {}, r.headline || r.name), r.headline ? E('p', { class: 'sub' }, `${r.name}. ${r.about || ''}`) : null, r.headline ? finding(r) : null,
    E('div', { class: 'btns' }, r.page ? E('a', { class: 'btn go', href: `#/result/${encodeURIComponent(r.id)}` }, 'Open the result page') : null, r.state === 'running' && r.id.startsWith('gh-') ? E('button', { type: 'button', class: 'btn', on: async e => { e.currentTarget.disabled = true; try { await Data.stop(r); say('Stop sent. GitHub ends the run within a minute.'); setTimeout(refresh, 6e3); } catch (x) { say(x.message, true); } } }, 'Stop this run') : null, E('a', { class: 'btn', href: r.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub')),
    E('dl', { class: 'box facts', style: { marginTop: '22px' } }, row('Result', st(r.state, r.verdict)), row('Checks passed', score(r)), row('Kind', KIND[r.kind]), row('Started', full(r.start)), row('Took', took(r)), row('Ran on', r.where), row('File', r.path), row('Version', r.commit && r.commit.slice(0, 7))),
    r.detail ? [head(bad(r) ? 'What went wrong' : 'Details'), E('div', { class: 'box' }, r.kind === 'notebook' ? E('pre', {}, r.detail) : E('p', { class: 'empty', style: { color: 'inherit' } }, r.detail))] : null,
    other.length ? [head('Other runs of this'), list(other.slice(0, 30).map(runRow))] : null].flat();
}

/* The result page runs in a sealed frame: its scripts cannot reach the key or this site. */
function result(id) {
  const r = S.runs.find(x => x.id === id); if (!r?.page) return [empty('This run has no result page.', E('a', { href: '#/runs' }, 'See all runs'))];
  const f = E('iframe', { class: 'film', sandbox: 'allow-scripts allow-popups', src: 'view.html', title: `Result of ${r.name}` }), t = E('p', { class: 'sub', role: 'status' }, 'Loading the result page.');
  const ready = async e => { if (e.source !== f.contentWindow || e.data !== 'ready') return; removeEventListener('message', ready); try { f.contentWindow?.postMessage(await Data.page(r), '*'); t.remove(); } catch (x) { t.textContent = x.message; } };
  addEventListener('message', ready);
  return [E('p', { class: 'crumb' }, E('a', { href: `#/run/${encodeURIComponent(id)}` }, `Back to ${r.name}`)), t, f];
}

function signIn(msg) {
  const make = `https://github.com/settings/personal-access-tokens/new?name=Lab+site&description=Read+repos+and+start+notebook+runs&target_name=${OWNER}&expires_in=90&contents=read&actions=write`;
  const i = E('input', { type: 'password', id: 'key', autocomplete: 'off', spellcheck: 'false', placeholder: 'github_pat_…' }), m = E('p', { class: 'why-not', role: 'alert' }, msg || '');
  const f = E('form', { class: 'box ask' }, E('label', { for: 'key' }, 'GitHub key'), i, E('button', { class: 'btn go' }, 'Open the Lab'), m);
  f.addEventListener('submit', async e => { e.preventDefault(); token = i.value.trim(); m.textContent = 'Checking.'; try { const u = await gh('user'); if (u.login !== OWNER) throw new GitHubError(0, `This key belongs to ${u.login}, not ${OWNER}.`); store.set('token', token); dead = false; $('main').replaceChildren(E('p', { class: 'empty' }, 'Reading your repos. The first time takes about 20 seconds.')); refresh(); } catch (x) { token = ''; m.textContent = x.message; } });
  document.body.classList.add('out');
  $('main').replaceChildren(E('div', { class: 'gate' }, E('h1', {}, 'Lab'), E('p', { class: 'sub' }, 'All repos, test runs and the notebook queue, live from GitHub.'), f,
    E('ol', {}, E('li', {}, E('a', { href: make, target: '_blank', rel: 'noopener' }, 'Make a key on GitHub'), '. The settings are filled in.'), E('li', {}, 'Under Repository access, choose All repositories.'), E('li', {}, 'Press Generate token, copy it, and paste it above.')),
    E('p', { class: 'dim' }, 'The key can read your repos and start or stop runs. It cannot change code. It stays in this browser and is sent only to GitHub.')));
}

let shown = '';
function render() {
  if (!S || !token) return;
  document.body.classList.remove('out');
  const [, a = '', ...b] = location.hash.split('/'), arg = decodeURIComponent(b.join('/')), key = location.hash;
  if (a !== 'runs') pick = null;
  if (key !== shown) asking = null;
  if (a === 'result' && key === shown) return banner(); // do not restart an open result page
  const view = a === 'runs' ? runs() : a === 'queue' ? queue() : a === 'repos' ? repos() : a === 'repo' ? repo(arg) : a === 'run' ? run(arg) : a === 'result' ? result(arg) : overview();
  const f = document.activeElement, label = $('main').contains(f) ? [...$('main').querySelectorAll('a,button')].indexOf(f) : -1;
  $('main').replaceChildren(...view.filter(Boolean));
  if (key !== shown) { scrollTo(0, 0); if (shown) $('main').focus({ preventScroll: true }); shown = key; } else if (label >= 0) $('main').querySelectorAll('a,button')[label]?.focus({ preventScroll: true });
  const tab = { repo: 'repos', run: 'runs', result: 'runs' }[a] || a;
  for (const l of $('nav').children) l.getAttribute('href') === `#/${tab}` ? l.setAttribute('aria-current', 'page') : l.removeAttribute('aria-current');
  banner();
}
function live() {
  const e = $('live'), old = checked && Date.now() - checked > 3e5;
  e.className = dead || old ? 'lost' : checked ? 'on' : ''; e.textContent = dead ? 'Not updating' : checked ? `Checked ${ago(checked)}` : token ? 'Reading GitHub' : '';
}
async function refresh() {
  if (busy || !token) return; busy = true;
  try {
    const next = await Data.refresh(), p = JSON.stringify(next); checked = Date.now(); dead = false;
    if (p !== print || !S) { S = next; print = p; render(); }
  } catch (e) { dead = true; if (e.status === 401) { token = ''; signIn(e.message); } else { console.error(e); say(e.message, true); } }
  busy = false; live();
}
addEventListener('hashchange', render);
$('q').addEventListener('input', () => { const p = location.hash.split('/')[1] || ''; if (!['runs', 'queue', 'repos'].includes(p)) location.hash = '#/repos'; else render(); });
addEventListener('keydown', e => { if (e.key === '/' && document.activeElement !== $('q')) { e.preventDefault(); $('q').focus(); } });
$('out').addEventListener('click', () => { store.drop(); location.reload(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - checked > 3e4) refresh(); });
setInterval(live, 15e3); setInterval(() => { if (!document.hidden) refresh(); }, 6e4);
if (top !== self) $('main').textContent = 'Open the Lab in its own tab.'; // never inside another site
else if (token) { live(); refresh(); } else signIn();
