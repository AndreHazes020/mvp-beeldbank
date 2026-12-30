import { describe, expect, it } from 'vitest';
import { busiestPeriod, clampPeriod, countInPeriod, decadeCounts, nearestPeriodWithImages, oldestYear, overlaps, shiftPeriod } from '../../src/logic/period.ts';
import { PERIOD_MAX, PERIOD_MIN } from '../../src/store/store.ts';
import { handTimeline, img, NO_FILTERS, P, PICTURES_OFF, PICTURES_ON, PRINT } from './hand-timeline.ts';

const t = handTimeline();
const all = [...Array(t.nPlaces).keys()];
const sale = { saleOnly: true, photosOnly: false };
const photos = { saleOnly: false, photosOnly: true };

describe('overlaps', () => {
  it('counts touching years: 1925 is in 1900-1925 and in 1925-1950', () => {
    expect(overlaps(1925, 1925, { from: 1900, to: 1925 })).toBe(true);
    expect(overlaps(1925, 1925, { from: 1925, to: 1950 })).toBe(true);
  });
  it('takes a range of years that reaches into the period from either side', () => {
    expect(overlaps(1890, 1900, { from: 1900, to: 1925 })).toBe(true);
    expect(overlaps(1925, 1940, { from: 1900, to: 1925 })).toBe(true);
    expect(overlaps(1850, 1990, { from: 1900, to: 1925 })).toBe(true);
  });
  it('leaves out what lies before or after', () => {
    expect(overlaps(1899, 1899, { from: 1900, to: 1925 })).toBe(false);
    expect(overlaps(1926, 1930, { from: 1900, to: 1925 })).toBe(false);
  });
});

describe('clampPeriod', () => {
  it('leaves a period inside the limits alone', () => {
    expect(clampPeriod({ from: 1900, to: 1925 })).toEqual({ from: 1900, to: 1925 });
  });
  it('moves a period that starts before 1550 up to 1550, keeping its width', () => {
    expect(clampPeriod({ from: 1500, to: 1525 })).toEqual({ from: 1550, to: 1575 });
    expect(clampPeriod({ from: 1200, to: 1300 })).toEqual({ from: PERIOD_MIN, to: PERIOD_MIN + 100 });
  });
  it('moves a period that ends after this year back, keeping its width', () => {
    expect(clampPeriod({ from: PERIOD_MAX, to: PERIOD_MAX + 25 })).toEqual({ from: PERIOD_MAX - 25, to: PERIOD_MAX });
    expect(clampPeriod({ from: 3000, to: 3010 })).toEqual({ from: PERIOD_MAX - 10, to: PERIOD_MAX });
  });
  it('cuts a period wider than the whole bar to the bar', () => {
    expect(clampPeriod({ from: 1000, to: 3000 })).toEqual({ from: PERIOD_MIN, to: PERIOD_MAX });
  });
  it('makes whole years, the right way round, at least one year wide', () => {
    expect(clampPeriod({ from: 1900.4, to: 1925.6 })).toEqual({ from: 1900, to: 1926 });
    expect(clampPeriod({ from: 1925, to: 1900 })).toEqual({ from: 1900, to: 1925 });
    expect(clampPeriod({ from: 1900, to: 1900 })).toEqual({ from: 1900, to: 1901 });
    expect(clampPeriod({ from: PERIOD_MAX, to: PERIOD_MAX })).toEqual({ from: PERIOD_MAX - 1, to: PERIOD_MAX });
  });
  it('falls back to the first period on numbers that are not numbers', () => {
    expect(clampPeriod({ from: Number.NaN, to: 1900 })).toEqual({ from: 1900, to: 1925 });
  });
});

describe('shiftPeriod', () => {
  it('moves both ends', () => {
    expect(shiftPeriod({ from: 1900, to: 1925 }, 5)).toEqual({ from: 1905, to: 1930 });
    expect(shiftPeriod({ from: 1900, to: 1925 }, -25)).toEqual({ from: 1875, to: 1900 });
  });
  it('stops at either end of the bar and keeps the width', () => {
    expect(shiftPeriod({ from: 1560, to: 1585 }, -25)).toEqual({ from: 1550, to: 1575 });
    expect(shiftPeriod({ from: 1550, to: 1575 }, -5)).toEqual({ from: 1550, to: 1575 });
    expect(shiftPeriod({ from: PERIOD_MAX - 30, to: PERIOD_MAX - 5 }, 500)).toEqual({ from: PERIOD_MAX - 25, to: PERIOD_MAX });
  });
});

describe('countInPeriod', () => {
  it('counts every image of the places when there is no period', () => {
    // 13 images in the hand-made timeline: 7 open ones, 3 archive images with a picture code, 3 without anything to show
    expect(countInPeriod(t, all, null, NO_FILTERS, PICTURES_ON)).toEqual({ all: 13, sale: 6, withPicture: 10, noPicture: 3 });
  });
  it('counts only what overlaps the period, touching years included', () => {
    // 1900-1925: print 1905 (sale), photo 1910-15 (group 2), photo 1925 (sale), postcard 1900-05 (sale),
    // the shared street image of 1920 twice (once per street)
    expect(countInPeriod(t, all, { from: 1900, to: 1925 }, NO_FILTERS, PICTURES_ON)).toEqual({ all: 6, sale: 3, withPicture: 6, noPicture: 0 });
    expect(countInPeriod(t, all, { from: 1925, to: 1950 }, NO_FILTERS, PICTURES_ON)).toEqual({ all: 2, sale: 1, withPicture: 2, noPicture: 0 });
  });
  it('counts an image on two streets once with primaryOnly', () => {
    expect(countInPeriod(t, all, { from: 1900, to: 1925 }, NO_FILTERS, PICTURES_ON, { primaryOnly: true }).all).toBe(5);
    expect(countInPeriod(t, all, null, NO_FILTERS, PICTURES_ON, { primaryOnly: true }).all).toBe(12);
  });
  it('counts an archive picture under "no picture" while archive pictures are off', () => {
    // the three group-2 images (one of them stored twice) have a picture code, but nothing may be shown
    expect(countInPeriod(t, all, null, NO_FILTERS, PICTURES_OFF)).toEqual({ all: 13, sale: 6, withPicture: 7, noPicture: 6 });
    expect(countInPeriod(t, [P.at40], { from: 1900, to: 1925 }, NO_FILTERS, PICTURES_OFF)).toEqual({ all: 2, sale: 1, withPicture: 1, noPicture: 1 });
    expect(countInPeriod(t, [P.at40], { from: 1900, to: 1925 }, NO_FILTERS, PICTURES_ON)).toEqual({ all: 2, sale: 1, withPicture: 2, noPicture: 0 });
  });
  it('needs a picture address as well as the switch', () => {
    expect(countInPeriod(t, [P.at40], null, NO_FILTERS, { ...PICTURES_ON, archivePictureTemplate: '' }).noPicture).toBe(1);
  });
  it('follows "for sale only"', () => {
    expect(countInPeriod(t, all, null, sale, PICTURES_ON)).toEqual({ all: 6, sale: 6, withPicture: 6, noPicture: 0 });
  });
  it('follows "photos only": photos and postcards', () => {
    // prints and drawings drop out: the print of 1905, the drawing of 1650, the two prints of 1700 and 1800
    expect(countInPeriod(t, all, null, photos, PICTURES_ON).all).toBe(9);
    expect(countInPeriod(t, [P.other90], null, photos, PICTURES_ON).all).toBe(1);
    expect(countInPeriod(t, [P.at40], null, photos, PICTURES_ON)).toEqual({ all: 1, sale: 0, withPicture: 1, noPicture: 0 });
  });
  it('counts only the places it is given', () => {
    expect(countInPeriod(t, [P.area], null, NO_FILTERS, PICTURES_ON)).toEqual({ all: 2, sale: 1, withPicture: 1, noPicture: 1 });
    expect(countInPeriod(t, [], null, NO_FILTERS, PICTURES_ON)).toEqual({ all: 0, sale: 0, withPicture: 0, noPicture: 0 });
  });
});

describe('decadeCounts', () => {
  it('counts an image in every decade its years touch', () => {
    const counts = decadeCounts(t, [P.at40, P.other90], NO_FILTERS);
    // print 1905 -> 1900; photo 1910-1915 -> 1910; postcard 1900-1905 -> 1900
    expect(counts.get(1900)).toBe(2);
    expect(counts.get(1910)).toBe(1);
    expect(counts.get(1890)).toBeUndefined();
    const street = decadeCounts(t, [P.streetMarker], NO_FILTERS);
    // drawing 1650-1660 touches two decades
    expect(street.get(1650)).toBe(1);
    expect(street.get(1660)).toBe(1);
    expect(street.get(1920)).toBe(1);
  });
  it('follows the filters and primaryOnly', () => {
    expect(decadeCounts(t, all, sale).get(1920)).toBe(1); // only the photo of 1925
    expect(decadeCounts(t, all, NO_FILTERS).get(1920)).toBe(3); // photo 1925 and the shared image twice
    expect(decadeCounts(t, all, NO_FILTERS, { primaryOnly: true }).get(1920)).toBe(2);
    expect(decadeCounts(t, all, photos).get(1650)).toBeUndefined();
  });
  it('gives nothing for no places', () => {
    expect(decadeCounts(t, [], NO_FILTERS).size).toBe(0);
  });
});

describe('oldestYear', () => {
  it('is the first year of the oldest image', () => {
    expect(oldestYear(t, all)).toBe(1650);
    expect(oldestYear(t, [P.at120])).toBe(1890);
  });
  it('is undefined without images', () => {
    expect(oldestYear(t, [])).toBeUndefined();
  });
});

describe('busiestPeriod', () => {
  it('finds the period of that width with the most images', () => {
    // around the address: 1890, 1905, 1910-15, 1925 and 1930 on the street, 1900-05 on the other street
    const places = [P.at40, P.at120, P.at200, P.other90];
    const busiest = busiestPeriod(t, places, 25, NO_FILTERS);
    expect(busiest).not.toBeNull();
    expect(busiest!.to - busiest!.from).toBe(25);
    expect(countInPeriod(t, places, busiest, NO_FILTERS, PICTURES_ON).all).toBe(5);
    // 1890-1915 and 1900-1925 hold four of the six images, 1905-1930 holds five (all but the one of 1890)
    expect(busiest).toEqual({ from: 1905, to: 1930 });
  });
  it('rests around a lone image instead of leaving it at the edge', () => {
    const lone = handTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 0, images: [img(1900, 1900)] }]);
    expect(busiestPeriod(lone, [0], 25, NO_FILTERS)).toEqual({ from: 1885, to: 1910 });
  });
  it('follows the filters', () => {
    const places = [P.at40, P.at120, P.at200, P.other90];
    const busiest = busiestPeriod(t, places, 25, sale)!;
    // for sale: 1905, 1925, 1900-05
    expect(countInPeriod(t, places, busiest, sale, PICTURES_ON).all).toBe(3);
    expect(busiest).toEqual({ from: 1900, to: 1925 });
  });
  it('stays inside the bar', () => {
    const early = handTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 0, images: [img(1500, 1552)] }]);
    expect(busiestPeriod(early, [0], 25, NO_FILTERS)).toEqual({ from: PERIOD_MIN, to: PERIOD_MIN + 25 });
    const late = handTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 0, images: [img(PERIOD_MAX, PERIOD_MAX)] }]);
    expect(busiestPeriod(late, [0], 25, NO_FILTERS)).toEqual({ from: PERIOD_MAX - 25, to: PERIOD_MAX });
  });
  it('is null when nothing is left', () => {
    expect(busiestPeriod(t, [], 25, NO_FILTERS)).toBeNull();
    expect(busiestPeriod(t, [P.far], 25, sale)).toBeNull();
  });
});

describe('nearestPeriodWithImages', () => {
  const places = [P.at40, P.at120, P.at200, P.other90]; // images from 1890 to 1930

  it('gives the period itself when it has images', () => {
    expect(nearestPeriodWithImages(t, places, { from: 1900, to: 1925 }, NO_FILTERS)).toEqual({ from: 1900, to: 1925 });
  });
  it('moves an empty period to the nearest images, in steps of 5 years, keeping its width', () => {
    // 1950-1975 is empty; the nearest image is of 1930: 20 years back
    expect(nearestPeriodWithImages(t, places, { from: 1950, to: 1975 }, NO_FILTERS)).toEqual({ from: 1930, to: 1955 });
    // 1840-1865 is empty; the nearest image is of 1890: 25 years on
    expect(nearestPeriodWithImages(t, places, { from: 1840, to: 1865 }, NO_FILTERS)).toEqual({ from: 1865, to: 1890 });
    // 1851-1876: 14 years short of 1890, moved on by 15
    expect(nearestPeriodWithImages(t, places, { from: 1851, to: 1876 }, NO_FILTERS)).toEqual({ from: 1866, to: 1891 });
  });
  it('follows the filters', () => {
    // for sale near 1950-1975: the photo of 1925 (the open photo of 1930 is not for sale)
    expect(nearestPeriodWithImages(t, places, { from: 1950, to: 1975 }, sale)).toEqual({ from: 1925, to: 1950 });
    // photos only: the nearest photo is the one of 1910-1915 (the print of 1905 does not count)
    expect(nearestPeriodWithImages(t, [P.at40], { from: 1850, to: 1875 }, photos)).toEqual({ from: 1885, to: 1910 });
  });
  it('takes the earlier one when two are equally near', () => {
    const two = handTimeline([{ lon: 4.9, lat: 52.37, type: 0, ref: 0, images: [img(1880, 1880, { kind: PRINT }), img(1950, 1950)] }]);
    expect(nearestPeriodWithImages(two, [0], { from: 1900, to: 1930 }, NO_FILTERS)).toEqual({ from: 1880, to: 1910 });
  });
  it('is null when the places have no images at all', () => {
    expect(nearestPeriodWithImages(t, [], { from: 1900, to: 1925 }, NO_FILTERS)).toBeNull();
    expect(nearestPeriodWithImages(t, [P.far], { from: 1900, to: 1925 }, sale)).toBeNull();
  });
});
