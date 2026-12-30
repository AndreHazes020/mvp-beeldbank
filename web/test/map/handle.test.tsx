import { act, render, screen } from '@testing-library/react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it } from 'vitest';
import { mapPadding, registerMap, useMap, whenMapReady } from '../../src/map/handle.ts';
import { addSlots, BEFORE, SLOTS } from '../../src/map/slots.ts';

/** A stand-in for the map: only what the handle and the slots touch. */
function fakeMap(name: string): MapLibreMap & { layers: { id: string; type: string; layout?: unknown }[]; name: string } {
  const layers: { id: string; type: string; layout?: unknown }[] = [];
  const map = {
    name,
    layers,
    getLayer: (id: string) => layers.find((l) => l.id === id),
    addLayer: (layer: { id: string; type: string }, beforeId?: string) => {
      const at = beforeId === undefined ? -1 : layers.findIndex((l) => l.id === beforeId);
      if (at === -1) layers.push(layer);
      else layers.splice(at, 0, layer);
      return map;
    },
  };
  return map as unknown as MapLibreMap & { layers: { id: string; type: string }[]; name: string };
}

afterEach(() => {
  registerMap(null);
  document.body.innerHTML = '';
});

function Shows(): React.JSX.Element {
  const map = useMap();
  return <p>{map === null ? 'no map' : `map ${(map as unknown as { name: string }).name}`}</p>;
}

describe('the map handle', () => {
  it('gives no map until one is registered, then that map', () => {
    render(<Shows />);
    expect(screen.getByText('no map')).toBeInTheDocument();
    act(() => registerMap(fakeMap('one')));
    expect(screen.getByText('map one')).toBeInTheDocument();
    act(() => registerMap(null));
    expect(screen.getByText('no map')).toBeInTheDocument();
  });

  it('whenMapReady waits for the map, and answers at once when it is there', async () => {
    let got: MapLibreMap | undefined;
    const waiting = whenMapReady().then((m) => {
      got = m;
    });
    await Promise.resolve();
    expect(got).toBeUndefined();
    const map = fakeMap('two');
    registerMap(map);
    await waiting;
    expect(got).toBe(map);
    expect(await whenMapReady()).toBe(map);
  });

  it('whenMapReady gives the next map after the first is gone', async () => {
    registerMap(fakeMap('old'));
    registerMap(null);
    const next = whenMapReady();
    const map = fakeMap('new');
    registerMap(map);
    expect(await next).toBe(map);
  });
});

describe('the layer slots', () => {
  it('are four empty layers, bottom first', () => {
    expect(SLOTS).toEqual(['slot-old-maps', 'slot-buildings', 'slot-highlight', 'slot-pins']);
    const map = fakeMap('slots');
    addSlots(map);
    expect(map.layers.map((l) => l.id)).toEqual(['slot-old-maps', 'slot-buildings', 'slot-highlight', 'slot-pins']);
    for (const layer of map.layers) {
      expect(layer.type).toBe('background');
      expect(layer.layout).toEqual({ visibility: 'none' });
    }
    addSlots(map); // a second time adds nothing
    expect(map.layers.length).toBe(4);
  });

  it('tell each feature which slot its layers go before', () => {
    expect(BEFORE).toEqual({ oldMaps: 'slot-buildings', buildings: 'slot-highlight', highlight: 'slot-pins', pins: undefined });
    const map = fakeMap('order');
    addSlots(map);
    // each feature adds a layer in its own band, in any order
    map.addLayer({ id: 'pins-a', type: 'circle', source: 'x' } as never, BEFORE.pins);
    map.addLayer({ id: 'highlight-a', type: 'line', source: 'x' } as never, BEFORE.highlight);
    map.addLayer({ id: 'old-map-a', type: 'raster', source: 'x' } as never, BEFORE.oldMaps);
    map.addLayer({ id: 'buildings-a', type: 'fill', source: 'x' } as never, BEFORE.buildings);
    expect(map.layers.map((l) => l.id)).toEqual(['slot-old-maps', 'old-map-a', 'slot-buildings', 'buildings-a', 'slot-highlight', 'highlight-a', 'slot-pins', 'pins-a']);
  });
});

describe('mapPadding: the room the interface takes from the map', () => {
  function box(el: Element, rect: { left: number; top: number; right: number; bottom: number }): void {
    el.getBoundingClientRect = () => ({ ...rect, x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top, toJSON: () => rect }) as DOMRect;
  }
  function make(cover: string | null, rect: { left: number; top: number; right: number; bottom: number }): HTMLElement {
    const el = document.createElement('div');
    if (cover === null) el.setAttribute('data-map-area', '');
    else el.setAttribute('data-map-cover', cover);
    box(el, rect);
    document.body.append(el);
    return el;
  }

  it('is nothing without a map area', () => {
    expect(mapPadding()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
  it('on a phone: the search field on top and the sheet at the bottom', () => {
    make(null, { left: 0, top: 92, right: 390, bottom: 712 });
    make('top', { left: 12, top: 104, right: 378, bottom: 152 });
    make('bottom', { left: 0, top: 512, right: 390, bottom: 712 });
    expect(mapPadding()).toEqual({ top: 60, right: 0, bottom: 200, left: 0 });
  });
  it('on a desktop: the panel on the left and the time bar at the bottom', () => {
    make(null, { left: 0, top: 56, right: 1440, bottom: 900 });
    make('left', { left: 16, top: 72, right: 436, bottom: 884 });
    make('bottom', { left: 452, top: 760, right: 1424, bottom: 884 });
    expect(mapPadding()).toEqual({ top: 0, right: 0, bottom: 140, left: 436 });
  });
  it('never takes more than about half of the map, so a full sheet still leaves a view to fit', () => {
    make(null, { left: 0, top: 92, right: 390, bottom: 712 });
    make('bottom', { left: 0, top: 156, right: 390, bottom: 712 }); // the sheet at its highest
    const padding = mapPadding();
    expect(padding.bottom).toBe(310); // half of the 620 px of map
  });
  it('ignores an element that is not on screen', () => {
    make(null, { left: 0, top: 0, right: 390, bottom: 700 });
    make('bottom', { left: 0, top: 0, right: 0, bottom: 0 });
    expect(mapPadding()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});
