import { describe, expect, it } from 'vitest';
import type { IndexImage } from '../../../shared/index-format.ts';
import { ARCHIVE_HOSTS, COMMONS_WIDTHS, isArchiveAddress, periodText, pictureUrl, sourceLink, yearsText } from '../../src/logic/format.ts';
import { DEFAULT_SETTINGS, type Settings } from '../../src/data/settings.ts';
import { PICTURES_OFF, PICTURES_ON } from './hand-timeline.ts';

function image(o: Partial<IndexImage>): IndexImage {
  return { id: 'x:1', s: 'saa', k: 'photo', fk: 'photo', t: 'Titel', y: [1900, 1900], p: [4.9, 52.37], pr: 'a', g: 3, fs: false, sn: false, c: 'Bron', ...o };
}

const COMMONS_TH = 'https://commons.wikimedia.org/wiki/Special:FilePath/Dijksgracht_%28links%29_Jacob_Olie_%28max_res%29.jpg?width=500';
const COMMONS_PU = 'https://upload.wikimedia.org/wikipedia/commons/b/bb/Dijksgracht_%28links%29_Jacob_Olie_%28max_res%29.jpg';
const commons = image({ id: 'commons-saa:47956930', s: 'commons-saa', g: 1, fs: true, th: COMMONS_TH, pu: COMMONS_PU, w: 7044, h: 5655, cp: 47956930, u: 'https://commons.wikimedia.org/wiki/File:Dijksgracht_(links)_Jacob_Olie_(max_res).jpg' });
const rijks = image({ id: 'rijksmuseum:200921691', s: 'rijksmuseum', g: 1, fs: true, th: 'https://iiif.micr.io/mkyFo/full/400,/0/default.jpg', pu: 'https://iiif.micr.io/mkyFo/full/max/0/default.jpg', w: 2010, h: 2610, u: 'https://id.rijksmuseum.nl/200921691' });
const archive2 = image({ id: 'saa:A04139001034', s: 'saa', g: 2, an: 'A04139001034', au: '51673273-4e09-09b4-5f29-5dfbb45e20c0', u: 'http://beeldbank.amsterdam.nl/afbeelding/A04139001034' });
const archive3 = image({ id: 'saa:010107001076', s: 'saa', g: 3, an: '010107001076', u: 'http://beeldbank.amsterdam.nl/afbeelding/010107001076' });
/** An archive record that shows its Commons copy: the place and date of the archive, the picture of Commons. */
const joined = image({ id: 'saa:010097015134', s: 'saa', g: 1, fs: true, an: '010097015134', au: '750343aa-c396-83fa-62b1-12c255cf60fa', th: 'https://commons.wikimedia.org/wiki/Special:FilePath/Jan_van_der_Heijden_%281637-1712%29%2C_Afb_010097015134.jpg?width=500', pu: 'https://upload.wikimedia.org/wikipedia/commons/1/18/Jan_van_der_Heijden_%281637-1712%29%2C_Afb_010097015134.jpg', w: 6075, h: 8064, u: 'http://beeldbank.amsterdam.nl/afbeelding/010097015134' });

describe('yearsText', () => {
  it('writes one year, or a range with a dash', () => {
    expect(yearsText({ y: [1895, 1895] }, 'nl')).toBe('1895');
    expect(yearsText({ y: [1890, 1900] }, 'nl')).toBe('1890–1900');
    expect(yearsText({ y: [1890, 1900] }, 'en')).toBe('1890–1900');
  });
  it("writes 'ca.' and the year the source names when the source says about", () => {
    expect(yearsText({ y: [1890, 1900], dt: 'ca. 1895' }, 'nl')).toBe('ca. 1895');
    expect(yearsText({ y: [1925, 1935], dt: 'Ca. 1930' }, 'nl')).toBe('ca. 1930');
    expect(yearsText({ y: [1890, 1900], dt: 'circa 1895' }, 'nl')).toBe('ca. 1895');
    expect(yearsText({ y: [1895, 1905], dt: 'c. 1900' }, 'nl')).toBe('ca. 1900');
  });
  it("keeps 'ca.' in English too", () => {
    expect(yearsText({ y: [1890, 1900], dt: 'circa 1895' }, 'en')).toBe('ca. 1895');
  });
  it("writes a range of 'about' years once with 'ca.'", () => {
    expect(yearsText({ y: [1856, 1879], dt: 'ca. 1861 - ca. 1874' }, 'nl')).toBe('ca. 1861–1874');
    expect(yearsText({ y: [1775, 1810], dt: 'ca. 1780-1805' }, 'nl')).toBe('ca. 1780–1805');
  });
  it('ignores the wording when it does not say about', () => {
    expect(yearsText({ y: [1893, 1893], dt: '1893' }, 'nl')).toBe('1893');
    expect(yearsText({ y: [1862, 1874], dt: 'tussen 1862 en 1874' }, 'nl')).toBe('1862–1874');
    expect(yearsText({ y: [1922, 1922], dt: '1922-05-13' }, 'nl')).toBe('1922');
  });
  it('falls back on the years of the index when the wording names no year in their range', () => {
    expect(yearsText({ y: [1890, 1900], dt: 'ca.' }, 'nl')).toBe('ca. 1890–1900');
    expect(yearsText({ y: [1890, 1900], dt: 'circa eind negentiende eeuw' }, 'nl')).toBe('ca. 1890–1900');
    expect(yearsText({ y: [1890, 1900], dt: 'ca. 1795 (afdruk)' }, 'nl')).toBe('ca. 1890–1900');
  });
  it('does not read initials or the end of a word as about', () => {
    expect(yearsText({ y: [1890, 1900], dt: 'J.C. 1895' }, 'nl')).toBe('1890–1900');
    expect(yearsText({ y: [1890, 1900], dt: 'Amerika 1895' }, 'nl')).toBe('1890–1900');
  });
});

describe('periodText', () => {
  it('writes a period with a dash, the same in both languages', () => {
    expect(periodText({ from: 1900, to: 1925 })).toBe('1900–1925');
  });
});

describe('pictureUrl', () => {
  it('gives a Commons picture at the next allowed width', () => {
    expect(COMMONS_WIDTHS).toEqual([500, 960, 1280, 1920, 3840]);
    const at = (w: number): string | undefined => pictureUrl(commons, w, PICTURES_OFF);
    const base = COMMONS_TH.replace('?width=500', '');
    expect(at(180)).toBe(`${base}?width=500`);
    expect(at(500)).toBe(`${base}?width=500`);
    expect(at(501)).toBe(`${base}?width=960`);
    expect(at(1000)).toBe(`${base}?width=1280`);
    expect(at(1280.4)).toBe(`${base}?width=1920`);
    expect(at(2000)).toBe(`${base}?width=3840`);
    expect(at(9000)).toBe(`${base}?width=3840`);
  });
  it('gives a Rijksmuseum picture at the width asked, never wider than the picture is', () => {
    expect(pictureUrl(rijks, 640, PICTURES_OFF)).toBe('https://iiif.micr.io/mkyFo/full/640,/0/default.jpg');
    expect(pictureUrl(rijks, 399.2, PICTURES_OFF)).toBe('https://iiif.micr.io/mkyFo/full/400,/0/default.jpg');
    expect(pictureUrl(rijks, 3000, PICTURES_OFF)).toBe('https://iiif.micr.io/mkyFo/full/2010,/0/default.jpg');
    expect(pictureUrl({ ...rijks, w: undefined, h: undefined }, 3000, PICTURES_OFF)).toBe('https://iiif.micr.io/mkyFo/full/3000,/0/default.jpg');
  });
  it('never gives the print file', () => {
    for (const img of [commons, rijks, joined]) {
      for (const width of [1, 300, 500, 960, 1500, 4000, 10000, Number.NaN, -5]) {
        const url = pictureUrl(img, width, PICTURES_ON);
        expect(url, `${img.id} at ${width}`).toBeDefined();
        expect(url).not.toBe(img.pu);
        expect(url).not.toContain('/full/max/');
        expect(url).not.toContain('upload.wikimedia.org');
      }
    }
  });
  it('works from the print file when the index has no small picture, still without giving the print file', () => {
    expect(pictureUrl({ ...commons, th: undefined }, 300, PICTURES_OFF)).toBe(COMMONS_TH);
    expect(pictureUrl({ ...rijks, th: undefined }, 300, PICTURES_OFF)).toBe('https://iiif.micr.io/mkyFo/full/300,/0/default.jpg');
    expect(pictureUrl(image({ g: 1, pu: 'https://example.org/big.jpg' }), 300, PICTURES_OFF)).toBeUndefined();
  });
  it('gives an archive picture of group 2 only with the switch on and a picture address', () => {
    expect(pictureUrl(archive2, 300, PICTURES_ON)).toBe('https://pictures.invalid/small/51673273-4e09-09b4-5f29-5dfbb45e20c0.jpg');
    expect(pictureUrl(archive2, 1200, PICTURES_ON)).toBe('https://pictures.invalid/small/51673273-4e09-09b4-5f29-5dfbb45e20c0.jpg');
    expect(pictureUrl(archive2, 300, PICTURES_OFF)).toBeUndefined();
    expect(pictureUrl(archive2, 300, { ...PICTURES_ON, archivePictureTemplate: '' })).toBeUndefined();
    expect(pictureUrl(archive2, 300, { ...PICTURES_ON, archivePictures: false })).toBeUndefined();
    expect(pictureUrl({ ...archive2, au: undefined }, 300, PICTURES_ON)).toBeUndefined();
  });
  it('never asks for the 640 × 480 file, and not for a picture address without a place for the code', () => {
    expect(pictureUrl(archive2, 300, { ...PICTURES_ON, archivePictureTemplate: 'https://pictures.invalid/thumb/640x480/{uuid}.jpg' })).toBeUndefined();
    expect(pictureUrl(archive2, 300, { ...PICTURES_ON, archivePictureTemplate: 'https://pictures.invalid/thumb/fixed.jpg' })).toBeUndefined();
    expect(pictureUrl(archive2, 300, { ...PICTURES_ON, archivePictureTemplate: 'http://pictures.invalid/thumb/{uuid}.jpg' })).toBeUndefined();
  });
  it('gives nothing for group 3, whatever the record carries', () => {
    expect(pictureUrl(archive3, 300, PICTURES_ON)).toBeUndefined();
    expect(pictureUrl({ ...archive3, au: 'abc', th: COMMONS_TH }, 300, PICTURES_ON)).toBeUndefined();
  });
  it('gives the Commons picture for an archive record that shows its Commons copy', () => {
    expect(pictureUrl(joined, 400, PICTURES_OFF)).toBe(joined.th);
  });
  it('gives another https picture as it is, but never one on a host of the archive', () => {
    expect(pictureUrl(image({ g: 1, th: 'https://example.org/small.jpg' }), 300, PICTURES_OFF)).toBe('https://example.org/small.jpg');
    expect(pictureUrl(image({ g: 1, th: 'http://example.org/small.jpg' }), 300, PICTURES_OFF)).toBeUndefined();
    for (const host of ARCHIVE_HOSTS) {
      expect(pictureUrl(image({ g: 1, th: `https://${host}/x/small.jpg` }), 300, PICTURES_ON), host).toBeUndefined();
    }
  });
});

describe('isArchiveAddress', () => {
  it('knows the six hosts of the archive and their sub-hosts', () => {
    expect(ARCHIVE_HOSTS).toEqual(['archief.amsterdam', 'beta.archief.amsterdam', 'images.memorix.nl', 'beeldbank.amsterdam.nl', 'stadsarchief.amsterdam.nl', 'www.amsterdam.nl']);
    expect(isArchiveAddress('https://archief.amsterdam/beeldbank/detail/abc')).toBe(true);
    expect(isArchiveAddress('http://beeldbank.amsterdam.nl/afbeelding/010097015134')).toBe(true);
    expect(isArchiveAddress('https://www.archief.amsterdam/x')).toBe(true);
    expect(isArchiveAddress('https://images.memorix.nl/ams/thumb/250x250/abc.jpg')).toBe(true);
    expect(isArchiveAddress('https://commons.wikimedia.org/wiki/File:A.jpg')).toBe(false);
    expect(isArchiveAddress('https://notarchief.amsterdam.example/x')).toBe(false);
    expect(isArchiveAddress('not an address')).toBe(false);
  });
});

describe('sourceLink', () => {
  const none: Settings = { ...DEFAULT_SETTINGS, archiveLink: 'none' };
  const afbeelding: Settings = { ...DEFAULT_SETTINGS, archiveLink: 'afbeelding' };
  const detail: Settings = { ...DEFAULT_SETTINGS, archiveLink: 'detail' };

  it('links a Commons picture to its Commons page, by the page number when the index has it', () => {
    expect(sourceLink(commons, none)).toEqual({ href: 'https://commons.wikimedia.org/wiki/Special:Redirect/page/47956930', label: 'Wikimedia Commons' });
  });
  it('works out the Commons page from the picture when the page number is missing', () => {
    expect(sourceLink({ ...commons, cp: undefined, u: undefined }, none)).toEqual({ href: 'https://commons.wikimedia.org/wiki/File:Dijksgracht_%28links%29_Jacob_Olie_%28max_res%29.jpg', label: 'Wikimedia Commons' });
    const textOnly = image({ s: 'commons-saa', g: 3, u: 'https://commons.wikimedia.org/wiki/File:Buslijn_30_van_het_GVB_naar_Holysloot.jpg' });
    expect(sourceLink(textOnly, none)).toEqual({ href: textOnly.u, label: 'Wikimedia Commons' });
  });
  it('links an archive record that shows its Commons copy to Commons, in every setting', () => {
    for (const s of [none, afbeelding, detail]) {
      expect(sourceLink({ ...joined, cp: 63290493 }, s)).toEqual({ href: 'https://commons.wikimedia.org/wiki/Special:Redirect/page/63290493', label: 'Wikimedia Commons' });
      expect(sourceLink(joined, s)?.href).toBe('https://commons.wikimedia.org/wiki/File:Jan_van_der_Heijden_%281637-1712%29%2C_Afb_010097015134.jpg');
    }
  });
  it('links a Rijksmuseum image to its record', () => {
    expect(sourceLink(rijks, none)).toEqual({ href: 'https://id.rijksmuseum.nl/200921691', label: 'Rijksmuseum' });
  });
  it('gives no link to an archive record while the setting is "none"', () => {
    expect(sourceLink(archive2, none)).toBeUndefined();
    expect(sourceLink(archive3, none)).toBeUndefined();
  });
  it('links an archive record by its image number with "afbeelding": the address of the 2018 copy', () => {
    expect(sourceLink(archive2, afbeelding)).toEqual({ href: 'http://beeldbank.amsterdam.nl/afbeelding/A04139001034', label: 'Stadsarchief Amsterdam' });
    expect(sourceLink({ ...archive3, u: undefined }, afbeelding)).toEqual({ href: 'http://beeldbank.amsterdam.nl/afbeelding/010107001076', label: 'Stadsarchief Amsterdam' });
    expect(sourceLink({ ...archive3, u: undefined, an: undefined }, afbeelding)).toBeUndefined();
  });
  it('links an archive record by its picture code with "detail", and not at all without a code', () => {
    expect(sourceLink(archive2, detail)).toEqual({ href: 'https://archief.amsterdam/beeldbank/detail/51673273-4e09-09b4-5f29-5dfbb45e20c0', label: 'Stadsarchief Amsterdam' });
    expect(sourceLink(archive3, detail)).toBeUndefined();
  });
  it('links a record of another collection to its own page, never to a host of the archive', () => {
    const museum = image({ s: 'adamnet-am', c: 'Amsterdam Museum', u: 'http://hdl.handle.net/11259/collection.3537' });
    expect(sourceLink(museum, none)).toEqual({ href: 'http://hdl.handle.net/11259/collection.3537', label: 'Amsterdam Museum' });
    expect(sourceLink(image({ s: 'adamnet-nha', u: 'https://hdl.handle.net/21.12102/5c30' }), none)?.label).toBe('Noord-Hollands Archief');
    expect(sourceLink(image({ s: 'adamnet-iisg', u: 'https://iisg.amsterdam/id/item/1000859' }), none)?.label).toBe('Internationaal Instituut voor Sociale Geschiedenis');
    expect(sourceLink(image({ s: 'adamnet-am', u: 'https://archief.amsterdam/x' }), none)).toBeUndefined();
    expect(sourceLink(image({ s: 'adamnet-am' }), none)).toBeUndefined();
    expect(sourceLink(image({ s: 'rijksmuseum', g: 1, u: 'javascript:alert(1)' }), none)).toBeUndefined();
  });
});
