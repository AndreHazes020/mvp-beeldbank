/**
 * A small mark on a card or in a list.
 *
 *   <Badge kind="sale" />               "Als print te bestellen", with the little red frame
 *   <Badge>verdwenen straat</Badge>     a quiet word: grey, no colour
 *
 * The sale badge is the only place besides the red button where the accent colour says "print".
 * Never put it on a sensitive image (rule 12).
 */
import type { ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { Icon } from './Icon.tsx';

export interface BadgeProps {
  kind?: 'sale' | 'quiet';
  /** Other words than the usual ones. */
  children?: ReactNode;
}

export function Badge({ kind = 'quiet', children }: BadgeProps) {
  const t = useT();
  return (
    <span className="badge" data-kind={kind}>
      {kind === 'sale' && <Icon name="frame" size={14} />}
      {children ?? (kind === 'sale' ? t('badge.sale') : null)}
    </span>
  );
}
