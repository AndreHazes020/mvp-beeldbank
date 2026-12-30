/**
 * Sharpness rule: which print sizes a picture is sharp enough for.
 *
 * The picture is scaled to fit inside the full size without cropping, and the frame turns with the
 * picture (a landscape picture gets a landscape frame). A size is offered when that gives at least
 * 150 pixels per inch.
 */
import type { SizeCode } from '../schema.ts';

/** Short and long side of each size, in centimetres. Smallest size first. */
export const SIZES_CM: Record<SizeCode, [number, number]> = {
  '20x30': [20, 30],
  '30x40': [30, 40],
  '50x70': [50, 70],
  '70x100': [70, 100],
};

/** A size passes at this many pixels per inch or more. */
export const MIN_PPI = 150;

const CM_PER_INCH = 2.54;
const SIZE_ORDER: SizeCode[] = ['20x30', '30x40', '50x70', '70x100'];

function isPixelCount(n: number | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * Pixels per inch of a picture of `width` x `height` pixels printed at `size`, fitted inside the
 * size without cropping. The side that fills the frame first decides, which is the larger of the
 * two ratios. 0 when width or height is not a positive number.
 */
export function ppiAt(width: number, height: number, size: SizeCode): number {
  if (!isPixelCount(width) || !isPixelCount(height)) return 0;
  const [shortCm, longCm] = SIZES_CM[size];
  const longPx = Math.max(width, height);
  const shortPx = Math.min(width, height);
  return Math.max(longPx / (longCm / CM_PER_INCH), shortPx / (shortCm / CM_PER_INCH));
}

/** The sizes that pass, smallest first. Missing width or height: no size passes. */
export function passingSizes(width?: number, height?: number): SizeCode[] {
  if (!isPixelCount(width) || !isPixelCount(height)) return [];
  return SIZE_ORDER.filter((size) => ppiAt(width, height, size) >= MIN_PPI);
}
