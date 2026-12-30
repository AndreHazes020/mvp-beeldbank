/**
 * One image in a list.
 *
 *   <Card title={img.t} picture={pictureUrl(img, 200, settings)} ratio={img.w / img.h}
 *         meta="Jacob Olie, 1894" where="op dit adres, 40 m"
 *         forSale href={stateToUrl(...)} onOpen={(e) => { e.preventDefault(); openImage(img.id); }} />
 *
 * `forSale` makes it a framed picture: a white mat, a thin dark frame, the shadow of the frame
 * on the wall, and the badge. Every other image is plain: the picture straight on the paper.
 * A sensitive image is never `forSale` here, whatever its rights (rule 12).
 *
 * The whole card is one link (with `href`) or one button (with only `onOpen`). The title is the
 * text of the picture, and is marked as Dutch because titles stay in the source's language.
 * When the picture does not load, a quiet block says so and the card still works.
 *
 * The card is as wide as the room it gets; put cards in an element with the class `card-grid`.
 * Other props (`onPointerEnter`, `onFocus`, `id`, ...) go to the outer element.
 */
import { useEffect, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { Badge } from './Badge.tsx';
import { Icon } from './Icon.tsx';

export interface CardProps extends Omit<ComponentProps<'article'>, 'title' | 'children'> {
  title: string;
  /** The language of the title. Default Dutch. */
  titleLang?: string;
  /** The address of the picture, from `pictureUrl`. Leave it out when there is none to show. */
  picture?: string;
  /** Width divided by height of the picture, so the list does not jump while it loads. Default 4 / 3. */
  ratio?: number;
  /** A line under the title: maker and year. */
  meta?: ReactNode;
  /** A second line: where it is ("op dit adres, 40 m", "ergens in deze straat"). */
  where?: ReactNode;
  forSale?: boolean;
  /** The image's own address. */
  href?: string;
  /** Called on a click or Enter. With `href`, call `preventDefault()` to open the image in place. */
  onOpen?: (event: MouseEvent<HTMLElement>) => void;
  /** The map points at this card (the store's `hover`). */
  active?: boolean;
}

export function Card({ title, titleLang = 'nl', picture, ratio = 4 / 3, meta, where, forSale = false, href, onOpen, active = false, className, ...rest }: CardProps) {
  const t = useT();
  const [failed, setFailed] = useState<string | undefined>(undefined);
  // A new address gets a new chance.
  useEffect(() => setFailed(undefined), [picture]);
  const broken = picture !== undefined && failed === picture;

  const inside = (
    <>
      <span className="card-frame">
        <span className="card-picture" style={{ aspectRatio: String(ratio) }} data-empty={picture === undefined || broken ? 'true' : undefined}>
          {picture !== undefined && !broken && (
            <img src={picture} alt={title} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(picture)} />
          )}
          {broken && (
            <span className="card-missing">
              <Icon name="frame" size={18} />
              {t('card.pictureMissing')}
            </span>
          )}
        </span>
      </span>
      <span className="card-caption">
        {forSale && <Badge kind="sale" />}
        <span className="card-title" lang={titleLang}>
          {title}
        </span>
        {meta !== undefined && meta !== null && <span className="card-meta">{meta}</span>}
        {where !== undefined && where !== null && <span className="card-where">{where}</span>}
      </span>
    </>
  );

  return (
    <article {...rest} className={className === undefined ? 'card' : `card ${className}`} data-for-sale={forSale ? 'true' : 'false'} data-active={active ? 'true' : undefined}>
      {href !== undefined ? (
        <a className="card-link" href={href} onClick={onOpen}>
          {inside}
        </a>
      ) : onOpen !== undefined ? (
        <button type="button" className="card-link" onClick={onOpen}>
          {inside}
        </button>
      ) : (
        <span className="card-link">{inside}</span>
      )}
    </article>
  );
}
