import { openStorage } from './db.js';
import { Store, QUICK_SETS, toCSV, parseBackup, MAX_AMOUNT, BACKUP_FREQUENCIES } from './store.js';
import { totals, trend, buckets, heatmapDays, sumByDay } from './stats.js';
import { heatmap, trendChart, compareChart, esc } from './charts.js';
import {
  DAY_NAMES, MONTH_SHORT, dayKey, formatDay, formatTime, toLocalInput, fromLocalInput, formatBucket, startOfDay, startOf, addDays,
} from './dates.js';

export const APP_VERSION = '0.3.5';

let store;
const $ = (sel, root = document) => root.querySelector(sel);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const ui = {
  heatAct: null, trendAct: null, trendGran: 'day', cmpA: null, cmpB: null, cmpGran: 'week',
  historyLimit: 100, historyFor: null,
};

// ---------- Boot ----------
async function main() {
  const storage = await openStorage();
  store = new Store(storage);
  await store.load();
  store.subscribe(render);
  window.addEventListener('hashchange', () => { hideTip(); closeSheet(); render(); window.scrollTo(0, 0); });
  let lastDay = dayKey(new Date());
  const refreshIfNewDay = () => { const k = dayKey(new Date()); if (k !== lastDay) { lastDay = k; render(); } };
  setInterval(refreshIfNewDay, 30_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfNewDay(); });
  let rw = window.innerWidth;
  window.addEventListener('resize', () => { if (Math.abs(window.innerWidth - rw) > 20) { rw = window.innerWidth; if (route().name === 'analysis') render(); } });
  if (storage.kind !== 'indexeddb') {
    $('#banner').textContent = storage.kind === 'memory'
      ? 'This browser is not letting the app save data. Entries will be lost when you close it.'
      : 'Saving with limited browser storage. Export a backup now and then.';
    $('#banner').hidden = false;
  }
  render();
  registerServiceWorker();
  navigator.storage?.persist?.().catch(() => {});
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  // When a new version takes over an already-open page, reload once so the
  // page and its scripts are from the same release.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
}

/** Clear cached app files (not your data) and reload. Recovery if startup fails. */
async function resetAppCache() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = (await globalThis.caches?.keys?.()) || [];
    await Promise.all(keys.map((k) => caches.delete(k)));
  } finally {
    location.reload();
  }
}

// ---------- Routing ----------
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'activity' && parts[1]) return { name: 'activity', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'analysis') return { name: 'analysis' };
  if (parts[0] === 'settings') return { name: 'settings' };
  return { name: 'home' };
}

function render() {
  const r = route();
  const view = $('#view');
  const back = $('#back');
  const before = new Map([...document.querySelectorAll('[data-today]')].map((el) => [el.dataset.today, el.dataset.value]));
  let title = 'Today';
  let subtitle = '';
  back.hidden = true;
  if (r.name === 'activity') {
    const a = store.activity(r.id);
    if (!a) { location.hash = '#/'; return; }
    title = a.name;
    subtitle = a.archived ? 'Archived' : '';
    back.hidden = false;
    view.innerHTML = activityView(a);
    countUp(before);
  } else if (r.name === 'analysis') {
    title = 'Analysis';
    view.innerHTML = analysisView();
    drawCharts();
  } else if (r.name === 'settings') {
    title = 'Settings';
    view.innerHTML = settingsView();
  } else {
    view.innerHTML = homeView();
    countUp(before);
  }
  $('#title').textContent = title;
  $('#subtitle').textContent = subtitle;
  $('#subtitle').hidden = !subtitle;
  document.body.dataset.view = r.name;
  document.title = `${title} · Rep Counter`;
  const tab = r.name === 'activity' ? 'home' : r.name;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
}


/** Animate today's numbers from their previous value after a change. */
function countUp(before) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('[data-today]').forEach((el) => {
    const from = Number(before.get(el.dataset.today));
    const to = Number(el.dataset.value);
    if (!Number.isFinite(from) || from === to) return;
    const t0 = performance.now();
    const dur = 450;
    el.classList.add('bump');
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (to - from) * e);
      if (k < 1) requestAnimationFrame(tick); else el.classList.remove('bump');
    };
    requestAnimationFrame(tick);
  });
}

/** Seven small bars for the current week, today highlighted. */
function weekStrip(a) {
  const ws = store.settings.weekStart;
  const now = new Date();
  const todayKey = dayKey(now);
  const start = startOf('week', now, ws);
  const byDay = sumByDay(store.entriesFor(a.id));
  const days = [...Array(7)].map((_, i) => {
    const d = addDays(start, i);
    const k = dayKey(d);
    return { d, v: byDay.get(k) || 0, today: k === todayKey, future: d > now };
  });
  const max = Math.max(1, ...days.map((x) => x.v));
  return `<div class="week-strip" role="img" aria-label="This week by day">${days.map((x) => `
    <div class="wd${x.today ? ' is-today' : ''}${x.future ? ' future' : ''}">
      <span class="wtrack"><span class="wbar s${a.color}" style="height:${x.v ? Math.max(12, Math.round((x.v / max) * 100)) : 0}%"></span></span>
      <span class="wl">${DAY_NAMES[x.d.getDay()][0]}</span>
    </div>`).join('')}</div>`;
}

// ---------- Views ----------
function totalsBlock(a, big = true) {
  const t = totals(store.entriesFor(a.id), new Date(), store.settings.weekStart);
  return `
    ${big ? `<div class="hero"><div class="today"><span class="big" data-today="${esc(a.id)}" data-value="${t.today}">${fmt(t.today)}</span><span class="today-label">today</span></div>${weekStrip(a)}</div>` : ''}
    <dl class="periods">
      ${big ? '' : `<div><dt>Today</dt><dd>${fmt(t.today)}</dd></div>`}
      <div><dt>Week</dt><dd>${fmt(t.week)}</dd></div>
      <div><dt>Month</dt><dd>${fmt(t.month)}</dd></div>
      <div><dt>Year</dt><dd>${fmt(t.year)}</dd></div>
      <div><dt>All time</dt><dd>${fmt(t.all)}</dd></div>
    </dl>`;
}

/** Whole days between two dates, by local calendar day. */
const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86_400_000);

function lastBackupText(now = new Date()) {
  const last = store.backup.lastBackupAt;
  if (!last) return 'Never';
  return `${formatDay(last, now)}, ${formatTime(last)}`;
}

function backupBanner() {
  if (!store.backupDue()) return '';
  const last = store.backup.lastBackupAt;
  const n = last ? daysBetween(last, new Date()) : 0;
  const msg = !last ? 'You haven’t backed up yet.'
    : n <= 1 ? 'Your last backup was yesterday.'
    : `Your last backup was ${fmt(n)} days ago.`;
  return `
    <aside class="card backup-nudge" aria-label="Backup reminder">
      <div class="bn-text"><b>Time to back up</b><span>${msg} Save a copy to Files or iCloud Drive.</span></div>
      <div class="bn-btns">
        <button class="btn small" data-action="backup-later">Later</button>
        <button class="btn small primary" data-action="export-json">Back up now</button>
      </div>
    </aside>`;
}

function homeView() {
  const acts = store.activeActivities();
  if (!acts.length) {
    return `${backupBanner()}<div class="empty card"><p>No activities yet.</p><a class="btn primary" href="#/settings">Add an activity</a></div>`;
  }
  return backupBanner() + acts.map((a) => `
    <article class="card activity-card tint-s${a.color}">
      <a class="card-head" href="#/activity/${encodeURIComponent(a.id)}">
        <span class="dot s${a.color}"></span><h2>${esc(a.name)}</h2><span class="history-link">History <span aria-hidden="true">›</span></span>
      </a>
      ${totalsBlock(a)}
      <div class="quick">
        ${QUICK_SETS[a.quickSet].map((n) => `<button class="qbtn s${a.color}" data-action="quick" data-id="${esc(a.id)}" data-n="${n}" aria-label="Add ${n} ${esc(a.name)}">${n}</button>`).join('')}
        <button class="qbtn custom" data-action="custom" data-id="${esc(a.id)}">Custom</button>
      </div>
    </article>`).join('');
}

function activityView(a) {
  if (ui.historyFor !== a.id) { ui.historyFor = a.id; ui.historyLimit = 100; }
  const entries = store.entriesFor(a.id).sort((x, y) => y.timestamp.localeCompare(x.timestamp));
  const shown = entries.slice(0, ui.historyLimit);
  const groups = new Map();
  for (const e of shown) {
    const k = dayKey(e.timestamp);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const dayTotals = new Map();
  for (const e of entries) { const k = dayKey(e.timestamp); dayTotals.set(k, (dayTotals.get(k) || 0) + e.amount); }
  const now = new Date();
  let hist = '';
  for (const [k, list] of groups) {
    hist += `<li class="day-head"><span>${formatDay(list[0].timestamp, now)}</span><span>${fmt(dayTotals.get(k))}</span></li>`;
    for (const e of list) {
      hist += `<li><button class="entry-row" data-action="edit-entry" data-entry="${esc(e.id)}">
        <span class="muted">${formatTime(e.timestamp)}</span><span class="amt">+${fmt(e.amount)}</span><span class="chev" aria-hidden="true">›</span>
      </button></li>`;
    }
  }
  return `
    <article class="card activity-card tint-s${a.color}">
      ${a.archived ? '<p class="note">This activity is archived. Restore it in Settings to log new reps.</p>' : ''}
      ${totalsBlock(a)}
      ${a.archived ? '' : `<button class="btn primary wide" data-action="add-entry" data-id="${esc(a.id)}">Add entry</button>`}
    </article>
    <article class="card">
      <h3>History</h3>
      ${entries.length ? `<ul class="history">${hist}</ul>` : '<p class="muted">No entries yet.</p>'}
      ${entries.length > shown.length ? `<button class="btn wide" data-action="more-history">Show older entries</button>` : ''}
    </article>`;
}

function chips(key, selected, list) {
  return `<div class="chips" role="radiogroup">${list.map((a) => `
    <button role="radio" aria-checked="${a.id === selected}" class="chip ${a.id === selected ? 'on' : ''}" data-action="pick" data-key="${key}" data-val="${esc(a.id)}">
      <span class="dot s${a.color}"></span>${esc(a.name)}</button>`).join('')}</div>`;
}

function segmented(key, selected, options) {
  return `<div class="seg" role="radiogroup">${options.map(([v, label]) => `
    <button role="radio" aria-checked="${v === selected}" class="${v === selected ? 'on' : ''}" data-action="pick" data-key="${key}" data-val="${v}">${label}</button>`).join('')}</div>`;
}

const TREND = {
  day: { count: 90, window: 7, label: 'per day', avg: '7-day average', range: 'last 90 days' },
  week: { count: 26, window: 4, label: 'per week', avg: '4-week average', range: 'last 26 weeks' },
  month: { count: 12, window: 3, label: 'per month', avg: '3-month average', range: 'last 12 months' },
};
const CMP = {
  week: { count: 12, range: 'last 12 weeks' },
  month: { count: 12, range: 'last 12 months' },
};

function analysisView() {
  const acts = store.activities.filter((a) => !a.archived || store.entriesFor(a.id).length);
  if (!acts.length) return '<div class="card empty"><p>Add an activity to see analysis.</p></div>';
  const ids = acts.map((a) => a.id);
  if (!ids.includes(ui.heatAct)) ui.heatAct = ids[0];
  if (!ids.includes(ui.trendAct)) ui.trendAct = ids[0];
  if (!ids.includes(ui.cmpA)) ui.cmpA = ids[0];
  if (!ids.includes(ui.cmpB) || ui.cmpB === ui.cmpA) ui.cmpB = ids.find((x) => x !== ui.cmpA) || null;
  const tr = TREND[ui.trendGran];
  const trendAct = store.activity(ui.trendAct);
  const opt = (sel) => acts.map((a) => `<option value="${esc(a.id)}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  return `
    <article class="card">
      <h3>Calendar</h3>
      <p class="sub">Reps per day over the last year. Tap a day for its total.</p>
      ${chips('heatAct', ui.heatAct, acts)}
      <div class="heat-scroll" id="heat"></div>
      <div class="heat-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<span class="sw heat l${l}"></span>`).join('')}<span>More</span><span class="muted" id="heat-max"></span></div>
    </article>
    <article class="card">
      <h3>Trend</h3>
      <p class="sub">Reps ${tr.label}, ${tr.range}, with a ${tr.avg}.</p>
      ${chips('trendAct', ui.trendAct, acts)}
      ${segmented('trendGran', ui.trendGran, [['day', 'Day'], ['week', 'Week'], ['month', 'Month']])}
      <div class="legend">
        <span><i class="key-bar s${trendAct.color}"></i>Reps ${tr.label}</span>
        <span><i class="key-line"></i>${tr.avg}</span>
      </div>
      <div class="chart" id="trend"></div>
      <div class="summary" id="trend-summary"></div>
      <details><summary>Show as table</summary><div id="trend-table"></div></details>
    </article>
    <article class="card">
      <h3>Compare</h3>
      <p class="sub">Two activities side by side, ${CMP[ui.cmpGran].range}.</p>
      ${acts.length < 2 ? '<p class="muted">Add a second activity to compare.</p>' : `
      <div class="vs">
        <select data-action="pick-select" data-key="cmpA" aria-label="First activity">${opt(ui.cmpA)}</select>
        <span class="muted">vs</span>
        <select data-action="pick-select" data-key="cmpB" aria-label="Second activity">${opt(ui.cmpB)}</select>
      </div>
      ${segmented('cmpGran', ui.cmpGran, [['week', 'Week'], ['month', 'Month']])}
      <div class="legend" id="cmp-legend"></div>
      <div class="chart" id="cmp"></div>
      <div class="summary" id="cmp-summary"></div>
      <details><summary>Show as table</summary><div id="cmp-table"></div></details>`}
    </article>`;
}

function drawCharts() {
  const ws = store.settings.weekStart;
  const now = new Date();
  // Heatmap
  const days = heatmapDays(store.entriesFor(ui.heatAct), 53, now, ws);
  const hm = heatmap(days, { weekStart: ws });
  const heatEl = $('#heat');
  heatEl.innerHTML = hm.svg;
  heatEl.scrollLeft = heatEl.scrollWidth;
  $('#heat-max').textContent = hm.max ? `Busiest day: ${fmt(hm.max)}` : 'No reps yet';

  // Trend
  const tr = TREND[ui.trendGran];
  const trendEl = $('#trend');
  const width = Math.max(260, trendEl.clientWidth);
  const act = store.activity(ui.trendAct);
  const pts = trend(store.entriesFor(ui.trendAct), ui.trendGran, tr.count, tr.window, now, ws);
  trendEl.innerHTML = trendChart(pts, { width, gran: ui.trendGran, color: act.color, avgLabel: tr.avg });
  const total = pts.reduce((s, p) => s + p.value, 0);
  const best = pts.reduce((b, p) => (p.value > b.value ? p : b), pts[0]);
  $('#trend-summary').innerHTML = `
    <div><span class="muted">Total</span><b>${fmt(total)}</b></div>
    <div><span class="muted">Average ${tr.label}</span><b>${fmt(total / pts.length)}</b></div>
    <div><span class="muted">Best</span><b>${best.value ? fmt(best.value) : '–'}</b></div>`;
  $('#trend-table').innerHTML = table(['Period', 'Reps', tr.avg],
    pts.slice().reverse().map((p) => [formatBucket(ui.trendGran, p.start, ws), fmt(p.value), fmt(p.avg)]));

  // Compare
  const cmpEl = $('#cmp');
  if (cmpEl && ui.cmpB) {
    const c = CMP[ui.cmpGran];
    const series = [ui.cmpA, ui.cmpB].map((id) => {
      const a = store.activity(id);
      const b = buckets(store.entriesFor(id), ui.cmpGran, c.count, now, ws);
      return { name: a.name, color: a.color, values: b.map((x) => x.value), starts: b.map((x) => x.start) };
    });
    const starts = series[0].starts;
    cmpEl.innerHTML = compareChart(series, starts, { width: Math.max(260, cmpEl.clientWidth), gran: ui.cmpGran });
    $('#cmp-legend').innerHTML = series.map((s) => `<span><i class="key-bar s${s.color}"></i>${esc(s.name)}</span>`).join('');
    $('#cmp-summary').innerHTML = series.map((s) => {
      const t = s.values.reduce((x, y) => x + y, 0);
      return `<div><span class="muted">${esc(s.name)} total</span><b>${fmt(t)}</b></div>`;
    }).join('');
    $('#cmp-table').innerHTML = table(['Period', ...series.map((s) => s.name)],
      starts.map((s, i) => [formatBucket(ui.cmpGran, s, ws), ...series.map((se) => fmt(se.values[i]))]).reverse());
  }
}

function table(head, rows) {
  return `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function settingsView() {
  const active = store.activeActivities();
  const archived = store.archivedActivities();
  const setName = { '1-5': '1–5', '5-25': '5–25', '10-50': '10–50' };
  return `
    <article class="card">
      <h3>Activities</h3>
      <ul class="list">
        ${active.map((a, i) => `
          <li class="act-row">
            <button class="act-name" data-action="edit-activity" data-id="${esc(a.id)}">
              <span class="dot s${a.color}"></span><span>${esc(a.name)}</span><span class="muted small">Buttons ${setName[a.quickSet]}</span>
            </button>
            <button class="icon-btn" data-action="move" data-id="${esc(a.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(a.name)} up">↑</button>
            <button class="icon-btn" data-action="move" data-id="${esc(a.id)}" data-dir="1" ${i === active.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(a.name)} down">↓</button>
            <button class="icon-btn danger" data-action="remove-activity" data-id="${esc(a.id)}" aria-label="Remove ${esc(a.name)}">✕</button>
          </li>`).join('') || '<li class="muted">No active activities.</li>'}
      </ul>
      <button class="btn primary wide" data-action="new-activity">Add activity</button>
    </article>
    ${archived.length ? `
    <article class="card">
      <h3>Archived</h3>
      <p class="sub">Hidden from Today. History is kept.</p>
      <ul class="list">
        ${archived.map((a) => `
          <li class="act-row">
            <a class="act-name" href="#/activity/${encodeURIComponent(a.id)}"><span class="dot s${a.color}"></span><span>${esc(a.name)}</span></a>
            <button class="btn small" data-action="restore-activity" data-id="${esc(a.id)}">Restore</button>
            <button class="btn small danger" data-action="delete-activity" data-id="${esc(a.id)}">Delete</button>
          </li>`).join('')}
      </ul>
    </article>` : ''}
    <article class="card">
      <h3>Preferences</h3>
      <label class="field row">
        <span>Week starts on</span>
        <select data-action="week-start">
          ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<option value="${d}" ${store.settings.weekStart === d ? 'selected' : ''}>${DAY_NAMES[d]}</option>`).join('')}
        </select>
      </label>
    </article>
    <article class="card">
      <h3>Backup</h3>
      <label class="field row">
        <span>Backup reminder</span>
        <input type="checkbox" role="switch" class="switch" data-action="backup-on" ${store.backup.on ? 'checked' : ''}>
      </label>
      ${store.backup.on ? `
      <label class="field row">
        <span>Remind me</span>
        <select data-action="backup-frequency">
          ${BACKUP_FREQUENCIES.map((f) => `<option value="${f}" ${store.backup.frequency === f ? 'selected' : ''}>${f[0].toUpperCase() + f.slice(1)}</option>`).join('')}
        </select>
      </label>` : ''}
      <div class="field row"><span>Last backed up</span><span class="muted">${esc(lastBackupText())}</span></div>
      <button class="btn primary wide" data-action="export-json">Back up now</button>
    </article>
    <article class="card">
      <h3>Your data</h3>
      <p class="sub">Everything is stored only on this device. Export a backup now and then, and before deleting the app.</p>
      <div class="btn-col">
        <button class="btn" data-action="export-csv">Export CSV (for spreadsheets)</button>
        <label class="btn">Restore from backup…<input type="file" accept=".json,application/json" data-action="import" hidden></label>
      </div>
      <p class="muted small">${fmt(store.entries.length)} entries · ${store.activities.length} activities · version ${APP_VERSION}</p>
    </article>`;
}

// ---------- Sheets (bottom dialogs) ----------
let sheetActions = null;
function openSheet(html, actions) {
  sheetActions = actions;
  $('#sheet').innerHTML = html;
  $('#sheet-wrap').hidden = false;
  requestAnimationFrame(() => $('#sheet-wrap').classList.add('open'));
}
function closeSheet() {
  sheetActions = null;
  const w = $('#sheet-wrap');
  w.classList.remove('open');
  w.hidden = true;
  $('#sheet').innerHTML = '';
}
function sheetError(msg) { const el = $('#sheet .error'); if (el) el.textContent = msg; }

function entrySheet({ activityId, entry, title }) {
  const a = store.activity(activityId);
  const when = entry ? new Date(entry.timestamp) : new Date();
  openSheet(`
    <form data-form="entry">
      <h3>${esc(title)}</h3>
      <label class="field"><span>Reps</span>
        <input name="amount" type="number" inputmode="numeric" pattern="[0-9]*" min="1" max="${MAX_AMOUNT}" step="1" value="${entry ? entry.amount : ''}" placeholder="0" required></label>
      <label class="field"><span>Date and time</span>
        <input name="when" type="datetime-local" value="${toLocalInput(when)}" required></label>
      <p class="error" role="alert"></p>
      <div class="sheet-btns">
        ${entry ? '<button type="button" class="btn danger" data-action="sheet:delete">Delete</button>' : ''}
        <button type="button" class="btn" data-action="sheet:cancel">Cancel</button>
        <button type="submit" class="btn primary">${entry ? 'Save' : 'Add'}</button>
      </div>
    </form>`, {
    async submit(form) {
      const amount = Number(form.amount.value);
      const ts = fromLocalInput(form.when.value);
      if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) return sheetError(`Enter a whole number from 1 to ${fmt(MAX_AMOUNT)}.`);
      if (!ts) return sheetError('Choose a date and time.');
      if (entry) {
        const before = { amount: entry.amount, timestamp: entry.timestamp };
        await store.updateEntry(entry.id, { amount, timestamp: ts });
        closeSheet();
        toast('Entry updated', () => store.updateEntry(entry.id, before));
      } else {
        const e = await store.addEntry(activityId, amount, ts);
        closeSheet();
        const past = dayKey(ts) !== dayKey(new Date()) ? ` on ${formatDay(ts)}` : '';
        toast(`+${fmt(amount)} ${a.name}${past}`, () => store.deleteEntry(e.id));
      }
    },
    async delete() {
      const removed = await store.deleteEntry(entry.id);
      closeSheet();
      toast(`Deleted ${fmt(removed.amount)} ${a.name}`, () => store.restoreEntry(removed));
    },
  });
  if (!entry) $('#sheet input[name=amount]').focus();
}

function activitySheet(a) {
  const cur = a?.quickSet || '5-25';
  openSheet(`
    <form data-form="activity">
      <h3>${a ? 'Edit activity' : 'New activity'}</h3>
      <label class="field"><span>Name</span><input name="name" maxlength="40" value="${esc(a?.name || '')}" placeholder="e.g. Pull-ups" required autocomplete="off"></label>
      <fieldset class="field"><legend>Quick buttons</legend>
        ${Object.entries(QUICK_SETS).map(([k, v]) => `
          <label class="radio"><input type="radio" name="quickSet" value="${k}" ${k === cur ? 'checked' : ''}> ${v.join(', ')}, Custom</label>`).join('')}
      </fieldset>
      <p class="error" role="alert"></p>
      <div class="sheet-btns">
        <button type="button" class="btn" data-action="sheet:cancel">Cancel</button>
        <button type="submit" class="btn primary">${a ? 'Save' : 'Add'}</button>
      </div>
    </form>`, {
    async submit(form) {
      const name = form.name.value.trim();
      if (!name) return sheetError('Enter a name.');
      const quickSet = form.quickSet.value;
      if (a) await store.updateActivity(a.id, { name, quickSet });
      else await store.addActivity(name, quickSet);
      closeSheet();
    },
  });
  if (!a) $('#sheet input[name=name]').focus();
}

function removeSheet(a) {
  const n = store.entriesFor(a.id).length;
  openSheet(`
    <h3>Remove ${esc(a.name)}?</h3>
    <p class="sub">Archive hides it from Today and keeps its history; you can restore it later. Delete removes it and its ${fmt(n)} ${n === 1 ? 'entry' : 'entries'} for good.</p>
    <div class="btn-col">
      <button class="btn primary" data-action="sheet:archive">Archive (keep history)</button>
      <button class="btn danger" data-action="sheet:delete">Delete permanently…</button>
      <button class="btn" data-action="sheet:cancel">Cancel</button>
    </div>`, {
    async archive() {
      await store.archiveActivity(a.id);
      closeSheet();
      toast(`Archived ${a.name}`, () => store.restoreActivity(a.id));
    },
    delete() { confirmDeleteSheet(a); },
  });
}

function confirmDeleteSheet(a) {
  const n = store.entriesFor(a.id).length;
  openSheet(`
    <h3>Delete ${esc(a.name)} for good?</h3>
    <p class="sub">This removes the activity and all ${fmt(n)} of its ${n === 1 ? 'entry' : 'entries'}. It cannot be undone. Consider exporting a backup first.</p>
    <div class="btn-col">
      <button class="btn danger" data-action="sheet:confirm">Delete ${esc(a.name)} and its entries</button>
      <button class="btn" data-action="sheet:cancel">Cancel</button>
    </div>`, {
    async confirm() {
      await store.deleteActivity(a.id);
      closeSheet();
      if (route().name === 'activity') location.hash = '#/settings';
      toast(`Deleted ${a.name}`);
    },
  });
}

function restoreSheet(backup, raw) {
  openSheet(`
    <h3>Restore this backup?</h3>
    <p class="sub">The backup has ${fmt(backup.activities.length)} activities and ${fmt(backup.entries.length)} entries.
    It will <b>replace</b> what is on this device now (${fmt(store.activities.length)} activities, ${fmt(store.entries.length)} entries).</p>
    <div class="btn-col">
      <button class="btn primary" data-action="sheet:confirm">Replace with backup</button>
      <button class="btn" data-action="sheet:cancel">Cancel</button>
    </div>`, {
    async confirm() {
      await store.restoreBackup(raw);
      closeSheet();
      toast('Backup restored');
    },
  });
}

// ---------- Toast with undo ----------
let toastTimer = null;
let toastUndo = null;
function toast(msg, undo) {
  const el = $('#toast');
  toastUndo = undo || null;
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button data-action="undo">Undo</button>' : ''}`;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 6000 : 2500);
}
function hideToast() { $('#toast').classList.remove('show'); toastUndo = null; }

// ---------- Tooltips on charts ----------
function showTip(target, ev) {
  const tip = $('#tip');
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  document.querySelectorAll('.hot').forEach((x) => x.classList.remove('hot'));
  target.classList.add('hot');
  const r = target.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = (ev && ev.clientX) || r.left + r.width / 2;
  x = Math.min(window.innerWidth - tw / 2 - 8, Math.max(tw / 2 + 8, x));
  const y = Math.max(8, r.top - th - 8);
  tip.style.left = `${x - tw / 2}px`;
  tip.style.top = `${(r.top - th - 8 < 8 ? r.bottom + 8 : y) + window.scrollY}px`;
}
function hideTip() {
  $('#tip').hidden = true;
  document.querySelectorAll('.hot').forEach((x) => x.classList.remove('hot'));
}

// ---------- Files ----------
async function saveFile(name, type, text) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: name }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
const stamp = () => dayKey(new Date());

// ---------- Events ----------
const actions = {
  quick(el) {
    const a = store.activity(el.dataset.id);
    const n = Number(el.dataset.n);
    store.addEntry(a.id, n).then((e) => {
      toast(`+${n} ${a.name}`, () => store.deleteEntry(e.id));
    });
  },
  custom(el) { const a = store.activity(el.dataset.id); entrySheet({ activityId: a.id, title: `Add ${a.name}` }); },
  'add-entry'(el) { const a = store.activity(el.dataset.id); entrySheet({ activityId: a.id, title: `Add ${a.name}` }); },
  'edit-entry'(el) {
    const e = store.entries.find((x) => x.id === el.dataset.entry);
    if (e) entrySheet({ activityId: e.activityId, entry: e, title: 'Edit entry' });
  },
  'more-history'() { ui.historyLimit += 200; render(); },
  pick(el) { ui[el.dataset.key] = el.dataset.val; hideTip(); render(); },
  'new-activity'() { activitySheet(null); },
  'edit-activity'(el) { activitySheet(store.activity(el.dataset.id)); },
  move(el) { store.moveActivity(el.dataset.id, Number(el.dataset.dir)); },
  'remove-activity'(el) { removeSheet(store.activity(el.dataset.id)); },
  'restore-activity'(el) { const a = store.activity(el.dataset.id); store.restoreActivity(a.id).then(() => toast(`Restored ${a.name}`)); },
  'delete-activity'(el) { confirmDeleteSheet(store.activity(el.dataset.id)); },
  'export-csv'() { saveFile(`rep-counter-${stamp()}.csv`, 'text/csv', toCSV(store)); },
  async 'export-json'() {
    const ok = await saveFile(`rep-counter-backup-${stamp()}.json`, 'application/json', JSON.stringify(store.toBackup(), null, 2));
    // iOS can't tell us the file was saved, so any backup not cancelled counts.
    if (ok) { await store.markBackedUp(); toast('Backup saved'); }
  },
  'backup-later'() { store.snoozeBackupReminder(); },
  undo() { const fn = toastUndo; hideToast(); fn?.(); },
  'reset-cache'() { resetAppCache(); },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
  const name = el.dataset.action;
  if (name.startsWith('sheet:')) {
    const key = name.slice(6);
    if (key === 'cancel') return closeSheet();
    sheetActions?.[key]?.(el);
    return;
  }
  actions[name]?.(el, ev);
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.action === 'week-start') store.setSetting('weekStart', Number(el.value));
  if (el.dataset.action === 'backup-on') store.setBackup({ on: el.checked });
  if (el.dataset.action === 'backup-frequency') store.setBackup({ frequency: el.value });
  if (el.dataset.action === 'pick-select') { ui[el.dataset.key] = el.value; render(); }
  if (el.dataset.action === 'import' && el.files[0]) {
    const text = await el.files[0].text();
    el.value = '';
    try { restoreSheet(parseBackup(text), text); } catch (e) { toast(e.message); }
  }
});

document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try { await sheetActions?.submit?.(ev.target); } catch (e) { sheetError(e.message); }
});

document.addEventListener('pointerdown', (ev) => {
  const t = ev.target.closest?.('[data-tip]');
  if (t) showTip(t, ev); else hideTip();
});
document.addEventListener('pointermove', (ev) => {
  if (ev.pointerType !== 'mouse' && !ev.buttons) return;
  const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-tip]');
  if (t) showTip(t, ev); else if (ev.pointerType === 'mouse') hideTip();
});

$('#sheet-wrap').addEventListener('click', (ev) => { if (ev.target.id === 'sheet-wrap') closeSheet(); });
$('#back').addEventListener('click', () => { if (history.length > 1) history.back(); else location.hash = '#/'; });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeSheet(); });

main().catch((e) => {
  console.error(e);
  $('#view').innerHTML = `<div class="card error-card">
    <p>Something went wrong starting the app.</p>
    <pre>${esc(e.message)}</pre>
    <p class="muted small">Your entries are safe. Refreshing the app files usually fixes this.</p>
    <button class="btn primary wide" data-action="reset-cache">Refresh app files</button>
  </div>`;
});

// Exposed for tests and debugging
window.__app = { get store() { return store; }, startOfDay };
