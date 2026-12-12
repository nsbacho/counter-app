// Hand-built SVG charts (no library, so the app works fully offline).
// Each mark or column carries data-tip text; app.js shows it on tap.
import { DAY_NAMES, MONTH_SHORT, formatBucket, dayKey } from './dates.js';
import { heatLevel, niceMax } from './stats.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const fmt1 = (n) => (Math.round(n * 10) / 10).toLocaleString('en-US');

/** Calendar heatmap: one column per week, one row per weekday. */
export function heatmap(days, { weekStart = 1, unit = 'reps' } = {}) {
  const cell = 13, gap = 3, left = 30, top = 18;
  const pitch = cell + gap;
  const max = days.reduce((m, d) => Math.max(m, d.value), 0);
  const cols = Math.ceil(days.length / 7);
  const width = left + cols * pitch;
  const height = top + 7 * pitch;
  let out = `<svg class="heatmap" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Calendar heatmap of daily ${esc(unit)}">`;
  for (let r = 0; r < 7; r += 2) {
    const name = DAY_NAMES[(weekStart + r) % 7].slice(0, 3);
    out += `<text class="axis-label" x="0" y="${top + r * pitch + cell - 2}">${name}</text>`;
  }
  days.forEach((d, i) => {
    const c = Math.floor(i / 7), r = i % 7;
    const x = left + c * pitch, y = top + r * pitch;
    // Label the column where a month begins (and the first column if there is room)
    if (d.date.getDate() === 1 || (i === 0 && d.date.getDate() <= 14)) {
      out += `<text class="axis-label" x="${left + c * pitch}" y="11">${MONTH_SHORT[d.date.getMonth()]}</text>`;
    }
    const lvl = heatLevel(d.value, max);
    const tip = `${d.value ? fmt(d.value) : 'No'} ${unit}\n${formatBucket('day', d.date)}`;
    out += `<rect class="heat l${lvl}" data-tip="${esc(tip)}" data-day="${dayKey(d.date)}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3"/>`;
  });
  return { svg: out + '</svg>', max };
}

function xLabelIndexes(n, gran, starts) {
  const idx = [];
  if (gran === 'day') {
    starts.forEach((s, i) => { if (s.getDate() === 1) idx.push(i); });
    if (idx.length < 2) return [0, Math.floor(n / 2), n - 1];
    return idx;
  }
  if (gran === 'month') {
    const every = n > 8 ? 2 : 1;
    for (let i = n - 1; i >= 0; i -= every) idx.push(i);
    return idx.reverse();
  }
  const every = Math.ceil(n / 5);
  for (let i = n - 1; i >= 0; i -= every) idx.push(i);
  return idx.reverse();
}

function xLabel(gran, d) {
  if (gran === 'month') return MONTH_SHORT[d.getMonth()];
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
}

function frame(width, height, max, pad) {
  let out = '';
  for (const v of [0, max / 2, max]) {
    const y = pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
    out += `<line class="${v === 0 ? 'baseline' : 'grid'}" x1="${pad.left}" x2="${width - pad.right}" y1="${y}" y2="${y}"/>`;
    out += `<text class="axis-label tick" x="${pad.left - 6}" y="${y + 3.5}" text-anchor="end">${fmt(v)}</text>`;
  }
  return out;
}

/** Rounded-top bar path anchored to the baseline. */
function bar(x, y, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Bars per period plus a moving-average line.
 * points: [{start, value, avg}]
 */
export function trendChart(points, { width, height = 210, gran, color, unit = 'reps', avgLabel }) {
  const pad = { top: 10, right: 8, bottom: 24, left: 40 };
  const max = niceMax(Math.max(...points.map((p) => Math.max(p.value, p.avg)), 1));
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const band = plotW / points.length;
  const bw = Math.max(1, Math.min(28, band - 2));
  const yOf = (v) => pad.top + (1 - v / max) * plotH;
  let out = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Trend of ${esc(unit)} by ${gran} with ${esc(avgLabel)}">`;
  out += frame(width, height, max, pad);
  points.forEach((p, i) => {
    const x = pad.left + i * band + (band - bw) / 2;
    out += `<path class="bar s${color}" d="${bar(x, yOf(p.value), bw, plotH + pad.top - yOf(p.value), 4)}"/>`;
  });
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${(pad.left + (i + 0.5) * band).toFixed(1)},${yOf(p.avg).toFixed(1)}`).join('');
  out += `<path class="avg-line" d="${line}"/>`;
  for (const i of xLabelIndexes(points.length, gran, points.map((p) => p.start))) {
    out += `<text class="axis-label" x="${pad.left + (i + 0.5) * band}" y="${height - 6}" text-anchor="middle">${xLabel(gran, points[i].start)}</text>`;
  }
  points.forEach((p, i) => {
    const tip = `${fmt(p.value)} ${unit}\n${fmt1(p.avg)} ${avgLabel}\n${formatBucket(gran, p.start)}`;
    out += `<rect class="hit" data-tip="${esc(tip)}" x="${pad.left + i * band}" y="${pad.top}" width="${band}" height="${plotH}"/>`;
  });
  return out + '</svg>';
}

/**
 * Grouped bars comparing several series over the same periods.
 * series: [{name, color, values}], starts: [Date]
 */
export function compareChart(series, starts, { width, height = 210, gran, unit = 'reps' }) {
  const pad = { top: 10, right: 8, bottom: 24, left: 40 };
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const band = plotW / starts.length;
  const inner = Math.max(2, band - 4);
  const bw = Math.max(1, Math.min(16, (inner - 2 * (series.length - 1)) / series.length));
  const groupW = bw * series.length + 2 * (series.length - 1);
  const yOf = (v) => pad.top + (1 - v / max) * plotH;
  let out = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Comparison of ${esc(unit)} by ${gran}">`;
  out += frame(width, height, max, pad);
  starts.forEach((s, i) => {
    const x0 = pad.left + i * band + (band - groupW) / 2;
    series.forEach((se, k) => {
      const v = se.values[i];
      out += `<path class="bar s${se.color}" d="${bar(x0 + k * (bw + 2), yOf(v), bw, plotH + pad.top - yOf(v), 4)}"/>`;
    });
  });
  for (const i of xLabelIndexes(starts.length, gran, starts)) {
    out += `<text class="axis-label" x="${pad.left + (i + 0.5) * band}" y="${height - 6}" text-anchor="middle">${xLabel(gran, starts[i])}</text>`;
  }
  starts.forEach((s, i) => {
    const tip = series.map((se) => `${fmt(se.values[i])} ${se.name}`).join('\n') + `\n${formatBucket(gran, s)}`;
    out += `<rect class="hit" data-tip="${esc(tip)}" x="${pad.left + i * band}" y="${pad.top}" width="${band}" height="${plotH}"/>`;
  });
  return out + '</svg>';
}
