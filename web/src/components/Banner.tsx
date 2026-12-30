/**
 * The line at the top of every page: this is a prototype, orders are tests, and the site is not
 * the archive's. App shows it; a page that App does not draw must show it too.
 */
import type { ReactNode } from 'react';
import { useT } from '../i18n/index.ts';

export function Banner({ children }: { children?: ReactNode }) {
  const t = useT();
  return (
    <p className="banner" role="note" data-slot="banner">
      {children ?? t('banner.text')}
    </p>
  );
}
