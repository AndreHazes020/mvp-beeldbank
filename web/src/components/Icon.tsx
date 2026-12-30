/**
 * The icons of the app: thin ink lines on a 24 by 24 grid, in the colour of the text around
 * them. An icon is decoration unless it has a `label`: then it is a picture with that name.
 *
 *   <Icon name="search" />
 *   <Icon name="frame" size={16} label={t('badge.sale')} />
 *
 * A new icon goes in the list below: lines only (no fills), 1.6 wide, inside a margin of 3.
 */
import type { ReactNode } from 'react';

const ICONS = {
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  back: <path d="M19.5 12h-15M10.5 6l-6 6 6 6" />,
  forward: <path d="M4.5 12h15M13.5 6l6 6-6 6" />,
  left: <path d="M14.5 6l-6 6 6 6" />,
  right: <path d="M9.5 6l6 6-6 6" />,
  up: <path d="M6 14.5l6-6 6 6" />,
  down: <path d="M6 9.5l6 6 6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  locate: (
    <>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="1.4" />
      <path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s6.5-6.2 6.5-11a6.5 6.5 0 10-13 0c0 4.8 6.5 11 6.5 11z" />
      <circle cx="12" cy="10" r="2.3" />
    </>
  ),
  // A picture in its mat and frame: the mark of an image that can be ordered as a print.
  frame: (
    <>
      <rect x="4" y="3.5" width="16" height="17" />
      <rect x="8" y="7.5" width="8" height="9" />
    </>
  ),
  share: <path d="M12 15V4M8 7.5l4-4 4 4M6 11.5v7A1.5 1.5 0 007.5 20h9a1.5 1.5 0 001.5-1.5v-7" />,
  link: (
    <path d="M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1" />
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="1.5" />
      <path d="M5.5 15.5H5A1.5 1.5 0 013.5 14V5A1.5 1.5 0 015 3.5h9A1.5 1.5 0 0115.5 5v.5" />
    </>
  ),
  external: <path d="M14 4.5h5.5V10M19.5 4.5l-8 8M10 6.5H6A1.5 1.5 0 004.5 8v10A1.5 1.5 0 006 19.5h10a1.5 1.5 0 001.5-1.5v-4" />,
  mail: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" />
      <path d="M4 7l8 6 8-6" />
    </>
  ),
  bell: <path d="M6.5 16.5V11a5.5 5.5 0 0111 0v5.5l1.5 2H5zM10 20.5a2 2 0 004 0" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.7v.2" />
    </>
  ),
  warning: (
    <>
      <path d="M12 4l9 15.5H3z" />
      <path d="M12 10v4.5M12 16.8v.2" />
    </>
  ),
  retry: <path d="M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5V9H15" />,
  play: <path d="M8 5.5v13L18.5 12z" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  layers: <path d="M12 4l8.5 4.5L12 13 3.5 8.5zM3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5" />,
  filter: <path d="M4 7h16M7 12h10M10 17h4" />,
  list: <path d="M5 7h14M5 12h14M5 17h9" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

/** Every icon there is, for the design page and for tests. */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export interface IconProps {
  name: IconName;
  /** Width and height in pixels. Default 20. */
  size?: number;
  /** A name for screen readers. Leave it out when the icon sits next to words that say the same. */
  label?: string;
  className?: string;
}

export function Icon({ name, size = 20, label, className }: IconProps) {
  return (
    <svg
      className={className === undefined ? 'icon' : `icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      {ICONS[name]}
    </svg>
  );
}
