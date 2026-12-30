/**
 * A round button with only an icon. `label` is what it does, in words: screen readers read it
 * and a mouse sees it as a tooltip.
 *
 *   <IconButton icon="close" label={t('action.close')} onClick={close} />
 *   <IconButton icon="locate" label={...} variant="float" />     on the map: paper with a shadow
 *   <IconButton icon="filter" label={...} pressed={on} />        a switch: says whether it is on
 *
 * It is always at least 44 px to hit, also at `size="sm"`, where only the drawing is smaller.
 */
import type { ComponentProps } from 'react';
import { Icon, type IconName } from './Icon.tsx';

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'aria-label' | 'title'> {
  icon: IconName;
  label: string;
  /** `plain`: no background until pointed at. `float`: a paper disc with a shadow, for on the map. */
  variant?: 'plain' | 'float';
  size?: 'md' | 'sm';
  /** Give it for a switch: true when on. */
  pressed?: boolean;
}

export function IconButton({ icon, label, variant = 'plain', size = 'md', pressed, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={className === undefined ? 'icon-button' : `icon-button ${className}`}
      data-variant={variant}
      data-size={size}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
    >
      <Icon name={icon} size={size === 'sm' ? 18 : 22} />
    </button>
  );
}
