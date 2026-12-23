/**
 * Gauge-driven Lotto 6/45 combination generator.
 * - numberGauge (0..100): 0 = strongly favors least-drawn numbers, 50 = balanced, 100 = strongly favors most-drawn numbers
 * - patternGauge (0..100): 0 = targets rarest historical 1st-prize pairs & structural patterns, 100 = targets top frequent pairs & 1st-prize patterns
 */

import { evaluateCombination, backtestCombination } from './analyzer.js';

/**
 * Computes normalized selection weights for numbers 1..45 at a given numberGauge (0..100).
 */
export function computeNumberWeights(stats, numberGauge) {
  // Map 0..100 to [-1, +1]
  const bias = (numberGauge - 50) / 50;
  // Smooth nonlinear steepness so 0% and 100% clearly concentrate on coldest / hottest numbers
  const sharpness = Math.pow(Math.abs(bias), 1.2) * 7.2;
  const weights = new Array(46).fill(0);

  for (let n = 1; n <= 45; n++) {
    const norm = stats.numberNorm[n]; // 0 = coldest, 1 = hottest
    const centered = norm - 0.5; // [-0.5, +0.5]
    const exponent = bias >= 0 ? sharpness * centered : sharpness * -centered;
    weights[n] = Math.exp(exponent);
  }
  return weights;
}

/**
 * Returns the top N favored numbers under the current numberGauge for live UI preview.
 */
export function getFavoredNumbers(stats, numberGauge, limit = 8) {
  const weights = computeNumberWeights(stats, numberGauge);
  const items = [];
  for (let n = 1; n <= 45; n++) {
    items.push({ number: n, weight: weights[n], count: stats.freq[n] });
  }
  if (Math.abs(numberGauge - 50) <= 6) {
    // Near 50% balanced, show a representative mix of median-frequency numbers
    items.sort(
      (a, b) =>
        Math.abs(stats.numberNorm[a.number] - 0.5) - Math.abs(stats.numberNorm[b.number] - 0.5) ||
        a.number - b.number
    );
  } else {
    items.sort((a, b) => b.weight - a.weight || a.number - b.number);
  }
  return items.slice(0, limit);
}

/**
 * Weighted sampling without replacement from available pool.
 */
function sampleWeightedNumbers(pool, weights, count) {
  const remaining = [...pool];
  const chosen = [];

  for (let k = 0; k < count; k++) {
    let totalW = 0;
    for (let i = 0; i < remaining.length; i++) {
      totalW += weights[remaining[i]];
    }
    let r = Math.random() * totalW;
    let pickedIdx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      r -= weights[remaining[i]];
      if (r <= 0) {
        pickedIdx = i;
        break;
      }
    }
    chosen.push(remaining[pickedIdx]);
    remaining.splice(pickedIdx, 1);
  }
  return chosen;
}

/**
 * Generates `gameCount` distinct combinations matching the user's gauge values and constraints.
 */
export function generateRecommendations(stats, options) {
  const {
    numberGauge = 50,
    patternGauge = 50,
    gameCount = 5,
    fixedNumbers = [],
    excludedNumbers = [],
    excludePastWinners = true
  } = options;

  const fixed = [...new Set(fixedNumbers)].filter((n) => n >= 1 && n <= 45).slice(0, 5);
  const excludedSet = new Set(excludedNumbers.filter((n) => !fixed.includes(n)));

  const pool = [];
  for (let n = 1; n <= 45; n++) {
    if (!fixed.includes(n) && !excludedSet.has(n)) {
      pool.push(n);
    }
  }

  const needed = 6 - fixed.length;
  if (pool.length < needed) {
    throw new Error('선택 가능한 번호가 부족합니다. 제외수를 줄여주세요.');
  }

  const baseWeights = computeNumberWeights(stats, numberGauge);
  const results = [];
  const generatedKeys = new Set();
  const usedNumberCounts = new Array(46).fill(0);

  // Target scores spanning full realistic spectrum
  const targetNumScore = 6 + (numberGauge / 100) * 88;
  const targetPatScore = 8 + (patternGauge / 100) * 84;

  const isExtremePattern = patternGauge <= 25 || patternGauge >= 75;
  const candidatesPerGame = isExtremePattern ? 420 : 200;

  for (let g = 0; g < gameCount; g++) {
    let bestCandidates = [];

    // Light diversity dampening across games so 5 games stay distinct
    const repeatDecay = numberGauge <= 15 || numberGauge >= 85 ? 0.84 : 0.76;
    const gameWeights = baseWeights.map((w, n) => {
      if (n === 0) return 0;
      const repeatFactor = Math.pow(repeatDecay, usedNumberCounts[n]);
      return w * repeatFactor;
    });

    for (let c = 0; c < candidatesPerGame; c++) {
      // Mix pure weighted sampling with broader exploration to reach rare/hot structural patterns
      const explore = isExtremePattern && c % 4 === 0;
      const weightsToUse = explore
        ? gameWeights.map((w, idx) => (idx === 0 ? 0 : Math.pow(w, 0.6)))
        : gameWeights;

      const sampled = sampleWeightedNumbers(pool, weightsToUse, needed);
      const combo = [...fixed, ...sampled].sort((a, b) => a - b);
      const key = combo.join(',');

      if (generatedKeys.has(key)) continue;
      if (excludePastWinners && stats.exactWinnerSet.has(key)) continue;

      const evalData = evaluateCombination(combo, stats);

      const numError = Math.abs(evalData.numberFreqScore - targetNumScore);
      const patError = Math.abs(evalData.patternFreqScore - targetPatScore);

      let tailBonus = 0;
      if (patternGauge >= 85) tailBonus -= evalData.patternFreqScore * 0.35;
      if (patternGauge <= 15) tailBonus += evalData.patternFreqScore * 0.45;
      if (numberGauge >= 85) tailBonus -= evalData.numberFreqScore * 0.3;
      if (numberGauge <= 15) tailBonus += evalData.numberFreqScore * 0.35;

      const loss = numError * 0.9 + patError * 1.35 + tailBonus + Math.random() * 3.2;

      bestCandidates.push({ key, evalData, loss });
    }

    if (bestCandidates.length === 0) {
      // Fallback if constraints were extremely tight
      const fallback = [...fixed, ...sampleWeightedNumbers(pool, gameWeights, needed)].sort((a, b) => a - b);
      const evalData = evaluateCombination(fallback, stats);
      bestCandidates.push({ key: fallback.join(','), evalData, loss: 0 });
    }

    bestCandidates.sort((a, b) => a.loss - b.loss);
    // Pick among top 5 to preserve freshness when clicking "추천받기" repeatedly at the same gauge
    const pickIndex = Math.floor(Math.random() * Math.min(5, bestCandidates.length));
    const chosen = bestCandidates[pickIndex];

    generatedKeys.add(chosen.key);
    chosen.evalData.numbers.forEach((n) => {
      usedNumberCounts[n]++;
    });

    const backtest = backtestCombination(chosen.evalData.numbers, stats.allDraws);
    results.push({
      slot: String.fromCharCode(65 + g),
      ...chosen.evalData,
      backtest,
      targetNumberGauge: numberGauge,
      targetPatternGauge: patternGauge
    });
  }

  return results;
}

/**
 * Returns human-readable Korean strategy summary for the active gauge settings.
 */
export function describeGaugeStrategy(numberGauge, patternGauge, isSplit) {
  const avg = Math.round((numberGauge + patternGauge) / 2);

  let modeName = '황금 균형 조합';
  let modeTone = 'mid';
  let modeHint = '희귀 번호와 빈출 패턴을 균형 있게 배합합니다.';

  if (avg <= 18) {
    modeName = '극희귀 역발상 조합';
    modeTone = 'cold';
    modeHint = '역대 최소 출현 번호와 가장 드문 동반·구조 패턴을 집중 탐색합니다.';
  } else if (avg <= 38) {
    modeName = '희귀 중심 조합';
    modeTone = 'cold';
    modeHint = '출현 빈도가 낮았던 번호와 비주류 동반 조합 비중을 높입니다.';
  } else if (avg >= 82) {
    modeName = '최다 빈출 · 1등 정석 패턴';
    modeTone = 'hot';
    modeHint = '역대 최다 출현 번호·동반쌍과 1등 최빈 구조(합계·홀짝·AC)를 집중 반영합니다.';
  } else if (avg >= 62) {
    modeName = '빈출 중심 조합';
    modeTone = 'hot';
    modeHint = '자주 등장한 번호와 1등 출현 비율이 높은 패턴 위주로 추천합니다.';
  }

  let patternSummary;
  if (patternGauge <= 20) {
    patternSummary = '희귀 동반쌍 강조 · 극단 합계/비대칭 홀짝 · 저AC 비정형 허용';
  } else if (patternGauge <= 40) {
    patternSummary = '낮은 동반 빈도 우선 · 비주류 합계·홀짝(5:1/1:5 등) 혼합';
  } else if (patternGauge <= 60) {
    patternSummary = '표준 동반쌍 · 합계 100~175 · 홀짝/고저 자연 분포';
  } else if (patternGauge <= 80) {
    patternSummary = '빈출 동반쌍 선호 · 합계 115~165 · 홀짝 3:3/4:2/2:4 중심';
  } else {
    patternSummary = '최다 동반쌍 집중 · 합계 121~160 · 홀짝 3:3·AC 7~10 정석 패턴';
  }

  if (isSplit && Math.abs(numberGauge - patternGauge) >= 25) {
    modeHint = `번호 빈도 ${numberGauge}% + 조합 패턴 ${patternGauge}% 분리 적용 중`;
  }

  return { modeName, modeTone, modeHint, patternSummary };
}
