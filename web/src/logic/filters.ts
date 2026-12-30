/**
 * The two filters ("for sale only", "photos only") and the question "is there a picture to
 * show?", once on the marks the timeline carries per image and once on an image of the index.
 * Both forms give the same answer for the same image: counts come from the timeline, cards from
 * the index, and the two must agree.
 */
import type { IndexImage } from '../../../shared/index-format.ts';
import { FLAG, groupOf, KINDS } from '../../../shared/timeline-format.ts';
import type { Settings } from '../data/settings.ts';
import type { Filters } from '../store/types.ts';

const PHOTO = KINDS.indexOf('photo');
const POSTCARD = KINDS.indexOf('postcard');

/** Whether the small pictures of archive images (rights group 2) may show: the switch is on and there is an address to load them from. */
export function archivePicturesShown(s: Settings): boolean {
  return s.archivePictures && s.archivePictureTemplate !== '';
}

/** Whether an image of the timeline passes the filters. `kind` is its place in `KINDS`. */
export function passes(flags: number, kind: number, f: Filters): boolean {
  if (f.saleOnly && (flags & FLAG.sale) === 0) return false;
  if (f.photosOnly && kind !== PHOTO && kind !== POSTCARD) return false;
  return true;
}

/**
 * Whether an image of the timeline has a picture to show: its picture mark, and for an archive
 * image (group 2) also the setting "archive pictures" and an address for those pictures.
 */
export function hasPicture(flags: number, s: Settings): boolean {
  if ((flags & FLAG.picture) === 0) return false;
  const group = groupOf(flags);
  if (group === 3) return false;
  return group !== 2 || archivePicturesShown(s);
}

/** Whether an image of the index passes the filters. */
export function imagePasses(img: IndexImage, f: Filters): boolean {
  if (f.saleOnly && !img.fs) return false;
  if (f.photosOnly && img.k !== 'photo' && img.k !== 'postcard') return false;
  return true;
}

/** Whether an image of the index has a picture to show: the same rule as `hasPicture`. */
export function imageHasPicture(img: IndexImage, s: Settings): boolean {
  if (img.g === 3) return false;
  if (img.g === 2) return img.au !== undefined && archivePicturesShown(s);
  return img.th !== undefined || img.pu !== undefined;
}
