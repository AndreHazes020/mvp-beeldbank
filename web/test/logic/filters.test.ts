import { describe, expect, it } from 'vitest';
import type { IndexImage } from '../../../shared/index-format.ts';
import { KINDS, makeFlags } from '../../../shared/timeline-format.ts';
import { hasPicture, imageHasPicture, imagePasses, passes } from '../../src/logic/filters.ts';
import { DRAWING, PHOTO, PICTURES_OFF, PICTURES_ON, POSTCARD, PRINT } from './hand-timeline.ts';

const flags = (o: Partial<Parameters<typeof makeFlags>[0]>): number => makeFlags({ sale: false, sensitive: false, group: 3, picture: false, primary: true, ...o });

/** An index image with only the fields the filters look at filled in. */
function image(o: Partial<IndexImage>): IndexImage {
  return { id: 'x:1', s: 'saa', k: 'photo', fk: 'photo', t: 'Titel', y: [1900, 1900], p: [4.9, 52.37], pr: 'a', g: 3, fs: false, sn: false, c: 'Bron', ...o };
}

describe('passes', () => {
  it('lets everything through without filters', () => {
    expect(passes(flags({}), PRINT, { saleOnly: false, photosOnly: false })).toBe(true);
  });
  it('"for sale only" looks at the for-sale mark', () => {
    const f = { saleOnly: true, photosOnly: false };
    expect(passes(flags({ sale: true, group: 1, picture: true }), PRINT, f)).toBe(true);
    expect(passes(flags({ group: 1, picture: true }), PHOTO, f)).toBe(false);
  });
  it('"photos only" keeps photos and postcards', () => {
    const f = { saleOnly: false, photosOnly: true };
    expect(passes(flags({}), PHOTO, f)).toBe(true);
    expect(passes(flags({}), POSTCARD, f)).toBe(true);
    for (const kind of [PRINT, DRAWING, KINDS.indexOf('map'), KINDS.indexOf('painting'), KINDS.indexOf('other')]) expect(passes(flags({}), kind, f)).toBe(false);
  });
  it('needs both when both are on', () => {
    const f = { saleOnly: true, photosOnly: true };
    expect(passes(flags({ sale: true, group: 1, picture: true }), PHOTO, f)).toBe(true);
    expect(passes(flags({ sale: true, group: 1, picture: true }), PRINT, f)).toBe(false);
    expect(passes(flags({ group: 1, picture: true }), PHOTO, f)).toBe(false);
  });
});

describe('hasPicture', () => {
  it('is the picture mark for an open image', () => {
    expect(hasPicture(flags({ group: 1, picture: true }), PICTURES_OFF)).toBe(true);
    expect(hasPicture(flags({ group: 1, picture: false }), PICTURES_ON)).toBe(false);
  });
  it('needs the switch and a picture address for an archive image (group 2)', () => {
    const archive = flags({ group: 2, picture: true });
    expect(hasPicture(archive, PICTURES_ON)).toBe(true);
    expect(hasPicture(archive, PICTURES_OFF)).toBe(false);
    expect(hasPicture(archive, { ...PICTURES_ON, archivePictureTemplate: '' })).toBe(false);
    expect(hasPicture(archive, { ...PICTURES_OFF, archivePictureTemplate: PICTURES_ON.archivePictureTemplate })).toBe(false);
    expect(hasPicture(flags({ group: 2, picture: false }), PICTURES_ON)).toBe(false);
  });
  it('is never true for group 3', () => {
    expect(hasPicture(flags({ group: 3 }), PICTURES_ON)).toBe(false);
  });
});

describe('the same rules on an index image', () => {
  const forSale = image({ g: 1, fs: true, k: 'print', th: 'https://iiif.micr.io/abc/full/400,/0/default.jpg', pu: 'https://iiif.micr.io/abc/full/max/0/default.jpg' });
  const open = image({ g: 1, k: 'photo', th: 'https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=500' });
  const archive = image({ g: 2, k: 'postcard', au: '51673273-4e09-09b4-5f29-5dfbb45e20c0' });
  const archiveNoCode = image({ g: 2 });
  const textOnly = image({ g: 3, k: 'drawing', au: '5e594d44-1481-7ce7-8c21-e4b53cb698eb' });

  it('imagePasses follows both filters', () => {
    expect(imagePasses(forSale, { saleOnly: true, photosOnly: false })).toBe(true);
    expect(imagePasses(open, { saleOnly: true, photosOnly: false })).toBe(false);
    expect(imagePasses(forSale, { saleOnly: false, photosOnly: true })).toBe(false);
    expect(imagePasses(open, { saleOnly: false, photosOnly: true })).toBe(true);
    expect(imagePasses(archive, { saleOnly: false, photosOnly: true })).toBe(true);
    expect(imagePasses(textOnly, { saleOnly: false, photosOnly: false })).toBe(true);
  });

  it('imageHasPicture follows the settings for an archive image', () => {
    expect(imageHasPicture(forSale, PICTURES_OFF)).toBe(true);
    expect(imageHasPicture(open, PICTURES_OFF)).toBe(true);
    expect(imageHasPicture(archive, PICTURES_ON)).toBe(true);
    expect(imageHasPicture(archive, PICTURES_OFF)).toBe(false);
    expect(imageHasPicture(archive, { ...PICTURES_ON, archivePictureTemplate: '' })).toBe(false);
    expect(imageHasPicture(archiveNoCode, PICTURES_ON)).toBe(false);
    expect(imageHasPicture(textOnly, PICTURES_ON)).toBe(false);
  });

  it('agrees with the marks the timeline carries for the same image', () => {
    // The timeline marks "has a picture" when there is a small picture or a print file, or for
    // group 2 a picture code. Counting from the timeline and filtering the cards must agree.
    const cases: IndexImage[] = [forSale, open, archive, archiveNoCode, textOnly, image({ g: 1, pu: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/X.jpg' }), image({ g: 1 })];
    for (const img of cases) {
      const mark = makeFlags({ sale: img.fs, sensitive: img.sn, group: img.g, picture: img.g === 2 ? img.au !== undefined : img.g === 1 && (img.th !== undefined || img.pu !== undefined), primary: true });
      for (const s of [PICTURES_ON, PICTURES_OFF]) expect(imageHasPicture(img, s), `${img.g} ${img.th} ${img.au}`).toBe(hasPicture(mark, s));
      for (const f of [{ saleOnly: true, photosOnly: false }, { saleOnly: false, photosOnly: true }, { saleOnly: true, photosOnly: true }]) {
        expect(imagePasses(img, f)).toBe(passes(mark, KINDS.indexOf(img.k), f));
      }
    }
  });
});
