import { analyzeDraws, getBallZone, SUM_BUCKETS, RATIO_KEYS } from './analyzer.js';
import {
  generateRecommendations,
  getFavoredNumbers,
  describeGaugeStrategy
} from './generator.js';
import { createGaugeController } from './gauge.js';

const STORAGE_KEY_SAVED = 'lotto_pattern_studio_saved_v1';
const STORAGE_KEY_SYNCED_DRAWS = 'lotto_pattern_studio_synced_draws_v1';
const DHLOTTERY_API_BASE = 'https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do';
const FALLBACK_SYNC_URL = 'https://raw.githubusercontent.com/smok95/lotto/main/results/all.json';

const state = {
  allDraws: [],
  stats: null,
  rangeOption: 'all',
  masterGauge: 50,
  numberGauge: 50,
  patternGauge: 50,
  isSplit: false,
  gameCount: 5,
  excludePastWinners: true,
  fixedNumbers: new Set(),
  excludedNumbers: new Set(),
  currentRecommendations: [],
  freqSort: 'number',
  savedCombos: [],
  drawSearch: ''
};

let masterCtrl = null;
let numberCtrl = null;
let patternCtrl = null;
let toastTimer = null;

/* ---------- Helpers ---------- */

function $(id) {
  return document.getElementById(id);
}

function ballHTML(num, size = '', extraClass = '') {
  const zone = getBallZone(num);
  const sizeClass = size ? ` lotto-ball--${size}` : '';
  const extra = extraClass ? ` ${extraClass}` : '';
  return `<span class="lotto-ball lotto-ball--z${zone}${sizeClass}${extra}">${num}</span>`;
}

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2400);
}

function loadSavedCombos() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SAVED);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistSavedCombos() {
  try {
    localStorage.setItem(STORAGE_KEY_SAVED, JSON.stringify(state.savedCombos));
  } catch {
    // Ignore storage quota errors
  }
}

function getEffectiveGauges() {
  if (state.isSplit) {
    return { numberGauge: state.numberGauge, patternGauge: state.patternGauge };
  }
  return { numberGauge: state.masterGauge, patternGauge: state.masterGauge };
}

/* ---------- Rendering: Strategy & Live Preview ---------- */

function renderStrategyPreview() {
  if (!state.stats) return;
  const { numberGauge, patternGauge } = getEffectiveGauges();
  const info = describeGaugeStrategy(numberGauge, patternGauge, state.isSplit);

  const zoneNameEl = $('masterZoneName');
  zoneNameEl.textContent = info.modeName;
  zoneNameEl.classList.remove('is-cold', 'is-hot');
  if (info.modeTone === 'cold') zoneNameEl.classList.add('is-cold');
  if (info.modeTone === 'hot') zoneNameEl.classList.add('is-hot');

  $('masterZoneDesc').textContent = info.modeHint;
  $('targetPatternSummary').textContent = info.patternSummary;

  const favored = getFavoredNumbers(state.stats, numberGauge, 7);
  $('favoredBallsPreview').innerHTML = favored
    .map((item) => ballHTML(item.number, 'xs'))
    .join('');

  $('generateBtnMeta').textContent = state.isSplit
    ? `${state.gameCount}게임 · 번호 ${numberGauge}% / 패턴 ${patternGauge}%`
    : `${state.gameCount}게임 · 게이지 ${state.masterGauge}%`;

  // Update favored highlights inside full 45-ball frequency chart
  updateFrequencyChartHighlights();
}

/* ---------- Rendering: Recommended Results ---------- */

function formatBacktestSummary(bt) {
  const parts = [];
  if (bt.hits[1] > 0) parts.push(`1등 ${bt.hits[1]}회`);
  if (bt.hits[2] > 0) parts.push(`2등 ${bt.hits[2]}회`);
  if (bt.hits[3] > 0) parts.push(`3등 ${bt.hits[3]}회`);
  if (bt.hits[4] > 0) parts.push(`4등 ${bt.hits[4]}회`);
  if (bt.hits[5] > 0) parts.push(`5등 ${bt.hits[5]}회`);
  if (parts.length === 0) return `역대 ${state.allDraws.length.toLocaleString()}회 가상 시뮬레이션: 5등 이상 당첨 이력 없음`;
  return `역대 ${state.allDraws.length.toLocaleString()}회 시뮬레이션: ${parts.join(' · ')}`;
}

function renderRecommendations() {
  const listEl = $('recommendedList');
  const { numberGauge, patternGauge } = getEffectiveGauges();

  $('resultsSubtitle').textContent = state.isSplit
    ? `번호 빈도 ${numberGauge}% · 조합 패턴 ${patternGauge}% 기준 추천`
    : `게이지 ${state.masterGauge}% (${state.masterGauge <= 35 ? '희귀 조합 중심' : state.masterGauge >= 65 ? '빈출 패턴 중심' : '균형 조합'}) 기준 추천`;

  if (state.currentRecommendations.length === 0) {
    listEl.innerHTML = `<div class="empty-state">추천 버튼을 눌러 조합을 생성하세요.</div>`;
    return;
  }

  listEl.innerHTML = state.currentRecommendations
    .map((rec, idx) => {
      const scoreTone =
        rec.compositeScore <= 38
          ? 'is-cold'
          : rec.compositeScore >= 62
          ? 'is-hot'
          : '';
      const pairHighlight =
        rec.targetPatternGauge <= 40
          ? `희귀쌍 <strong>${rec.coldestPair.a}+${rec.coldestPair.b}</strong> (${rec.coldestPair.count}회)`
          : `빈출쌍 <strong>${rec.hottestPair.a}+${rec.hottestPair.b}</strong> (${rec.hottestPair.count}회)`;

      return `
        <div class="combo-row" style="animation-delay: ${idx * 45}ms">
          <div class="combo-top">
            <div class="combo-slot">
              <span class="slot-letter">${rec.slot}</span>
              <span class="combo-score-pill ${scoreTone}">빈출지수 ${rec.compositeScore}%</span>
            </div>
            <div class="combo-row-actions">
              <button type="button" class="icon-action-btn" data-action="copy-one" data-index="${idx}">복사</button>
              <button type="button" class="icon-action-btn" data-action="save-one" data-index="${idx}">보관</button>
            </div>
          </div>
          <div class="combo-balls">
            ${rec.numbers.map((n) => ballHTML(n)).join('')}
          </div>
          <div class="combo-metrics">
            <span>합계 <strong>${rec.sum}</strong></span>
            <span>홀:짝 <strong>${rec.oddEvenKey}</strong></span>
            <span>저:고 <strong>${rec.lowHighKey}</strong></span>
            <span>AC <strong>${rec.ac}</strong></span>
            <span>${pairHighlight}</span>
            <span class="backtest-line">${formatBacktestSummary(rec.backtest)}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function runGenerate() {
  if (!state.stats) return;
  const { numberGauge, patternGauge } = getEffectiveGauges();
  try {
    state.currentRecommendations = generateRecommendations(state.stats, {
      numberGauge,
      patternGauge,
      gameCount: state.gameCount,
      fixedNumbers: [...state.fixedNumbers],
      excludedNumbers: [...state.excludedNumbers],
      excludePastWinners: state.excludePastWinners
    });
    renderRecommendations();
  } catch (err) {
    showToast(err.message || '조합을 생성할 수 없습니다.');
  }
}

/* ---------- Rendering: Fixed / Excluded Number Grid ---------- */

function renderFilterGrid() {
  const grid = $('filterBallGrid');
  let html = '';
  for (let n = 1; n <= 45; n++) {
    let cls = 'filter-num-btn';
    let stateLabel = '';
    if (state.fixedNumbers.has(n)) {
      cls += ' is-fixed';
      stateLabel = ' (고정수)';
    } else if (state.excludedNumbers.has(n)) {
      cls += ' is-excluded';
      stateLabel = ' (제외수)';
    }
    html += `<button type="button" class="${cls}" data-ball="${n}" aria-label="${n}번${stateLabel}">${n}</button>`;
  }
  grid.innerHTML = html;

  const totalFilters = state.fixedNumbers.size + state.excludedNumbers.size;
  const badge = $('filterCountBadge');
  badge.textContent = String(totalFilters);
  badge.hidden = totalFilters === 0;
}

/* ---------- Rendering: Historical Analytics Tabs ---------- */

function renderAnalytics() {
  const s = state.stats;
  if (!s) return;

  $('datasetMetaText').textContent = `1회 ~ ${s.lastDrawNo.toLocaleString()}회 (${s.lastDrawDate}) · 총 ${state.allDraws.length.toLocaleString()}회 분석`;
  $('analyticsRangeSummary').textContent = `${s.firstDrawNo.toLocaleString()}회 ~ ${s.lastDrawNo.toLocaleString()}회 (총 ${s.totalDraws.toLocaleString()}회 1등 6개 번호 기준)`;

  // Top 10 Hot & Cold Numbers
  $('hotNumbersList').innerHTML = s.byFreqDesc
    .slice(0, 10)
    .map(
      (item, idx) => `
      <div class="rank-item">
        <div class="rank-left">
          <span class="rank-pos">${idx + 1}</span>
          ${ballHTML(item.number, 'sm')}
        </div>
        <div>
          <span class="rank-count">${item.count}회</span>
          <span class="rank-pct">${item.rate.toFixed(1)}%</span>
        </div>
      </div>`
    )
    .join('');

  $('coldNumbersList').innerHTML = s.byFreqAsc
    .slice(0, 10)
    .map(
      (item, idx) => `
      <div class="rank-item">
        <div class="rank-left">
          <span class="rank-pos">${idx + 1}</span>
          ${ballHTML(item.number, 'sm')}
        </div>
        <div>
          <span class="rank-count">${item.count}회</span>
          <span class="rank-pct">${item.rate.toFixed(1)}%</span>
        </div>
      </div>`
    )
    .join('');

  renderFrequencyChart();

  // Co-occurring Pairs (Hot 12 vs Cold 12)
  $('hotPairsList').innerHTML = s.hotPairs
    .slice(0, 12)
    .map(
      (p) => `
      <button type="button" class="pair-chip" data-pair-a="${p.a}" data-pair-b="${p.b}" title="클릭해 ${p.a}, ${p.b} 고정수로 추가">
        <span class="pair-balls">${ballHTML(p.a, 'sm')}<span class="pair-plus">+</span>${ballHTML(p.b, 'sm')}</span>
        <span class="pair-count">${p.count}회</span>
      </button>`
    )
    .join('');

  $('coldPairsList').innerHTML = s.coldPairs
    .slice(0, 12)
    .map(
      (p) => `
      <button type="button" class="pair-chip" data-pair-a="${p.a}" data-pair-b="${p.b}" title="클릭해 ${p.a}, ${p.b} 고정수로 추가">
        <span class="pair-balls">${ballHTML(p.a, 'sm')}<span class="pair-plus">+</span>${ballHTML(p.b, 'sm')}</span>
        <span class="pair-count">${p.count}회</span>
      </button>`
    )
    .join('');

  // Structural Pattern Distributions
  $('avgSumStat').textContent = s.avgSum.toFixed(1);
  renderDistBars('oddEvenDist', RATIO_KEYS.map((k) => ({ label: k, count: s.oddEvenCounts[k] || 0 })), s.totalDraws);
  renderDistBars('lowHighDist', RATIO_KEYS.map((k) => ({ label: k, count: s.lowHighCounts[k] || 0 })), s.totalDraws);
  renderDistBars('sumRangeDist', SUM_BUCKETS.map((k) => ({ label: k, count: s.sumBucketCounts[k] || 0 })), s.totalDraws);

  const acRows = [10, 9, 8, 7, 6, 5, 4, 3, 2]
    .filter((v) => (s.acCounts[v] || 0) > 0)
    .map((v) => ({ label: `AC ${v}`, count: s.acCounts[v] || 0 }));
  renderDistBars('acValueDist', acRows, s.totalDraws);

  renderSavedCombos();
  renderRecentDraws();
}

function renderFrequencyChart() {
  const s = state.stats;
  if (!s) return;

  let list = [...s.numberStats];
  if (state.freqSort === 'freq-desc') list = [...s.byFreqDesc];
  else if (state.freqSort === 'freq-asc') list = [...s.byFreqAsc];

  const maxCount = Math.max(1, s.maxFreq);
  const minFloor = Math.max(0, s.minFreq * 0.65);
  const denom = Math.max(1, maxCount - minFloor);

  $('fullFrequencyChart').innerHTML = list
    .map((item) => {
      const hPct = Math.max(14, Math.round(((item.count - minFloor) / denom) * 100));
      return `
        <div class="freq-col" data-freq-num="${item.number}" title="${item.number}번: ${item.count}회 출현 (${item.rate.toFixed(1)}%, 미출현 ${item.absence}회)">
          <span class="freq-val">${item.count}</span>
          <div class="freq-bar-track">
            <div class="freq-bar-fill" style="height: ${hPct}%"></div>
          </div>
          ${ballHTML(item.number, 'xs')}
        </div>
      `;
    })
    .join('');

  updateFrequencyChartHighlights();
}

function updateFrequencyChartHighlights() {
  if (!state.stats) return;
  const { numberGauge } = getEffectiveGauges();
  const favoredSet = new Set(getFavoredNumbers(state.stats, numberGauge, 12).map((x) => x.number));
  const toneClass =
    numberGauge <= 38
      ? 'is-favored-cold'
      : numberGauge >= 62
      ? 'is-favored-hot'
      : 'is-favored-mid';

  document.querySelectorAll('#fullFrequencyChart .freq-col').forEach((el) => {
    const n = Number(el.dataset.freqNum);
    const isFav = favoredSet.has(n);
    el.classList.toggle('is-favored', isFav);
    el.classList.remove('is-favored-cold', 'is-favored-hot', 'is-favored-mid');
    if (isFav) el.classList.add(toneClass);
  });
}

function renderDistBars(containerId, rows, totalDraws) {
  const maxCount = Math.max(1, ...rows.map((r) => r.count));
  const sortedCounts = [...rows].map((r) => r.count).sort((a, b) => b - a);
  const topThreshold = sortedCounts[Math.min(2, sortedCounts.length - 1)] || maxCount;
  const rareThreshold = sortedCounts[Math.max(0, sortedCounts.length - 2)] || 0;

  $(containerId).innerHTML = rows
    .map((r) => {
      const pct = totalDraws > 0 ? (r.count / totalDraws) * 100 : 0;
      const barWidth = Math.max(2, Math.round((r.count / maxCount) * 100));
      const cls =
        r.count >= topThreshold && r.count > 0
          ? 'is-top'
          : r.count <= rareThreshold
          ? 'is-rare'
          : '';
      return `
        <div class="dist-row ${cls}">
          <span class="dist-label">${r.label}</span>
          <div class="dist-track"><div class="dist-fill" style="width: ${barWidth}%"></div></div>
          <span class="dist-stat">${r.count}회 (${pct.toFixed(1)}%)</span>
        </div>
      `;
    })
    .join('');
}

function renderSavedCombos() {
  const container = $('savedCombosList');
  if (state.savedCombos.length === 0) {
    container.innerHTML = `<div class="empty-state">보관된 조합이 없습니다. 추천 결과에서 '보관'을 눌러 저장해보세요.</div>`;
    return;
  }

  container.innerHTML = state.savedCombos
    .map(
      (item, idx) => `
      <div class="saved-item">
        <div class="draw-balls">${item.numbers.map((n) => ballHTML(n, 'sm')).join('')}</div>
        <div class="combo-row-actions">
          <span class="draw-date">게이지 ${item.gaugeLabel}</span>
          <button type="button" class="icon-action-btn" data-saved-copy="${idx}">복사</button>
          <button type="button" class="icon-action-btn" data-saved-del="${idx}">삭제</button>
        </div>
      </div>`
    )
    .join('');
}

function renderRecentDraws() {
  const container = $('recentDrawsList');
  const query = state.drawSearch.trim();
  let list = [...state.allDraws].reverse();
  if (query) {
    list = list.filter((d) => String(d[0]).includes(query) || d[1].includes(query));
  }
  const sliced = list.slice(0, 30);

  if (sliced.length === 0) {
    container.innerHTML = `<div class="empty-state">검색된 회차가 없습니다.</div>`;
    return;
  }

  container.innerHTML = sliced
    .map(
      (d) => `
      <div class="draw-item">
        <div class="draw-meta">
          <span class="draw-no">${d[0]}회</span>
          <span class="draw-date">${d[1]}</span>
        </div>
        <div class="draw-balls">
          ${[d[2], d[3], d[4], d[5], d[6], d[7]].map((n) => ballHTML(n, 'sm')).join('')}
          <span class="bonus-plus">+</span>
          ${ballHTML(d[8], 'sm', 'lotto-ball--bonus')}
        </div>
      </div>`
    )
    .join('');
}

/* ---------- Data Loading & Live Sync ---------- */

function parseDhLotteryItem(d) {
  if (!d) return null;
  const drawNo = Number(d.ltEpsd);
  const ymd = String(d.ltRflYmd || '');
  const dateStr =
    ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : ymd;
  const nums = [
    Number(d.tm1WnNo),
    Number(d.tm2WnNo),
    Number(d.tm3WnNo),
    Number(d.tm4WnNo),
    Number(d.tm5WnNo),
    Number(d.tm6WnNo)
  ].sort((a, b) => a - b);
  const bonus = Number(d.bnsWnNo);
  if (!drawNo || nums.some((n) => !Number.isInteger(n) || n < 1 || n > 45) || !bonus) {
    return null;
  }
  return [drawNo, dateStr, ...nums, bonus];
}

function mergeDraws(baseDraws, extraDraws) {
  const byNo = new Map();
  for (const row of baseDraws) byNo.set(row[0], row);
  for (const row of extraDraws) {
    if (Array.isArray(row) && row.length === 9 && row[0] > 0) {
      byNo.set(row[0], row);
    }
  }
  return [...byNo.values()].sort((a, b) => a[0] - b[0]);
}

function loadCachedSyncedDraws() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SYNCED_DRAWS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistSyncedDraws(extraDraws) {
  try {
    localStorage.setItem(STORAGE_KEY_SYNCED_DRAWS, JSON.stringify(extraDraws));
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Plain GET without custom headers or cache-control directives avoids CORS preflight issues
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromDhLottery(prevLatest) {
  const ts = Date.now();
  const latestPayload = await fetchJsonWithTimeout(`${DHLOTTERY_API_BASE}?_ts=${ts}`, 8000);
  const latestList = latestPayload?.data?.list;
  if (!Array.isArray(latestList) || latestList.length === 0) {
    throw new Error('동행복권 API 응답 형식 오류');
  }

  const latestRow = parseDhLotteryItem(latestList[0]);
  if (!latestRow) throw new Error('동행복권 최신 회차 파싱 실패');

  const latestNo = latestRow[0];
  if (latestNo <= prevLatest) {
    return {
      source: '동행복권 공식 API',
      latestNo,
      latestDate: latestRow[1],
      newRows: []
    };
  }

  const newRows = [latestRow];
  const gap = latestNo - prevLatest;

  if (gap > 1 && gap <= 25) {
    for (let r = prevLatest + 1; r < latestNo; r++) {
      try {
        const p = await fetchJsonWithTimeout(
          `${DHLOTTERY_API_BASE}?srchLtEpsd=${r}&_ts=${ts}`,
          7000
        );
        const row = parseDhLotteryItem(p?.data?.list?.[0]);
        if (row) newRows.push(row);
      } catch {
        // Continue remaining rounds even if one round times out
      }
    }
  } else if (gap > 25) {
    const allPayload = await fetchJsonWithTimeout(
      `${DHLOTTERY_API_BASE}?srchLtEpsd=all&_ts=${ts}`,
      18000
    );
    const allList = allPayload?.data?.list || [];
    for (const item of allList) {
      const row = parseDhLotteryItem(item);
      if (row && row[0] > prevLatest) newRows.push(row);
    }
  }

  return {
    source: '동행복권 공식 API',
    latestNo,
    latestDate: latestRow[1],
    newRows
  };
}

async function fetchFromFallbackMirror(prevLatest) {
  const remote = await fetchJsonWithTimeout(FALLBACK_SYNC_URL, 9000);
  if (!Array.isArray(remote) || remote.length === 0) {
    throw new Error('백업 데이터 형식 오류');
  }
  const normalized = remote
    .map((d) => {
      const nums = [...d.numbers].sort((a, b) => a - b);
      return [Number(d.draw_no), String(d.date).slice(0, 10), ...nums, Number(d.bonus_no)];
    })
    .sort((a, b) => a[0] - b[0]);

  const latestRow = normalized[normalized.length - 1];
  const newRows = normalized.filter((row) => row[0] > prevLatest);
  return {
    source: 'GitHub 미러',
    latestNo: latestRow[0],
    latestDate: latestRow[1],
    newRows
  };
}

let bundledMaxDrawNo = 0;

async function loadBundledData() {
  const res = await fetch('./data/lotto-draws.json');
  if (!res.ok) throw new Error('로또 데이터 파일을 불러올 수 없습니다.');
  const json = await res.json();
  bundledMaxDrawNo = json.draws.length > 0 ? json.draws[json.draws.length - 1][0] : 0;
  const cachedExtras = loadCachedSyncedDraws().filter((row) => row[0] > bundledMaxDrawNo);
  state.allDraws = mergeDraws(json.draws, cachedExtras);
  recomputeAndRender(true);
}

let syncResetTimer = null;

async function syncLatestDraws() {
  const btn = $('syncLatestBtn');
  const label = $('syncBtnLabel');
  clearTimeout(syncResetTimer);
  btn.classList.remove('is-done');
  btn.classList.add('is-loading');
  btn.disabled = true;
  label.textContent = '동기화 중…';

  const prevLatest = state.allDraws.length > 0 ? state.allDraws[state.allDraws.length - 1][0] : 0;

  try {
    let result;
    try {
      result = await fetchFromDhLottery(prevLatest);
    } catch {
      result = await fetchFromFallbackMirror(prevLatest);
    }

    if (result.newRows.length > 0) {
      state.allDraws = mergeDraws(state.allDraws, result.newRows);
      const extras = state.allDraws.filter((row) => row[0] > bundledMaxDrawNo);
      persistSyncedDraws(extras);
      recomputeAndRender(true);
      const newest = state.allDraws[state.allDraws.length - 1];
      showToast(
        `${result.source} · ${newest[0].toLocaleString()}회(${newest[1]})까지 +${result.newRows.length}회 업데이트 완료`
      );
      label.textContent = `✓ ${newest[0]}회 반영`;
    } else {
      const current = state.allDraws[state.allDraws.length - 1];
      showToast(
        `${result.source} 확인 완료 · 최신 ${current[0].toLocaleString()}회 (${current[1]})`
      );
      label.textContent = '✓ 최신 완료';
    }

    btn.classList.add('is-done');
    syncResetTimer = setTimeout(() => {
      btn.classList.remove('is-done');
      label.textContent = '최신 동기화';
    }, 2400);
  } catch {
    showToast(`동기화 서버에 연결할 수 없습니다. 내장 데이터(${prevLatest}회)로 분석합니다.`);
    label.textContent = '최신 동기화';
  } finally {
    btn.classList.remove('is-loading');
    btn.disabled = false;
  }
}

function recomputeAndRender(regenerate = false) {
  state.stats = analyzeDraws(state.allDraws, state.rangeOption);
  renderStrategyPreview();
  renderAnalytics();
  if (regenerate) {
    runGenerate();
  }
}

/* ---------- Event Binding ---------- */

function setupGauges() {
  masterCtrl = createGaugeController({
    trackEl: $('masterGaugeTrack'),
    fillEl: $('masterGaugeFill'),
    thumbEl: $('masterGaugeThumb'),
    inputEl: $('masterGaugeInput'),
    stepButtons: [
      $('masterDec5Btn'),
      $('masterDec1Btn'),
      $('masterInc1Btn'),
      $('masterInc5Btn')
    ],
    presetButtons: [
      $('preset0Btn'),
      $('preset25Btn'),
      $('preset50Btn'),
      $('preset75Btn'),
      $('preset100Btn')
    ],
    initialValue: 50,
    onChange: (val) => {
      state.masterGauge = val;
      if (!state.isSplit) {
        state.numberGauge = val;
        state.patternGauge = val;
        numberCtrl?.setValue(val, { emit: false, syncInput: true });
        patternCtrl?.setValue(val, { emit: false, syncInput: true });
      }
      renderStrategyPreview();
    }
  });

  numberCtrl = createGaugeController({
    trackEl: $('numberGaugeTrack'),
    fillEl: $('numberGaugeFill'),
    thumbEl: $('numberGaugeThumb'),
    inputEl: $('numberGaugeInput'),
    stepButtons: [$('numDecBtn'), $('numIncBtn')],
    initialValue: 50,
    onChange: (val) => {
      state.numberGauge = val;
      if (state.isSplit) {
        const avg = Math.round((state.numberGauge + state.patternGauge) / 2);
        state.masterGauge = avg;
        masterCtrl.setValue(avg, { emit: false, syncInput: true });
      }
      renderStrategyPreview();
    }
  });

  patternCtrl = createGaugeController({
    trackEl: $('patternGaugeTrack'),
    fillEl: $('patternGaugeFill'),
    thumbEl: $('patternGaugeThumb'),
    inputEl: $('patternGaugeInput'),
    stepButtons: [$('patDecBtn'), $('patIncBtn')],
    initialValue: 50,
    onChange: (val) => {
      state.patternGauge = val;
      if (state.isSplit) {
        const avg = Math.round((state.numberGauge + state.patternGauge) / 2);
        state.masterGauge = avg;
        masterCtrl.setValue(avg, { emit: false, syncInput: true });
      }
      renderStrategyPreview();
    }
  });
}

function bindEvents() {
  // Range selector
  document.querySelectorAll('.range-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.range-btn').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.rangeOption = btn.dataset.range;
      recomputeAndRender(true);
    });
  });

  $('syncLatestBtn').addEventListener('click', syncLatestDraws);

  // Split toggle
  $('splitGaugeToggle').addEventListener('change', (e) => {
    state.isSplit = e.target.checked;
    $('subGaugesWrap').hidden = !state.isSplit;
    if (!state.isSplit) {
      state.numberGauge = state.masterGauge;
      state.patternGauge = state.masterGauge;
      numberCtrl.setValue(state.masterGauge, { emit: false, syncInput: true });
      patternCtrl.setValue(state.masterGauge, { emit: false, syncInput: true });
    }
    renderStrategyPreview();
  });

  // Game count
  document.querySelectorAll('.count-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.count-btn').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.gameCount = Number(btn.dataset.count);
      renderStrategyPreview();
      runGenerate();
    });
  });

  $('excludePastWinnersToggle').addEventListener('change', (e) => {
    state.excludePastWinners = e.target.checked;
  });

  // Fixed / excluded drawer
  $('filterDrawerBtn').addEventListener('click', () => {
    const drawer = $('numberFilterDrawer');
    const willOpen = drawer.hidden;
    drawer.hidden = !willOpen;
    $('filterDrawerBtn').setAttribute('aria-expanded', String(willOpen));
  });

  $('resetFilterBtn').addEventListener('click', () => {
    state.fixedNumbers.clear();
    state.excludedNumbers.clear();
    renderFilterGrid();
    showToast('고정수·제외수를 초기화했습니다.');
  });

  $('filterBallGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ball]');
    if (!btn) return;
    const n = Number(btn.dataset.ball);
    if (state.fixedNumbers.has(n)) {
      state.fixedNumbers.delete(n);
      state.excludedNumbers.add(n);
    } else if (state.excludedNumbers.has(n)) {
      state.excludedNumbers.delete(n);
    } else {
      if (state.fixedNumbers.size >= 5) {
        state.excludedNumbers.add(n);
        showToast('고정수는 최대 5개까지 선택할 수 있어 제외수로 설정했습니다.');
      } else {
        state.fixedNumbers.add(n);
      }
    }
    renderFilterGrid();
  });

  // Generate CTA
  $('generateBtn').addEventListener('click', runGenerate);

  // Copy & Save individual or all
  $('recommendedList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const idx = Number(btn.dataset.index);
    const rec = state.currentRecommendations[idx];
    if (!rec) return;

    if (btn.dataset.action === 'copy-one') {
      const text = `[${rec.slot}] ${rec.numbers.join(', ')}`;
      navigator.clipboard?.writeText(text).then(() => showToast(`${text} 복사 완료`));
    } else if (btn.dataset.action === 'save-one') {
      saveComboItem(rec);
    }
  });

  $('copyAllBtn').addEventListener('click', () => {
    if (state.currentRecommendations.length === 0) return;
    const text = state.currentRecommendations
      .map((r) => `[${r.slot}] ${r.numbers.join(', ')} (빈출지수 ${r.compositeScore}%)`)
      .join('\n');
    navigator.clipboard?.writeText(text).then(() => showToast('추천 조합 전체를 복사했습니다.'));
  });

  $('saveAllBtn').addEventListener('click', () => {
    if (state.currentRecommendations.length === 0) return;
    state.currentRecommendations.forEach((rec) => saveComboItem(rec, true));
    persistSavedCombos();
    renderSavedCombos();
    showToast(`${state.currentRecommendations.length}개 조합을 보관함에 저장했습니다.`);
  });

  // Analytics tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === target;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.tab-panel').forEach((panel) => {
        const match = panel.id === `tab${target.charAt(0).toUpperCase()}${target.slice(1)}Panel`;
        panel.hidden = !match;
        panel.classList.toggle('is-active', match);
      });
    });
  });

  // Frequency chart sort
  document.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sort-btn').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      state.freqSort = btn.dataset.sort;
      renderFrequencyChart();
    });
  });

  // Clicking a pair pins those two numbers as fixed numbers
  ['hotPairsList', 'coldPairsList'].forEach((id) => {
    $(id).addEventListener('click', (e) => {
      const chip = e.target.closest('.pair-chip');
      if (!chip) return;
      const a = Number(chip.dataset.pairA);
      const b = Number(chip.dataset.pairB);
      state.excludedNumbers.delete(a);
      state.excludedNumbers.delete(b);
      if (state.fixedNumbers.size > 3) {
        state.fixedNumbers.clear();
      }
      state.fixedNumbers.add(a);
      state.fixedNumbers.add(b);
      renderFilterGrid();
      $('numberFilterDrawer').hidden = false;
      $('filterDrawerBtn').setAttribute('aria-expanded', 'true');
      runGenerate();
      showToast(`${a}, ${b} 조합을 고정수로 반영해 추천했습니다.`);
    });
  });

  // Saved list actions
  $('savedCombosList').addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-saved-copy]');
    if (copyBtn) {
      const item = state.savedCombos[Number(copyBtn.dataset.savedCopy)];
      if (item) {
        navigator.clipboard?.writeText(item.numbers.join(', ')).then(() => showToast('조합을 복사했습니다.'));
      }
      return;
    }
    const delBtn = e.target.closest('[data-saved-del]');
    if (delBtn) {
      state.savedCombos.splice(Number(delBtn.dataset.savedDel), 1);
      persistSavedCombos();
      renderSavedCombos();
    }
  });

  $('clearSavedBtn').addEventListener('click', () => {
    state.savedCombos = [];
    persistSavedCombos();
    renderSavedCombos();
    showToast('보관함을 비웠습니다.');
  });

  $('drawSearchInput').addEventListener('input', (e) => {
    state.drawSearch = e.target.value;
    renderRecentDraws();
  });
}

function saveComboItem(rec, silent = false) {
  const key = rec.numbers.join(',');
  if (state.savedCombos.some((item) => item.numbers.join(',') === key)) {
    if (!silent) showToast('이미 보관함에 저장된 조합입니다.');
    return;
  }
  const gaugeLabel =
    rec.targetNumberGauge === rec.targetPatternGauge
      ? `${rec.targetNumberGauge}%`
      : `${rec.targetNumberGauge}/${rec.targetPatternGauge}%`;
  state.savedCombos.unshift({
    numbers: rec.numbers,
    gaugeLabel,
    createdAt: new Date().toISOString()
  });
  if (state.savedCombos.length > 50) state.savedCombos.pop();
  if (!silent) {
    persistSavedCombos();
    renderSavedCombos();
    showToast('보관함에 저장했습니다.');
  }
}

/* ---------- Bootstrap ---------- */

async function init() {
  state.savedCombos = loadSavedCombos();
  renderFilterGrid();
  setupGauges();
  bindEvents();

  try {
    await loadBundledData();
  } catch (err) {
    $('datasetMetaText').textContent = '데이터 로딩 오류';
    showToast(err.message);
  }
}

init();
