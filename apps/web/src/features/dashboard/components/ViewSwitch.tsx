import { useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { DASHBOARD_VIEWS, type DashboardView } from '../dashboardViews';
import { FOOTPRINT } from './timelineChart';
import styles from '../DashboardPage.module.scss';


const TITLE_KEYS: Record<DashboardView, string> = {
  usage: 'dashboard.usage_title',
  runway: 'dashboard.runway_title',
};

/** Switches the dashboard between its views; it stands in for the page title. */
export function ViewSwitch({
  view,
  onChange,
}: {
  view: DashboardView;
  onChange: (view: DashboardView) => void;
}) {
  const { t } = useTranslation();
  const refs = useRef<Partial<Record<DashboardView, HTMLButtonElement | null>>>({});
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = DASHBOARD_VIEWS[(DASHBOARD_VIEWS.indexOf(view) + 1) % DASHBOARD_VIEWS.length];
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <>
      <h1 className={styles.srOnly}>{t(TITLE_KEYS[view])}</h1>
      <div
        className={`${styles.tabs} ${styles.viewTabs}`}
        role="tablist"
        aria-label={t('dashboard.view_label')}
        {...FOOTPRINT}
      >
        {DASHBOARD_VIEWS.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={item === view}
            tabIndex={item === view ? 0 : -1}
            ref={(element) => {
              refs.current[item] = element;
            }}
            onClick={() => onChange(item)}
            onKeyDown={move}
          >
            {t(TITLE_KEYS[item])}
          </button>
        ))}
      </div>
    </>
  );
}
