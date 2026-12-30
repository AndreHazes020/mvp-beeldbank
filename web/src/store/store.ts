/**
 * The one store of the app: what the visitor is looking at (place, period, filters, image),
 * and a few things the features tell each other (which card is pointed at, which map really
 * shows, how far the intro is). Components draw what it holds; `store/url.ts` mirrors it in the
 * address bar.
 */
import { create } from 'zustand';
import { clampPeriod } from '../logic/period.ts';
import { DEFAULT_PERIOD, type AppState } from './types.ts';
import { rememberLanguage } from './url.ts';

export * from './types.ts';

export const useApp = create<AppState>()((set) => ({
  lang: 'nl',
  place: null,
  period: { ...DEFAULT_PERIOD },
  periodFromLink: false,
  radiusM: 150,
  filters: { saleOnly: false, photosOnly: false },
  imageId: null,
  groupIds: [],
  hover: null,
  mapShown: null,
  intro: 'idle',
  touched: false,

  setLang: (lang) => {
    rememberLanguage(lang);
    set({ lang });
  },
  // A new place starts again at 150 m (rule 7) with nothing pointed at.
  setPlace: (place) => set({ place, radiusM: 150, hover: null }),
  setPeriod: (period) => set({ period: clampPeriod(period) }),
  setRadius: (radiusM) => set({ radiusM }),
  setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
  openImage: (imageId) => set({ imageId }),
  setGroupIds: (groupIds) => set({ groupIds }),
  setHover: (hover) => set({ hover }),
  setMapShown: (mapShown) => set({ mapShown }),
  setIntro: (intro) => set({ intro }),
  touch: () => set((s) => (s.touched ? s : { touched: true })),
}));
