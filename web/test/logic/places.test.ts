import { describe, expect, it } from 'vitest';
import { growRadius, placesOf } from '../../src/logic/places.ts';
import { moveM } from '../../src/logic/geo.ts';
import type { Place } from '../../src/store/store.ts';
import { AREA, handTimeline, HOME, img, OTHER_STREET, outlineAround, P, STREET } from './hand-timeline.ts';

const t = handTimeline();
const home: Place = { type: 'address', label: 'Lindengracht 93', lon: HOME[0], lat: HOME[1], streetSlug: 'lindengracht-10', houseNumber: '93' };
const spotAt = (eastM: number, northM: number): Place => {
  const [lon, lat] = moveM(HOME, eastM, northM);
  return { type: 'spot', label: 'Hier', lon, lat };
};

describe('placesOf an address', () => {
  it('near: address pins within the radius on any street; street: the rest of the searched street', () => {
    const found = placesOf(t, home, 150, { streetId: STREET });
    // 40 m and 120 m on the street, 90 m on another street
    expect(found.near).toEqual([P.at40, P.at120, P.other90]);
    // the pin at 200 m on the street, and the street's own marker
    expect(found.street).toEqual([P.at200, P.streetMarker]);
    expect(found.all).toEqual([P.at40, P.at120, P.other90, P.at200, P.streetMarker]);
  });
  it('moves the pin at 200 m to "near" when the circle has grown to 300 m', () => {
    const found = placesOf(t, home, 300, { streetId: STREET });
    expect(found.near).toEqual([P.at40, P.at120, P.at200, P.other90]);
    expect(found.street).toEqual([P.streetMarker]);
  });
  it('reaches the pin at 440 m with a circle of 450 m', () => {
    expect(placesOf(t, home, 450, { streetId: STREET }).near).toEqual([P.at40, P.at120, P.at200, P.other90, P.at450]);
  });
  it('never takes a street marker or an area as "near"', () => {
    const found = placesOf(t, home, 600, { streetId: STREET });
    expect(found.near).not.toContain(P.streetMarker);
    expect(found.near).not.toContain(P.otherStreetMarker);
    expect(found.near).not.toContain(P.area);
  });
  it('has no street part when the address has no street', () => {
    const found = placesOf(t, home, 150, {});
    expect(found.near).toEqual([P.at40, P.at120, P.other90]);
    expect(found.street).toEqual([]);
    expect(found.all).toEqual(found.near);
  });
  it('does not take the pins without a street (ref 0) for a street', () => {
    expect(placesOf(t, home, 150, { streetId: 0 }).street).toEqual([]);
  });
  it('treats a spot as an address without a street', () => {
    const found = placesOf(t, spotAt(0, 0), 150, {});
    expect(found.near).toEqual([P.at40, P.at120, P.other90]);
    expect(found.street).toEqual([]);
  });
});

describe('placesOf a street, an area, a neighbourhood, the whole city', () => {
  it('a street: its marker and every address pin on it', () => {
    const found = placesOf(t, { type: 'street', slug: 'lindengracht-10' }, 150, { streetId: STREET });
    expect(found.near).toEqual([]);
    expect(found.street).toEqual([P.at40, P.at120, P.at200, P.streetMarker]);
    expect(found.all).toEqual(found.street);
    expect(placesOf(t, { type: 'street', slug: 'andere-20' }, 150, { streetId: OTHER_STREET }).all).toEqual([P.other90, P.otherStreetMarker]);
  });
  it('a street that is not known gives nothing', () => {
    expect(placesOf(t, { type: 'street', slug: 'onbekend-1' }, 150, {}).all).toEqual([]);
  });
  it('an area: its own place', () => {
    const found = placesOf(t, { type: 'area', slug: 'het-ij' }, 150, { areaId: AREA });
    expect(found.all).toEqual([P.area]);
    expect(found.near).toEqual([]);
    expect(found.street).toEqual([]);
    expect(placesOf(t, { type: 'area', slug: 'het-ij' }, 150, {}).all).toEqual([]);
  });
  it('a neighbourhood: every address pin and street marker inside its outline', () => {
    // a square from 30 m west to 230 m east of the address, 130 m to the north and south
    const hood = outlineAround(100, 0, 130);
    const found = placesOf(t, { type: 'hood', code: 'BU0363AA01' }, 150, { hood });
    expect(found.all).toEqual([P.at40, P.at120, P.at200, P.other90, P.streetMarker]);
    expect(found.near).toEqual([]);
  });
  it('a neighbourhood never holds an area place, and nothing without an outline', () => {
    expect(placesOf(t, { type: 'hood', code: 'x' }, 150, { hood: outlineAround(-300, -300, 50) }).all).toEqual([]);
    expect(placesOf(t, { type: 'hood', code: 'x' }, 150, {}).all).toEqual([]);
  });
  it('no place: every place of the city', () => {
    expect(placesOf(t, null, 150, {}).all).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('growRadius (rule 7)', () => {
  it('stays at 150 m when something lies within 150 m', () => {
    expect(growRadius(t, home, { streetId: STREET })).toBe(150);
    expect(growRadius(t, spotAt(0, 0), {})).toBe(150);
  });
  it('stays at 150 m when the street has images, however far away they are', () => {
    expect(growRadius(t, { ...home, ...spotAt(0, -5000), type: 'address' } as Place, { streetId: STREET })).toBe(150);
  });
  it('grows to 300, 450 and 600 m until something is near', () => {
    // the pin at 440 m south of the address is the nearest thing to these three spots
    expect(growRadius(t, spotAt(0, -690), {})).toBe(300); // 250 m from it
    expect(growRadius(t, spotAt(0, -840), {})).toBe(450); // 400 m from it
    expect(growRadius(t, spotAt(0, -1000), {})).toBe(600); // 560 m from it
  });
  it('ends at 600 m when nothing is there at all', () => {
    expect(growRadius(t, spotAt(0, -5000), {})).toBe(600);
  });
  it('does not grow for a street that has no images of its own but pins nearby', () => {
    expect(growRadius(t, home, { streetId: 999 })).toBe(150);
  });
  it('is 150 m for a street, an area and a neighbourhood', () => {
    expect(growRadius(t, { type: 'street', slug: 's' }, { streetId: STREET })).toBe(150);
    expect(growRadius(t, { type: 'area', slug: 'a' }, { areaId: AREA })).toBe(150);
    expect(growRadius(t, { type: 'hood', code: 'h' }, {})).toBe(150);
  });
  it('ignores a place without images', () => {
    const empty = handTimeline([
      { lon: HOME[0], lat: HOME[1], type: 0, ref: 0, images: [] },
      { lon: moveM(HOME, 0, 400)[0], lat: moveM(HOME, 0, 400)[1], type: 0, ref: 0, images: [img(1900, 1900)] },
    ]);
    expect(growRadius(empty, spotAt(0, 0), {})).toBe(450);
  });
});
