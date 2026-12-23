/**
 * Historical Lotto 6/45 1st-prize statistical analysis engine.
 * Compact draw record format: [drawNo, 'YYYY-MM-DD', n1, n2, n3, n4, n5, n6, bonus]
 */

export function getBallZone(n) {
  if (n <= 10) return 1;
  if (n <= 20) return 2;
  if (n <= 30) return 3;
  if (n <= 40) return 4;
  return 5;
}

export function pairKey(a, b) {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export function computeAC(sortedNums) {
  const diffs = new Set();
  for (let i = 0; i < sortedNums.length; i++) {
    for (let j = i + 1; j < sortedNums.length; j++) {
      diffs.add(sortedNums[j] - sortedNums[i]);
    }
  }
  return diffs.size - 5;
}

export function computeConsecutivePairs(sortedNums) {
  let count = 0;
  for (let i = 0; i < sortedNums.length - 1; i++) {
    if (sortedNums[i + 1] - sortedNums[i] === 1) count++;
  }
  return count;
}

export function sumBucketLabel(sum) {
  if (sum <= 80) return '~80';
  if (sum <= 100) return '81~100';
  if (sum <= 120) return '101~120';
  if (sum <= 140) return '121~140';
  if (sum <= 160) return '141~160';
  if (sum <= 180) return '161~180';
  if (sum <= 200) return '181~200';
  return '201+';
}

export const SUM_BUCKETS = [
  '~80',
  '81~100',
  '101~120',
  '121~140',
  '141~160',
  '161~180',
  '181~200',
  '201+'
];

export const RATIO_KEYS = ['0:6', '1:5', '2:4', '3:3', '4:2', '5:1', '6:0'];

/**
 * Analyzes a slice of historical draws and precomputes lookup tables for scoring & UI.
 */
export function analyzeDraws(allDraws, rangeOption = 'all') {
  const draws =
    rangeOption === 'all'
      ? allDraws
      : allDraws.slice(-Number(rangeOption));

  const totalDraws = draws.length;
  const firstDraw = draws[0];
  const lastDraw = draws[draws.length - 1];

  const freq = new Array(46).fill(0);
  const lastSeenIndex = new Array(46).fill(-1);
  const pairFreq = new Map();
  const exactWinnerSet = new Set();

  const oddEvenCounts = Object.fromEntries(RATIO_KEYS.map((k) => [k, 0]));
  const lowHighCounts = Object.fromEntries(RATIO_KEYS.map((k) => [k, 0]));
  const sumBucketCounts = Object.fromEntries(SUM_BUCKETS.map((k) => [k, 0]));
  const acCounts = {};
  const consecCounts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const zoneCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };

  let sumTotal = 0;

  // Build exact winner set across ALL draws (even if window is recent) so exclusion always works globally
  for (let i = 0; i < allDraws.length; i++) {
    const d = allDraws[i];
    exactWinnerSet.add(`${d[2]},${d[3]},${d[4]},${d[5]},${d[6]},${d[7]}`);
  }

  for (let idx = 0; idx < totalDraws; idx++) {
    const d = draws[idx];
    const nums = [d[2], d[3], d[4], d[5], d[6], d[7]];

    let odds = 0;
    let lows = 0;
    let s = 0;
    const zones = new Set();

    for (let i = 0; i < 6; i++) {
      const n = nums[i];
      freq[n]++;
      lastSeenIndex[n] = idx;
      if (n % 2 === 1) odds++;
      if (n <= 22) lows++;
      s += n;
      zones.add(getBallZone(n));
    }

    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const key = `${nums[i]}-${nums[j]}`;
        pairFreq.set(key, (pairFreq.get(key) || 0) + 1);
      }
    }

    oddEvenCounts[`${odds}:${6 - odds}`]++;
    lowHighCounts[`${lows}:${6 - lows}`]++;
    sumBucketCounts[sumBucketLabel(s)]++;
    sumTotal += s;

    const ac = computeAC(nums);
    acCounts[ac] = (acCounts[ac] || 0) + 1;

    const consec = computeConsecutivePairs(nums);
    consecCounts[consec] = (consecCounts[consec] || 0) + 1;

    zoneCounts[zones.size] = (zoneCounts[zones.size] || 0) + 1;
  }

  // Build sorted number statistics (1..45)
  const numberStats = [];
  for (let n = 1; n <= 45; n++) {
    const count = freq[n];
    const absence = lastSeenIndex[n] === -1 ? totalDraws : totalDraws - 1 - lastSeenIndex[n];
    numberStats.push({
      number: n,
      count,
      rate: totalDraws > 0 ? (count / totalDraws) * 100 : 0,
      absence,
      zone: getBallZone(n)
    });
  }

  const byFreqDesc = [...numberStats].sort((a, b) => b.count - a.count || a.number - b.number);
  const byFreqAsc = [...numberStats].sort((a, b) => a.count - b.count || a.number - b.number);

  const minFreq = byFreqAsc[0].count;
  const maxFreq = byFreqDesc[0].count;
  const freqSpan = Math.max(1, maxFreq - minFreq);

  // Normalized frequency score [0, 1] per number (blending value position and rank for smooth scaling)
  const rankFromCold = new Array(46).fill(0);
  byFreqAsc.forEach((item, idx) => {
    rankFromCold[item.number] = idx / 44;
  });

  const numberNorm = new Array(46).fill(0.5);
  for (let n = 1; n <= 45; n++) {
    const valNorm = (freq[n] - minFreq) / freqSpan;
    numberNorm[n] = 0.65 * valNorm + 0.35 * rankFromCold[n];
  }

  // All 990 pairs
  const allPairs = [];
  let minPair = Infinity;
  let maxPair = 0;
  for (let a = 1; a <= 45; a++) {
    for (let b = a + 1; b <= 45; b++) {
      const c = pairFreq.get(`${a}-${b}`) || 0;
      if (c < minPair) minPair = c;
      if (c > maxPair) maxPair = c;
      allPairs.push({ a, b, count: c, key: `${a}-${b}` });
    }
  }
  const pairSpan = Math.max(1, maxPair - minPair);

  const hotPairs = [...allPairs].sort((x, y) => y.count - x.count || x.a - y.a || x.b - y.b);
  const coldPairs = [...allPairs].sort((x, y) => x.count - y.count || x.a - y.a || x.b - y.b);

  // Helper to normalize distribution count into [0, 1] where 1 = most common 1st-prize pattern, 0 = rarest
  const normalizeDist = (obj) => {
    const vals = Object.values(obj);
    const maxV = Math.max(1, ...vals);
    const norm = {};
    for (const [k, v] of Object.entries(obj)) {
      norm[k] = v / maxV;
    }
    return norm;
  };

  return {
    rangeOption,
    totalDraws,
    firstDrawNo: firstDraw ? firstDraw[0] : 1,
    firstDrawDate: firstDraw ? firstDraw[1] : '',
    lastDrawNo: lastDraw ? lastDraw[0] : 0,
    lastDrawDate: lastDraw ? lastDraw[1] : '',
    allDraws,
    draws,
    freq,
    numberNorm,
    numberStats,
    byFreqDesc,
    byFreqAsc,
    minFreq,
    maxFreq,
    pairFreq,
    minPair,
    maxPair,
    pairSpan,
    hotPairs,
    coldPairs,
    oddEvenCounts,
    lowHighCounts,
    sumBucketCounts,
    acCounts,
    consecCounts,
    zoneCounts,
    oddEvenNorm: normalizeDist(oddEvenCounts),
    lowHighNorm: normalizeDist(lowHighCounts),
    sumBucketNorm: normalizeDist(sumBucketCounts),
    acNorm: normalizeDist(acCounts),
    consecNorm: normalizeDist(consecCounts),
    zoneNorm: normalizeDist(zoneCounts),
    avgSum: totalDraws > 0 ? sumTotal / totalDraws : 138,
    exactWinnerSet
  };
}

/**
 * Evaluates a 6-number combination against historical 1st-prize stats.
 */
export function evaluateCombination(sortedNums, stats) {
  let sum = 0;
  let odds = 0;
  let lows = 0;
  let numNormSum = 0;
  const zones = new Set();

  for (let i = 0; i < 6; i++) {
    const n = sortedNums[i];
    sum += n;
    if (n % 2 === 1) odds++;
    if (n <= 22) lows++;
    numNormSum += stats.numberNorm[n];
    zones.add(getBallZone(n));
  }

  const oddEvenKey = `${odds}:${6 - odds}`;
  const lowHighKey = `${lows}:${6 - lows}`;
  const sumKey = sumBucketLabel(sum);
  const ac = computeAC(sortedNums);
  const consec = computeConsecutivePairs(sortedNums);

  // Pair co-occurrence analysis across the 15 pairs inside this 6-ball combination
  let pairNormSum = 0;
  let hottestPair = { a: sortedNums[0], b: sortedNums[1], count: -1 };
  let coldestPair = { a: sortedNums[0], b: sortedNums[1], count: Infinity };

  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      const a = sortedNums[i];
      const b = sortedNums[j];
      const c = stats.pairFreq.get(`${a}-${b}`) || 0;
      const pNorm = (c - stats.minPair) / stats.pairSpan;
      pairNormSum += pNorm;
      if (c > hottestPair.count) hottestPair = { a, b, count: c };
      if (c < coldestPair.count) coldestPair = { a, b, count: c };
    }
  }

  // Raw average scores stretched cleanly to 0..100 for clear interpretation
  const rawNumScore = (numNormSum / 6) * 100;
  const rawPairScore = Math.min(100, Math.max(0, ((pairNormSum / 15) * 1.35 - 0.12) * 100));

  const structuralScore =
    (stats.oddEvenNorm[oddEvenKey] ?? 0) * 24 +
    (stats.lowHighNorm[lowHighKey] ?? 0) * 22 +
    (stats.sumBucketNorm[sumKey] ?? 0) * 24 +
    (stats.acNorm[ac] ?? 0) * 16 +
    (stats.consecNorm[consec] ?? 0) * 7 +
    (stats.zoneNorm[zones.size] ?? 0) * 7;

  const patternScore = Math.min(100, Math.max(0, 0.42 * rawPairScore + 0.58 * structuralScore));

  return {
    numbers: sortedNums,
    sum,
    oddEvenKey,
    lowHighKey,
    sumKey,
    ac,
    consec,
    zoneCount: zones.size,
    hottestPair,
    coldestPair,
    numberFreqScore: Math.round(rawNumScore),
    pairAffinityScore: Math.round(rawPairScore),
    patternFreqScore: Math.round(patternScore),
    compositeScore: Math.round(0.5 * rawNumScore + 0.5 * patternScore)
  };
}

/**
 * Simulates a 6-number combination against all historical draws (1..latest).
 */
export function backtestCombination(sortedNums, allDraws) {
  const numSet = new Set(sortedNums);
  const hits = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let bestMatch = 0;

  for (let i = 0; i < allDraws.length; i++) {
    const d = allDraws[i];
    let match = 0;
    if (numSet.has(d[2])) match++;
    if (numSet.has(d[3])) match++;
    if (numSet.has(d[4])) match++;
    if (numSet.has(d[5])) match++;
    if (numSet.has(d[6])) match++;
    if (numSet.has(d[7])) match++;

    if (match > bestMatch) bestMatch = match;

    if (match === 6) hits[1]++;
    else if (match === 5 && numSet.has(d[8])) hits[2]++;
    else if (match === 5) hits[3]++;
    else if (match === 4) hits[4]++;
    else if (match === 3) hits[5]++;
  }

  return { hits, bestMatch };
}
