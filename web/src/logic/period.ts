/**
 * Periods on the time bar, and counting the images of a period from the timeline file.
 *
 * A period is a pair of whole years. An image belongs to a period when its year, or its range
 * of years, overlaps it; touching counts (design rule 15).
 */
import { FLAG, type Timeline } from '../../../shared/timeline-format.ts';
import type { Settings } from '../data/settings.ts';
import { DEFAULT_PERIOD, PERIOD_MAX, PERIOD_MIN, PERIOD_STEP, type Filters, type Period } from '../store/types.ts';
import { hasPicture, passes } from './filters.ts';

/** Whether the years of an image overlap a period. Touching years count: 1925 is in 1900-1925 and in 1925-1950. */
export function overlaps(yearFrom: number, yearTo: number, p: Period): boolean {
  return yearFrom <= p.to && yearTo >= p.from;
}

/**
 * A period the time bar can show: whole years, the right way round, at least one year wide, and
 * inside the bar. A period that sticks out is moved back in and keeps its width; one wider than
 * the bar becomes the whole bar. Numbers that are not numbers give the first period.
 */
export function clampPeriod(p: Period): Period {
  if (!Number.isFinite(p.from) || !Number.isFinite(p.to)) return { ...DEFAULT_PERIOD };
  let from = Math.round(Math.min(p.from, p.to));
  let to = Math.round(Math.max(p.from, p.to));
  if (to === from) to = from + 1;
  const width = Math.min(to - from, PERIOD_MAX - PERIOD_MIN);
  if (from < PERIOD_MIN) from = PERIOD_MIN;
  if (from + width > PERIOD_MAX) from = PERIOD_MAX - width;
  return { from, to: from + width };
}

/** The period moved by a number of years (negative: back in time), stopped at either end of the bar. */
export function shiftPeriod(p: Period, years: number): Period {
  return clampPeriod({ from: p.from + years, to: p.to + years });
}

export interface PeriodCount {
  /** Images that overlap the period and pass the filters. */
  all: number;
  /** How many of those are for sale. */
  sale: number;
  /** How many have a picture to show. */
  withPicture: number;
  /** How many have none: `all - withPicture`. */
  noPicture: number;
}

/**
 * Counts the images of the given places (their numbers in the timeline) that overlap the period
 * and pass the filters. `p` null counts every year. With `primaryOnly` an image that is stored
 * under two streets counts once: use it when the places are the whole city.
 */
export function countInPeriod(t: Timeline, places: number[], p: Period | null, f: Filters, s: Settings, o: { primaryOnly?: boolean } = {}): PeriodCount {
  let all = 0;
  let sale = 0;
  let withPicture = 0;
  const primaryOnly = o.primaryOnly === true;
  for (let k = 0; k < places.length; k++) {
    const place = places[k];
    const end = t.first[place + 1];
    for (let j = t.first[place]; j < end; j++) {
      const flags = t.flags[j];
      if (primaryOnly && (flags & FLAG.primary) === 0) continue;
      if (p !== null && (t.yearFrom[j] > p.to || t.yearTo[j] < p.from)) continue;
      if (!passes(flags, t.kind[j], f)) continue;
      all++;
      if ((flags & FLAG.sale) !== 0) sale++;
      if (hasPicture(flags, s)) withPicture++;
    }
  }
  return { all, sale, withPicture, noPicture: all - withPicture };
}

/**
 * Images per decade for the columns behind the time bar: the first year of a decade (1900) to
 * the number of images whose years touch it. An image of 1895-1905 counts in 1890 and in 1900.
 * A decade without images is not in the result.
 */
export function decadeCounts(t: Timeline, places: number[], f: Filters, o: { primaryOnly?: boolean } = {}): Map<number, number> {
  const counts = new Map<number, number>();
  const primaryOnly = o.primaryOnly === true;
  for (let k = 0; k < places.length; k++) {
    const place = places[k];
    const end = t.first[place + 1];
    for (let j = t.first[place]; j < end; j++) {
      const flags = t.flags[j];
      if (primaryOnly && (flags & FLAG.primary) === 0) continue;
      if (!passes(flags, t.kind[j], f)) continue;
      // No decade after this year: a typing error in a year must not add thousands of columns.
      const last = Math.min(t.yearTo[j], PERIOD_MAX);
      for (let decade = Math.floor(t.yearFrom[j] / 10) * 10; decade <= last; decade += 10) {
        counts.set(decade, (counts.get(decade) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** The first year of the oldest image of the places; undefined when they hold no image. */
export function oldestYear(t: Timeline, places: number[]): number | undefined {
  let oldest: number | undefined;
  for (let k = 0; k < places.length; k++) {
    const place = places[k];
    const end = t.first[place + 1];
    for (let j = t.first[place]; j < end; j++) {
      if (oldest === undefined || t.yearFrom[j] < oldest) oldest = t.yearFrom[j];
    }
  }
  return oldest;
}

/**
 * The period of `width` years with the most images of the places: where the time bar comes to
 * rest after its first play. Periods start on the steps of the bar (every 5 years), plus the
 * very last position of the bar. When several periods hold the same number, the one whose
 * middle lies nearest to the middle of its images wins (so a lone image of 1900 gives
 * 1885-1910, not a period with the image at its edge), and after that the earliest.
 * Null when no period on the bar holds an image that passes the filters.
 */
export function busiestPeriod(t: Timeline, places: number[], width: number, f: Filters): Period | null {
  const w = Math.max(1, Math.min(Math.round(width), PERIOD_MAX - PERIOD_MIN));
  // Per year: how many images end in it, how many start in it, and the sums of their middle
  // years. Years past either end of these lists are kept at the end.
  const size = PERIOD_MAX + 2;
  const endCount = new Float64Array(size);
  const endMid = new Float64Array(size);
  const startCount = new Float64Array(size);
  const startMid = new Float64Array(size);
  let total = 0;
  let totalMid = 0;
  for (let k = 0; k < places.length; k++) {
    const place = places[k];
    const end = t.first[place + 1];
    for (let j = t.first[place]; j < end; j++) {
      if (!passes(t.flags[j], t.kind[j], f)) continue;
      const from = Math.min(t.yearFrom[j], size - 1);
      const to = Math.min(Math.max(t.yearTo[j], from), size - 1);
      const mid = (from + to) / 2;
      endCount[to]++;
      endMid[to] += mid;
      startCount[from]++;
      startMid[from] += mid;
      total++;
      totalMid += mid;
    }
  }
  if (total === 0) return null;
  // endedBefore[y]: images whose last year is before y. startedAfter[y]: images whose first year is after y.
  const endedBefore = new Float64Array(size + 1);
  const endedBeforeMid = new Float64Array(size + 1);
  for (let y = 0; y < size; y++) {
    endedBefore[y + 1] = endedBefore[y] + endCount[y];
    endedBeforeMid[y + 1] = endedBeforeMid[y] + endMid[y];
  }
  const startedAfter = new Float64Array(size + 1);
  const startedAfterMid = new Float64Array(size + 1);
  for (let y = size - 1; y >= 1; y--) {
    startedAfter[y - 1] = startedAfter[y] + startCount[y];
    startedAfterMid[y - 1] = startedAfterMid[y] + startMid[y];
  }

  let best: Period | null = null;
  let bestCount = 0;
  let bestOff = Infinity;
  const lastFrom = PERIOD_MAX - w;
  const consider = (from: number): void => {
    const to = from + w;
    const count = total - endedBefore[from] - startedAfter[to];
    if (count <= 0 || count < bestCount) return;
    const mid = (totalMid - endedBeforeMid[from] - startedAfterMid[to]) / count;
    const off = Math.abs((from + to) / 2 - mid);
    if (count > bestCount || off < bestOff - 1e-9) {
      best = { from, to };
      bestCount = count;
      bestOff = off;
    }
  };
  for (let from = Math.ceil(PERIOD_MIN / PERIOD_STEP) * PERIOD_STEP; from <= lastFrom; from += PERIOD_STEP) consider(from);
  if (lastFrom % PERIOD_STEP !== 0 || lastFrom < PERIOD_MIN) consider(Math.max(PERIOD_MIN, lastFrom));
  return best;
}

/**
 * For a period without images: the nearest period of the same width that has some. The period
 * moves the smallest whole number of steps of the bar (5 years) that brings an image inside;
 * when one back and one forward are equally near, back wins. A period that has images comes
 * back as it is. Null when no image of the places passes the filters, or none can be reached on the bar.
 */
export function nearestPeriodWithImages(t: Timeline, places: number[], p: Period, f: Filters): Period | null {
  let best: Period | null = null;
  let bestMove = Infinity;
  for (let k = 0; k < places.length; k++) {
    const place = places[k];
    const end = t.first[place + 1];
    for (let j = t.first[place]; j < end; j++) {
      if (!passes(t.flags[j], t.kind[j], f)) continue;
      const from = t.yearFrom[j];
      const to = t.yearTo[j];
      if (from <= p.to && to >= p.from) return { from: p.from, to: p.to };
      // Years the period has to move to touch this image: back (negative) or forward.
      const gap = to < p.from ? to - p.from : from - p.to;
      const move = Math.sign(gap) * Math.ceil(Math.abs(gap) / PERIOD_STEP) * PERIOD_STEP;
      const size = Math.abs(move);
      if (size > bestMove || (size === bestMove && move > 0)) continue;
      const moved = shiftPeriod(p, move);
      if (!(from <= moved.to && to >= moved.from)) continue; // the bar ends before this image
      if (size < bestMove || best === null || moved.from < best.from) {
        best = moved;
        bestMove = size;
      }
    }
  }
  return best;
}
