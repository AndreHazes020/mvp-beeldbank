/**
 * A button with words on it.
 *
 *   <Button onClick={retry}>Probeer opnieuw</Button>                 the usual one: paper with an ink edge
 *   <Button variant="primary" size="lg">Lijst deze foto in</Button>  the red one
 *   <Button variant="quiet" icon="share">Deel</Button>               words only, for the least important action
 *   <Button href={link}>Bekijk bij de bron</Button>                  with an address it is a link that looks the same
 *
 * The red button is for one thing only: the step towards a print. A screen has at most one.
 * `busy` shows that the press is being worked on; the button cannot be pressed meanwhile.
 */
import type { ComponentProps, ReactNode } from 'react';
import { Icon, type IconName } from './Icon.tsx';

interface Look {
  variant?: 'primary' | 'secondary' | 'quiet';
  size?: 'md' | 'lg';
  /** An icon before the words. */
  icon?: IconName;
  /** An icon after the words. */
  iconAfter?: IconName;
  /** As wide as the room it is in. */
  block?: boolean;
  busy?: boolean;
  children: ReactNode;
}

export type ButtonProps =
  | (Look & Omit<ComponentProps<'button'>, 'children'> & { href?: undefined })
  | (Look & Omit<ComponentProps<'a'>, 'children'> & { href: string });

export function Button(props: ButtonProps) {
  const { variant = 'secondary', size = 'md', icon, iconAfter, block = false, busy = false, children, className, ...rest } = props;
  const shared = {
    className: className === undefined ? 'button' : `button ${className}`,
    'data-variant': variant,
    'data-size': size,
    'data-block': block ? 'true' : undefined,
    'aria-busy': busy ? true : undefined,
  };
  const inside = (
    <>
      {icon !== undefined && <Icon name={icon} size={size === 'lg' ? 22 : 18} />}
      <span className="button-text">{children}</span>
      {iconAfter !== undefined && <Icon name={iconAfter} size={size === 'lg' ? 22 : 18} />}
    </>
  );
  if (rest.href !== undefined) {
    return (
      <a {...(rest as ComponentProps<'a'>)} {...shared}>
        {inside}
      </a>
    );
  }
  const button = rest as ComponentProps<'button'>;
  return (
    <button type="button" {...button} {...shared} disabled={button.disabled === true || busy}>
      {inside}
    </button>
  );
}
