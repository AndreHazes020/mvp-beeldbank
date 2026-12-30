/**
 * A quiet grey shape that holds the place of something that is still loading, so the page does
 * not jump when it arrives.
 *
 *   <Skeleton />                               a line of text
 *   <Skeleton width="40%" />                   a shorter line
 *   <Skeleton shape="picture" ratio={4 / 3} /> a picture
 *   <Skeleton shape="card" />                  a whole card: picture and two lines
 *
 * Screen readers skip it: say "loading" once, in words, near the list (`state.loading`).
 */
import type { CSSProperties } from 'react';

export interface SkeletonProps {
  shape?: 'line' | 'picture' | 'card';
  /** Width of a line, as CSS (default the whole row). */
  width?: string;
  /** Width divided by height of a picture. Default 4 / 3. */
  ratio?: number;
}

export function Skeleton({ shape = 'line', width, ratio = 4 / 3 }: SkeletonProps) {
  if (shape === 'card') {
    return (
      <span className="skeleton-card" data-shape="card" aria-hidden="true">
        <span className="skeleton" data-shape="picture" style={{ aspectRatio: String(ratio) }} />
        <span className="skeleton" data-shape="line" style={{ width: '85%' }} />
        <span className="skeleton" data-shape="line" style={{ width: '45%' }} />
      </span>
    );
  }
  const style: CSSProperties = shape === 'picture' ? { aspectRatio: String(ratio) } : width === undefined ? {} : { width };
  return <span className="skeleton" data-shape={shape} aria-hidden="true" style={style} />;
}
