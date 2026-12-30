/**
 * A small round-ended button for a choice that sits in a row: a filter, a period, an example.
 *
 *   <Chip pressed={saleOnly} onPressedChange={(on) => setFilters({ saleOnly: on })}>...</Chip>   a filter: on or off
 *   <Chip selected={isThisPeriod} onClick={...}>rond 1900</Chip>                                   one of a row
 *   <Chip icon="pin" onClick={...}>Lindengracht</Chip>                                             a shortcut
 *
 * On: ink with paper letters, and a filter that is on also gets a tick, so the difference is not
 * colour alone. The accent colour is not used here.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Icon, type IconName } from './Icon.tsx';

export interface ChipProps extends Omit<ComponentProps<'button'>, 'children'> {
  /** Give it for a filter: true when the filter is on. */
  pressed?: boolean;
  onPressedChange?: (next: boolean) => void;
  /** The one of a row that is chosen now (a period button). */
  selected?: boolean;
  icon?: IconName;
  children: ReactNode;
}

export function Chip({ pressed, onPressedChange, selected, icon, children, className, onClick, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      {...rest}
      className={className === undefined ? 'chip' : `chip ${className}`}
      aria-pressed={pressed}
      aria-current={selected === true ? 'true' : undefined}
      data-on={pressed === true || selected === true ? 'true' : undefined}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && pressed !== undefined) onPressedChange?.(!pressed);
      }}
    >
      {pressed === true ? <Icon name="check" size={16} /> : icon !== undefined && <Icon name={icon} size={16} />}
      <span>{children}</span>
    </button>
  );
}
