'use strict';

// ---------- helpers ----------
const $ = (sel) => document.querySelector(sel);
const NUM = new Intl.NumberFormat();
const full = (n) => (n == null ? '—' : NUM.format(n));
const SVGNS = 'http://www.w3.org/2000/svg';

function compact(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return trim(n / 1e9) + 'B';
  if (a >= 1e6) return trim(n / 1e6) + 'M';
  if (a >= 1e4) return trim(n / 1e3) + 'K';
  return NUM.format(n);
}
function trim(x) { return (Math.round(x * 10) / 10).toString(); }

// Creates an element; text is always set with textContent (names come from the API).
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    if (k === 'class') node.className = v; else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}
function svg(tag, attrs) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
  return node;
}

function tile(label, value, hint) {
  return el('div', { class: 'tile' },
    el('div', { class: 'label' }, label),
    el('div', { class: 'value' }, value),
    hint ? el('div', { class: 'hint' }, hint) : '');
}

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

async function getJSON(url) {
  const resp = await fetch(url, { headers: { Accept: 'application/json' } });
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(body.error || `${url}: HTTP ${resp.status}`);
  return body;
}

function showError(msg) {
  const e = $('#error');
  e.textContent = msg || '';
  e.hidden = !msg;
}

// ---------- state ----------
const state = { team: null, donor: null, range: '7d', tz: null, showTable: false };

// ---------- tabs ----------
function route() {
  const view = location.hash === '#donor' ? 'donor' : 'team';
  for (const v of ['team', 'donor']) {
    $('#view-' + v).hidden = v !== view;
    $('#tab-' + v).setAttribute('aria-selected', String(v === view));
  }
  if (view === 'donor') renderCharts(); // sizes depend on the panel being visible
}
window.addEventListener('hashchange', route);

// ---------- team view ----------
function renderTeam(data) {
  const t = data.team;
  $('#title').textContent = `Folding@home · Team ${t.name}`;
  $('#subtitle').textContent = `Team #${t.id} · ${full(data.member_count)} members · updated ${fmtTime(data.fetched_at)}`;
  document.title = `${t.name} · Folding@home team stats`;

  $('#team-tiles').replaceChildren(
    tile('Team score', compact(t.score), full(t.score)),
    tile('Team work units', full(t.wus)),
    tile('Team global rank', '#' + full(t.rank)),
    tile('Members', full(data.member_count)),
  );
  $('#top-heading').textContent = `Top ${data.top.length} contributors`;
  $('#team-meta').textContent = data.donor_position
    ? `${data.donor} is #${data.donor_position} of ${full(data.member_count)}` : '';

  const rows = data.top.map((m) => {
    const share = t.score ? (m.score / t.score) * 100 : 0;
    const link = el('a', { href: `https://stats.foldingathome.org/donor/id/${encodeURIComponent(m.id)}`, rel: 'noopener', target: '_blank' }, m.name);
    return el('tr', { class: m.name === data.donor ? 'me' : null },
      el('td', { class: 'num' }, m.position),
      el('td', {}, link),
      el('td', { class: 'num' }, full(m.score)),
      el('td', { class: 'num' }, full(m.wus)),
      el('td', { class: 'num' }, share.toFixed(share < 1 ? 2 : 1) + '%'),
      el('td', { class: 'num' }, full(m.rank)));
  });
  $('#top-table tbody').replaceChildren(...rows);
}

// ---------- donor view ----------
// The server sends raw collection runs; the browser groups them into clock
// hours or calendar days in the selected time zone.
const RANGES = {
  '24h': { label: 'Last 24 hours', unit: 'hour', span: 24 },
  '7d': { label: '7 days', unit: 'day', span: 7 },
  '30d': { label: '30 days', unit: 'day', span: 30 },
  all: { label: 'All', unit: 'day', span: 0 },
};
const HOUR = 3600e3;

function currentTz() { return state.tz || (state.donor && state.donor.timezone) || 'UTC'; }

const fmtCache = new Map();
function tzFormat(opts) {
  const tz = currentTz();
  const key = tz + JSON.stringify(opts);
  if (!fmtCache.has(key)) {
    let f;
    try { f = new Intl.DateTimeFormat(undefined, { ...opts, timeZone: tz }); }
    catch (e) { f = new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }); }
    fmtCache.set(key, f);
  }
  return fmtCache.get(key);
}
const fmtDayShort = (ms) => tzFormat({ month: 'short', day: 'numeric' }).format(ms);
const fmtDayLong = (ms) => tzFormat({ weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }).format(ms);
const fmtHour = (ms) => tzFormat({ hour: 'numeric' }).format(ms);
const fmtClock = (ms) => tzFormat({ hour: 'numeric', minute: '2-digit' }).format(ms);
const hourKey = (ms) => tzFormat({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).format(ms);
const dayKey = (ms) => tzFormat({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

function duration(secs) {
  const min = Math.round(secs / 60);
  if (min < 90) return `${min} min`;
  const h = Math.floor(min / 60), r = min % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

// Where the hour (or day) changes between t0 and t1, found by stepping 15
// minutes at a time, which also catches zones offset by :30 or :45.
function boundaries(t0, t1, keyFn) {
  const out = [];
  let prev = keyFn(t0);
  for (let t = Math.floor(t0 / 900e3) * 900e3 + 900e3; t <= t1; t += 900e3) {
    const k = keyFn(t);
    if (k !== prev) { out.push(t); prev = k; }
  }
  return out;
}

// Group the runs into the hours or days of the selected range. Each bucket
// holds the credit of the runs collected in it; a run collected exactly on a
// boundary (say 15:00) belongs to the period that just ended (14:00-15:00).
function buckets() {
  const data = state.donor;
  if (!data || !data.runs.length) return [];
  const cfg = RANGES[state.range];
  const keyFn = cfg.unit === 'hour' ? hourKey : dayKey;
  const now = Date.now();
  const runs = data.runs.map((r) => ({ ...r, ms: Date.parse(r.t) }));
  const firstMs = Date.parse(data.first_snapshot);

  // Bucket starts: the last `span` periods up to now, or all since the first snapshot.
  const lookback = cfg.span ? (cfg.span + 1) * (cfg.unit === 'hour' ? HOUR : 24 * HOUR) : now - firstMs + 24 * HOUR;
  let starts = boundaries(now - lookback, now, keyFn);
  if (cfg.span) starts = starts.slice(-cfg.span);
  else starts = starts.filter((t, i) => i === starts.length - 1 || starts[i + 1] > firstMs);
  if (!starts.length) return [];

  const out = starts.map((t, i) => ({
    start: t, end: i + 1 < starts.length ? starts[i + 1] : null,
    score: 0, wus: 0, runs: 0, gapSecs: 0,
  }));
  out[out.length - 1].end = keyFn === hourKey ? out[out.length - 1].start + HOUR : null;
  let i = 0;
  for (const r of runs) {
    const t = r.ms - 1000; // a run on a boundary counts toward the period before it
    if (t < out[0].start) continue;
    while (i + 1 < out.length && t >= out[i + 1].start) i++;
    const b = out[i];
    b.score += r.score; b.wus += r.wus; b.runs += 1;
    if (r.gap) b.gapSecs += r.secs;
  }
  for (const b of out) {
    const endMs = b.end || now + 1;
    b.inProgress = now < endMs && now >= b.start;
    b.beforeHistory = (b.end || now) <= firstMs;
    b.startsHistory = !b.beforeHistory && b.start < firstMs;
  }
  return out;
}

function bucketTitle(b) {
  if (RANGES[state.range].unit === 'hour') {
    return `${fmtDayShort(b.start)}, ${fmtClock(b.start)} – ${fmtClock(b.end || b.start + HOUR)}`;
  }
  return fmtDayLong(b.start);
}

function noteFor(b) {
  const n = [];
  if (b.beforeHistory) return 'Before recording started';
  if (b.inProgress) n.push('In progress');
  if (b.startsHistory) n.push('Recording started during this period');
  if (b.gapSecs) n.push(`Includes ${duration(b.gapSecs)} without collection runs`);
  return n.join(' · ');
}

function renderDonor() {
  const data = state.donor;
  if (!data) return;
  const d = data.donor;
  const pos = state.team && state.team.donor_position;
  $('#donor-tiles').replaceChildren(
    tile('Total score', compact(d.score), full(d.score)),
    tile('Work units', full(d.wus)),
    tile('Position in team', pos ? '#' + pos : '—', state.team ? `of ${full(state.team.member_count)} members` : ''),
    tile('Global donor rank', '#' + full(d.rank), d.users ? `of ${full(d.users)} donors` : ''),
    tile('Active clients', full(d.active_7), `last 7 days · ${full(d.active_50)} in 50 days`),
  );
  fillTzSelect();

  const note = $('#history-note');
  if (data.runs.length < 6) {
    note.hidden = false;
    note.textContent = `The Folding@home API reports only running totals, so this app records ${d.name}'s totals every ` +
      `${duration(data.snapshot_interval_seconds)} and charts what was earned in each hour and day. ` +
      `Recording started ${fmtTime(data.first_snapshot)}; the charts fill in from there.`;
  } else {
    note.hidden = true;
  }
  renderCharts();
  renderTable();
}

function renderTable() {
  const panel = $('#bucket-table-panel');
  panel.hidden = !state.showTable;
  if (!state.showTable || !state.donor) return;
  const hourly = RANGES[state.range].unit === 'hour';
  $('#bucket-table-title').textContent = hourly ? 'Hourly totals' : 'Daily totals';
  $('#bucket-table-when').textContent = hourly ? 'Hour' : 'Day';
  const rows = buckets().reverse().map((b) =>
    el('tr', {}, el('td', {}, bucketTitle(b)),
      el('td', { class: 'num' }, b.beforeHistory ? '—' : full(b.score)),
      el('td', { class: 'num' }, b.beforeHistory ? '—' : full(b.wus)),
      el('td', {}, noteFor(b))));
  $('#bucket-table tbody').replaceChildren(...rows);
}

function renderCharts() {
  if (!state.donor || $('#view-donor').hidden) return;
  const bs = buckets();
  const hourly = RANGES[state.range].unit === 'hour';
  const per = hourly ? 'per hour' : 'per day';
  $('#score-title').textContent = `Score ${per}`;
  $('#wus-title').textContent = `Work units ${per}`;
  const sum = (k) => bs.reduce((a, x) => a + x[k], 0);
  $('#score-sum').textContent = `${full(sum('score'))} in range`;
  $('#wus-sum').textContent = `${full(sum('wus'))} in range`;
  $('#tz-name').textContent = currentTz();
  $('#bucket-word').textContent = hourly ? 'hour' : 'day';
  columnChart($('#chart-score'), bs, 'score', 'Score', hourly);
  columnChart($('#chart-wus'), bs, 'wus', 'Work units', hourly);
}

// ---------- column chart ----------
function niceStep(max, ticks) {
  const raw = max / ticks;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
}

// A rectangle with rounded top corners and a square base on the baseline.
function barPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function columnChart(host, bs, key, label, hourly) {
  host.replaceChildren();
  const s = textScale(); // axis text grows with the page text, so do its margins
  const W = Math.max(320, host.clientWidth || 600);
  const H = Math.round(230 + 26 * (s - 1));
  const m = { top: 12, right: 8, bottom: Math.round(26 * s), left: Math.round(52 * s) };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0,
    'aria-label': `${label} ${hourly ? 'per hour' : 'per day'}, ${bs.length} bars. Use the left and right arrow keys to read each bar.` });

  const defs = svg('defs');
  const pat = svg('pattern', { id: 'hatch-' + key, patternUnits: 'userSpaceOnUse', width: 6, height: 6, patternTransform: 'rotate(45)' });
  pat.append(svg('line', { x1: 0, y1: 0, x2: 0, y2: 6, style: 'stroke: var(--series-1); stroke-width: 2' }));
  defs.append(pat); root.append(defs);

  if (!bs.length) {
    const t = svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'empty' });
    t.textContent = 'No collection runs yet.';
    root.append(t); host.append(root); return;
  }
  const max = Math.max(...bs.map((b) => b[key]), 1);
  const step = niceStep(max, 4);
  const yMax = Math.ceil(max / step) * step;
  const y = (v) => m.top + ph - (v / yMax) * ph;

  const grid = svg('g', { class: 'grid' });
  const axis = svg('g', { class: 'axis' });
  for (let v = 0; v <= yMax + step / 2; v += step) {
    if (v > 0) grid.append(svg('line', { x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }));
    const t = svg('text', { x: m.left - 8, y: y(v) + 4 * s, 'text-anchor': 'end' });
    t.textContent = compact(v);
    axis.append(t);
  }
  root.append(grid);

  const n = bs.length;
  const band = pw / n;
  const bw = band >= 6 ? Math.min(24, band * 0.7) : Math.max(1, band - 1);
  const labelEvery = Math.max(1, Math.ceil(((hourly ? 44 : 56) * s) / band));
  const centers = bs.map((_, i) => m.left + (i + 0.5) * band);

  const hover = svg('rect', { y: m.top, height: ph, width: band, class: 'hover-band', visibility: 'hidden' });
  root.append(hover);
  const bars = svg('g');
  bs.forEach((b, i) => {
    const v = b[key];
    if (v > 0) {
      const top = y(v);
      const partial = b.inProgress || b.startsHistory;
      const bar = svg('path', { d: barPath(centers[i] - bw / 2, top, bw, m.top + ph - top), class: partial ? 'bar partial' : 'bar' });
      if (partial) bar.style.fill = `url(#hatch-${key})`;
      bars.append(bar);
    }
    if ((n - 1 - i) % labelEvery === 0) {
      const t = svg('text', { x: centers[i], y: H - 8 * s, 'text-anchor': 'middle' });
      t.textContent = hourly ? fmtHour(b.start) : fmtDayShort(b.start);
      axis.append(t);
    }
  });
  root.append(bars, axis);
  root.append(svg('line', { x1: m.left, x2: W - m.right, y1: m.top + ph, y2: m.top + ph, class: 'baseline' }));
  host.append(root);

  // Hover and keyboard: one handler for the whole plot picks the bar under the pointer.
  let current = -1;
  const select = (i, ev) => {
    current = i;
    hover.setAttribute('x', m.left + i * band);
    hover.setAttribute('visibility', 'visible');
    showTip(ev, bs[i], root, centers[i]);
  };
  const clear = () => { current = -1; hover.setAttribute('visibility', 'hidden'); hideTip(); };
  root.addEventListener('pointermove', (ev) => {
    const r = root.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    if (px < m.left || px > W - m.right) return clear();
    select(Math.min(n - 1, Math.floor((px - m.left) / band)), ev);
  });
  root.addEventListener('pointerleave', clear);
  root.addEventListener('blur', clear);
  root.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      const i = current < 0 ? n - 1 : current + (ev.key === 'ArrowLeft' ? -1 : 1);
      select(Math.max(0, Math.min(n - 1, i)), null);
    } else if (ev.key === 'Escape') clear();
  });
}

function showTip(ev, b, svgEl, cxSvg) {
  const tip = $('#tooltip');
  const note = noteFor(b);
  tip.replaceChildren(
    el('div', { class: 't-date' }, bucketTitle(b)),
    el('div', { class: 't-row' }, el('span', {}, 'Score'), el('strong', {}, b.beforeHistory ? '—' : full(b.score))),
    el('div', { class: 't-row' }, el('span', {}, 'Work units'), el('strong', {}, b.beforeHistory ? '—' : full(b.wus))),
    note ? el('div', { class: 't-note' }, note) : '');
  tip.hidden = false;
  let cx, cy;
  if (ev && ev.clientX != null) { cx = ev.clientX; cy = ev.clientY; }
  else {
    const r = svgEl.getBoundingClientRect();
    cx = r.left + (cxSvg / svgEl.viewBox.baseVal.width) * r.width; cy = r.top + 30;
  }
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = cx + 14, top = cy - th - 10;
  if (left + tw > window.innerWidth - 8) left = cx - tw - 14;
  if (top < 8) top = cy + 16;
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}
function hideTip() { $('#tooltip').hidden = true; }

// ---------- time zone ----------
function validTz(tz) {
  try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return true; } catch (e) { return false; }
}

function fillTzSelect() {
  const sel = $('#tz-select');
  const serverTz = state.donor.timezone;
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const opt = (value, text) => el('option', { value }, text);
  const quick = [opt('', `Default (${serverTz})`)];
  if (browserTz && browserTz !== serverTz) quick.push(opt(browserTz, `This browser (${browserTz})`));
  if (serverTz !== 'UTC') quick.push(opt('UTC', 'UTC'));
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const all = el('optgroup', { label: 'All time zones' }, ...zones.map((z) => opt(z, z.replace(/_/g, ' '))));
  sel.replaceChildren(...quick, ...(zones.length ? [all] : []));
  // An explicit choice that matches a quick option selects that option.
  sel.value = state.tz && state.tz !== serverTz ? state.tz : '';
  if (sel.value !== (state.tz && state.tz !== serverTz ? state.tz : '')) sel.value = '';
}

// ---------- text size & theme ----------
const TEXT_SCALES = [0.85, 1, 1.15, 1.3, 1.5, 1.75];
const root = document.documentElement;

function store(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode */ } }
function stored(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

function textScale() {
  return parseFloat(getComputedStyle(root).getPropertyValue('--text-scale')) || 1;
}

function setTextScale(scale, save) {
  root.style.setProperty('--text-scale', String(scale));
  if (save) store('fah-text-scale', String(scale));
  const i = TEXT_SCALES.indexOf(scale);
  $('#text-smaller').disabled = i <= 0;
  $('#text-larger').disabled = i >= TEXT_SCALES.length - 1;
  $('#text-reset').textContent = Math.round(scale * 100) + '%';
  renderCharts();
}

function stepTextScale(dir) {
  const cur = textScale();
  // Nearest step, so a hand-edited value in storage still steps sensibly.
  let i = TEXT_SCALES.reduce((best, v, k) => (Math.abs(v - cur) < Math.abs(TEXT_SCALES[best] - cur) ? k : best), 0);
  i = Math.min(TEXT_SCALES.length - 1, Math.max(0, i + dir));
  setTextScale(TEXT_SCALES[i], true);
}

function setTheme(theme, save) {
  root.setAttribute('data-theme', theme);
  if (save) store('fah-theme', theme);
  const dark = theme === 'dark';
  const btn = $('#theme-toggle');
  btn.setAttribute('aria-pressed', String(dark));
  btn.querySelector('.theme-label').textContent = 'Dark mode';
  btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
}

$('#text-smaller').addEventListener('click', () => stepTextScale(-1));
$('#text-larger').addEventListener('click', () => stepTextScale(1));
$('#text-reset').addEventListener('click', () => setTextScale(1, true));
$('#theme-toggle').addEventListener('click', () =>
  setTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark', true));

// Follow the OS setting until the viewer picks a theme here.
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
darkQuery.addEventListener('change', (e) => {
  const saved = stored('fah-theme');
  if (saved !== 'light' && saved !== 'dark') setTheme(e.matches ? 'dark' : 'light', false);
});

setTheme(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light', false);
{
  const cur = textScale();
  setTextScale(TEXT_SCALES.includes(cur) ? cur : 1, false);
}

// ---------- controls ----------
{
  const saved = stored('fah-tz');
  if (saved && validTz(saved)) state.tz = saved;
}
$('#tz-select').addEventListener('change', (ev) => {
  const tz = ev.target.value;
  state.tz = tz && validTz(tz) ? tz : null;
  if (state.tz) store('fah-tz', state.tz); else { try { localStorage.removeItem('fah-tz'); } catch (e) { /* ignore */ } }
  renderCharts();
  renderTable();
});
$('#range').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  state.range = b.dataset.range;
  for (const x of $('#range').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  renderCharts();
  renderTable();
});
$('#toggle-table').addEventListener('click', (ev) => {
  state.showTable = !state.showTable;
  ev.target.setAttribute('aria-pressed', String(state.showTable));
  ev.target.textContent = state.showTable ? 'Hide table' : 'Show table';
  renderTable();
});
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderCharts, 120); });

// ---------- load ----------
async function load() {
  const [team, donor] = await Promise.allSettled([getJSON('/api/team'), getJSON('/api/donor')]);
  const errors = [];
  if (team.status === 'fulfilled') { state.team = team.value; renderTeam(team.value); } else errors.push(team.reason.message);
  if (donor.status === 'fulfilled') { state.donor = donor.value; renderDonor(); } else errors.push(donor.reason.message);
  showError(errors.length ? 'Could not load: ' + errors.join('; ') : '');
}

route();
load();
setInterval(load, 10 * 60 * 1000);
