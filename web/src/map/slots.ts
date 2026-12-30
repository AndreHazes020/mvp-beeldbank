/**
 * The order of everything drawn on the map. The map feature adds four empty layers with fixed
 * names, bottom first:
 *
 *   slot-old-maps    above it: the old maps (and the frame of a live city map)
 *   slot-buildings   above it: the buildings by year
 *   slot-highlight   above it: the lit-up street, circle or outline, and the dimming of the rest
 *   slot-pins        above it: the pins
 *
 * A feature adds each of its layers with `map.addLayer(layer, BEFORE.<its band>)`, so the layer
 * lands at the top of its own band, under the next slot, whatever order the features start in.
 * A feature removes only the layers and sources it added itself.
 */
import type { Map as MapLibreMap } from 'maplibre-gl';

export const SLOTS = ['slot-old-maps', 'slot-buildings', 'slot-highlight', 'slot-pins'] as const;
export type Slot = (typeof SLOTS)[number];

/** The `beforeId` for the layers of each band: the slot above the band. Pins go on top of everything. */
export const BEFORE: { oldMaps: Slot; buildings: Slot; highlight: Slot; pins: undefined } = {
  oldMaps: 'slot-buildings',
  buildings: 'slot-highlight',
  highlight: 'slot-pins',
  pins: undefined,
};

/**
 * Adds the four slots on top of the layers the map has now. For the map feature, once the style
 * of today's map is loaded and before `registerMap`. A slot is a layer that draws nothing.
 */
export function addSlots(map: MapLibreMap): void {
  for (const id of SLOTS) {
    if (map.getLayer(id) !== undefined) continue;
    map.addLayer({ id, type: 'background', layout: { visibility: 'none' } });
  }
}
