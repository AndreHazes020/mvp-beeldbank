/**
 * One calm line that says what is missing right now, while the rest of the page keeps working
 * (a file that did not load, a search service that is down). No red, no exclamation mark.
 *
 *   <Notice>{t('missing.maps')}</Notice>
 *   <Notice onRetry={() => load()}>{t('missing.cell')}</Notice>      with "Probeer opnieuw"
 *
 * For a `LoadError` the text is `t('missing.' + error.what)`. Screen readers hear the line once,
 * without being interrupted.
 */
import type { ReactNode } from 'react';
import { useT } from '../i18n/index.ts';

export interface NoticeProps {
  children: ReactNode;
  /** Shows a "try again" button that calls this. */
  onRetry?: () => void;
  /** Something else at the end of the line instead (a link, another button). */
  action?: ReactNode;
}

export function Notice({ children, onRetry, action }: NoticeProps) {
  const t = useT();
  return (
    <div className="notice" role="status">
      <span className="notice-text">{children}</span>
      {action}
      {onRetry !== undefined && (
        <button type="button" className="notice-action" onClick={onRetry}>
          {t('action.retry')}
        </button>
      )}
    </div>
  );
}
