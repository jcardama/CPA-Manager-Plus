import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { EChartsView } from '@/components/charts/EChartsView';
import { getAuthFileIcon, getTypeColor, getTypeLabel } from '@/features/authFiles/constants';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useAuthStore } from '@/stores';
import { HeaderStatus } from '../components/HeaderStatus';
import { createUsageFormatters, type UsageFormatters } from '../usageDashboardFormat';
import { isCoreDisconnected } from '../usageDashboardModel';
import pageStyles from '../DashboardPage.module.scss';
import { buildRunwayChart, type RunwayChartText } from './runwayChart';
import {
  AHEAD_DAYS,
  BURN_BASES,
  buildProviderRunway,
  firstToRunOut,
  listRunwayScopes,
  windowForScope,
  type AheadDays,
  type BurnBasis,
  type ProviderRunway,
  type RunwayAccountInput,
  type RunwayScope,
} from './runwayModel';
import { useRunwayData, type RunwayCredential, type RunwayHistory } from './useRunwayData';
import styles from './RunwayView.module.scss';

const HOUR = 3_600_000;

interface ProviderView {
  provider: string;
  label: string;
  color: string;
  icon: string | null;
  scopes: RunwayScope[];
  scope: RunwayScope;
  runway: ProviderRunway;
  fiveHourById: ReadonlyMap<string, number | null>;
}

function buildProviders(
  credentials: readonly RunwayCredential[],
  history: RunwayHistory,
  options: { nowMs: number; burnHours: BurnBasis; aheadDays: AheadDays },
  scopeByProvider: Readonly<Record<string, string>>,
  t: TFunction
): ProviderView[] {
  const groups = new Map<string, RunwayCredential[]>();
  for (const credential of credentials) {
    if (!credential.quota) continue;
    groups.set(credential.provider, [...(groups.get(credential.provider) ?? []), credential]);
  }
  const views: ProviderView[] = [];
  for (const [provider, members] of groups) {
    const scopes = listRunwayScopes(members.map((member) => member.quota!.quota));
    if (scopes.length === 0) continue;
    const scope = scopes.find((item) => item.key === scopeByProvider[provider]) ?? scopes[0];
    const fiveHourById = new Map<string, number | null>();
    const accounts: RunwayAccountInput[] = members.flatMap((member) => {
      const quota = member.quota!.quota;
      const window = windowForScope(quota, scope);
      if (!window) return [];
      fiveHourById.set(member.id, quota.fiveHour?.usedPercent ?? null);
      return [
        {
          id: member.id,
          label: member.label,
          usedPercent: window.usedPercent,
          resetAtMs: window.resetAtMs,
          period: scope.period,
          periodMs: window.periodMs,
          history: history.get(member.id)?.get(window.providerWindowId) ?? [],
        },
      ];
    });
    views.push({
      provider,
      label: getTypeLabel(t, provider),
      color: getTypeColor(provider, 'dark').text,
      icon: getAuthFileIcon(provider, 'dark'),
      scopes,
      scope,
      runway: buildProviderRunway(accounts, options),
      fiveHourById,
    });
  }
  return views.sort((a, b) => a.label.localeCompare(b.label));
}

/** "2d 16h" or "5h 20m" until `atMs`, as number and unit pairs. */
function durationParts(fromMs: number, atMs: number, t: TFunction): Array<[number, string]> {
  const hours = Math.max(0, (atMs - fromMs) / HOUR);
  if (hours < 48) {
    return [
      [Math.floor(hours), t('dashboard.runway_unit_h')],
      [Math.round((hours % 1) * 60), t('dashboard.runway_unit_m')],
    ];
  }
  return [
    [Math.floor(hours / 24), t('dashboard.runway_unit_d')],
    [Math.round(hours % 24), t('dashboard.runway_unit_h')],
  ];
}

const durationText = (fromMs: number, atMs: number, t: TFunction) =>
  durationParts(fromMs, atMs, t)
    .map(([value, unit]) => `${value}${unit}`)
    .join(' ');

const percent = (value: number) => `${Math.round(value)}%`;

const StatusIcon = ({ kind }: { kind: 'ok' | 'critical' | 'pending' }) =>
  kind === 'critical' ? (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 1 11 10.5H1Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M6 4.6v2.8M6 8.9v.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  ) : kind === 'ok' ? (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m3.8 6.1 1.5 1.5 2.9-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6 3.4V6l1.8 1.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );

function Tabs<T extends string | number>({
  label,
  items,
  value,
  render,
  onChange,
  className = '',
}: {
  label: string;
  items: readonly T[];
  value: T;
  render: (item: T) => string;
  onChange: (item: T) => void;
  className?: string;
}) {
  return (
    <div className={`${pageStyles.tabs} ${styles.inlineTabs} ${className}`} role="tablist" aria-label={label}>
      {items.map((item) => (
        <button
          key={String(item)}
          type="button"
          role="tab"
          aria-selected={item === value}
          onClick={() => onChange(item)}
        >
          {render(item)}
        </button>
      ))}
    </div>
  );
}

function ProviderSection({
  view,
  nowMs,
  burnHours,
  aheadDays,
  format,
  chartText,
  onScope,
}: {
  view: ProviderView;
  nowMs: number;
  burnHours: BurnBasis;
  aheadDays: AheadDays;
  format: UsageFormatters;
  chartText: RunwayChartText;
  onScope: (key: string) => void;
}) {
  const { t } = useTranslation();
  const { runway, scope } = view;
  const when = (ms: number) => `${format.weekday(ms)} ${format.dayOfMonth(ms)} ${format.time(ms)}`;
  const emptyAt = runway.empty[0]?.fromMs ?? null;
  const backAt = runway.empty[0]?.toMs ?? null;
  const status: 'ok' | 'critical' | 'pending' =
    runway.burnPerHour === null ? 'pending' : emptyAt !== null ? 'critical' : 'ok';
  const option = useMemo(
    () =>
      buildRunwayChart({
        runway,
        nowMs,
        color: view.color,
        format,
        text: chartText,
        formatAmount: percent,
      }),
    [chartText, format, nowMs, runway, view.color]
  );
  const accounts = [...runway.accounts].sort(
    (a, b) => (a.resetAtMs ?? Number.POSITIVE_INFINITY) - (b.resetAtMs ?? Number.POSITIVE_INFINITY)
  );
  const dryCount = accounts.filter((account) => account.dryAtMs !== null).length;
  const windowName =
    scope.period === 'monthly' ? t('dashboard.runway_window_monthly') : t('dashboard.runway_window_weekly');
  const burnLabel = t(`dashboard.runway_burn_${burnHours}`);

  return (
    <section className={styles.provider} aria-label={view.label}>
      <div className={styles.providerHead}>
        <h2>
          {view.icon ? <img src={view.icon} alt="" /> : <i className={styles.swatch} style={{ background: view.color }} />}
          {view.label}
        </h2>
        <span className={styles.meta}>
          {t('dashboard.runway_accounts', { count: runway.accounts.length })} · {windowName}
        </span>
        {view.scopes.length > 1 ? (
          <Tabs
            label={t('dashboard.runway_scope_label', { provider: view.label })}
            items={view.scopes.map((item) => item.key)}
            value={scope.key}
            render={(key) =>
              view.scopes.find((item) => item.key === key)?.label ||
              t(key === 'credits' ? 'dashboard.runway_credits' : 'dashboard.runway_all_models')
            }
            onChange={onScope}
            className={styles.scopeTabs}
          />
        ) : null}
        <span className={`${styles.status} ${styles[status]}`}>
          <StatusIcon kind={status} />
          {status === 'pending'
            ? t('dashboard.runway_status_pending')
            : status === 'critical'
              ? t('dashboard.runway_status_runs_out', { when: when(emptyAt!) })
              : t('dashboard.runway_status_covered', { days: aheadDays })}
        </span>
      </div>

      <div className={styles.facts}>
        <div>
          <div className={styles.label}>{t('dashboard.runway_left_now')}</div>
          <div className={styles.number}>
            {percent(runway.left)}
            <small>{t('dashboard.runway_of', { capacity: percent(runway.capacity) })}</small>
          </div>
        </div>
        <div>
          <div className={styles.label}>{t('dashboard.runway_burn_last', { basis: burnLabel })}</div>
          <div className={styles.value}>
            {runway.burnPerHour === null ? '—' : t('dashboard.runway_rate', { value: runway.burnPerHour.toFixed(1) })}
          </div>
          <div className={styles.sub}>
            {runway.burnPerHour === null || runway.accounts.length === 0
              ? t('dashboard.runway_rate_pending')
              : t('dashboard.runway_rate_per_account', {
                  value: (runway.burnPerHour / runway.accounts.length).toFixed(1),
                })}
          </div>
        </div>
        <div>
          <div className={styles.label}>{t('dashboard.runway_next_reset')}</div>
          <div className={styles.value}>{runway.nextReset ? `+${percent(runway.nextReset.gain)}` : '—'}</div>
          <div className={styles.sub}>
            {runway.nextReset ? `${runway.nextReset.label} · ${when(runway.nextReset.atMs)}` : ''}
          </div>
        </div>
        <div>
          <div className={styles.label}>{t('dashboard.runway_runs_out')}</div>
          <div className={`${styles.value} ${emptyAt !== null ? styles.critical : ''}`}>
            {status === 'pending'
              ? '—'
              : emptyAt !== null
                ? when(emptyAt)
                : t('dashboard.runway_not_within', { days: aheadDays })}
          </div>
          <div className={styles.sub}>
            {emptyAt !== null
              ? `${t('dashboard.runway_in', { duration: durationText(nowMs, emptyAt, t) })}${
                  backAt !== null ? ` · ${t('dashboard.runway_back', { when: when(backAt) })}` : ''
                }`
              : status === 'ok'
                ? t('dashboard.runway_at_this_burn')
                : ''}
          </div>
        </div>
      </div>

      <EChartsView
        className={styles.chart}
        option={option}
        ariaLabel={t('dashboard.runway_chart_label', { provider: view.label })}
      />
      {status === 'pending' ? <p className={styles.note}>{t('dashboard.runway_pending_note')}</p> : null}

      <details className={styles.accounts}>
        <summary>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="m3.5 2 3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          <span>{t('dashboard.runway_accounts_toggle')}</span>
          {dryCount > 0 ? t('dashboard.runway_dry_count', { count: dryCount }) : null}
        </summary>
        <div className={styles.accountHead}>
          <span>{t('dashboard.runway_col_account')}</span>
          <span>{t('dashboard.runway_col_left', { window: windowName })}</span>
          <span>{t('dashboard.runway_col_five_hour')}</span>
          <span>{t('dashboard.runway_col_resets')}</span>
          <span>{t('dashboard.runway_col_runs_dry')}</span>
        </div>
        {accounts.map((account) => {
          const fiveHour = view.fiveHourById.get(account.id);
          return (
            <div className={styles.account} key={account.id}>
              <span className={styles.name} title={account.label}>
                {account.label}
              </span>
              <span className={styles.meter}>
                <i>
                  <b style={{ width: `${account.left}%`, background: view.color }} />
                </i>
                <em>{percent(account.left)}</em>
              </span>
              <span>{fiveHour === null || fiveHour === undefined ? '—' : percent(fiveHour)}</span>
              <span>{account.resetAtMs === null ? '—' : when(account.resetAtMs)}</span>
              <span className={account.dryAtMs !== null ? styles.critical : ''}>
                {account.dryAtMs === null ? '—' : when(account.dryAtMs)}
              </span>
            </div>
          );
        })}
      </details>
    </section>
  );
}

/** Quota left per provider, projected forward at the recent burn rate. */
export function RunwayView({ viewSwitch }: { viewSwitch: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [refreshSignal, setRefreshSignal] = useState(0);
  const refresh = useCallback(async () => {
    setRefreshSignal((value) => value + 1);
  }, []);
  useHeaderRefresh(refresh);
  const disconnected = useAuthStore((state) => isCoreDisconnected(state.connectionStatus));
  const format = useMemo(() => createUsageFormatters(i18n.language), [i18n.language]);
  const data = useRunwayData(refreshSignal);
  const [burnHours, setBurnHours] = useState<BurnBasis>(3);
  const [aheadDays, setAheadDays] = useState<AheadDays>(14);
  const [scopeByProvider, setScopeByProvider] = useState<Record<string, string>>({});

  const providers = useMemo(
    () =>
      buildProviders(
        data.credentials,
        data.history,
        { nowMs: data.nowMs, burnHours, aheadDays },
        scopeByProvider,
        t
      ),
    [aheadDays, burnHours, data.credentials, data.history, data.nowMs, scopeByProvider, t]
  );
  const first = firstToRunOut(providers);
  const when = (ms: number) => `${format.weekday(ms)} ${format.dayOfMonth(ms)} ${format.time(ms)}`;
  const chartText = useMemo<RunwayChartText>(
    () => ({
      now: t('dashboard.axis_now'),
      recorded: t('dashboard.runway_tip_recorded'),
      projected: t('dashboard.runway_tip_projected'),
      left: t('dashboard.runway_tip_left'),
      allEmpty: t('dashboard.runway_tip_all_empty'),
      emptyAt: (moment) => t('dashboard.runway_chart_empty', { when: moment }),
    }),
    [t]
  );
  const credentialCount = providers.reduce((sum, view) => sum + view.runway.accounts.length, 0);
  const dataAsOf = `${format.weekday(data.nowMs)} ${format.dayMonth(data.nowMs)} ${format.time(data.nowMs)}`;

  return (
    <div className={pageStyles.page}>
      <div className={pageStyles.shell}>
        <HeaderStatus refreshSignal={refreshSignal} disconnected={disconnected} dataAsOf={dataAsOf} />
        <div className={styles.head}>
          {viewSwitch}
          <p className={pageStyles.scope}>
            {t('dashboard.runway_scope', { credentials: credentialCount, providers: providers.length })}
          </p>
          <div className={styles.controls}>
            <div className={styles.control}>
              {t('dashboard.runway_burn')}
              <Tabs
                label={t('dashboard.runway_burn_label')}
                items={BURN_BASES}
                value={burnHours}
                render={(hours) => t(`dashboard.runway_burn_${hours}`)}
                onChange={setBurnHours}
              />
            </div>
            <div className={styles.control}>
              {t('dashboard.runway_ahead')}
              <Tabs
                label={t('dashboard.runway_ahead_label')}
                items={AHEAD_DAYS}
                value={aheadDays}
                render={(days) => t('dashboard.runway_days', { days })}
                onChange={setAheadDays}
              />
            </div>
          </div>
        </div>

        {data.error ? (
          <p className={pageStyles.alert} role="alert">
            {data.error}
          </p>
        ) : null}

        {providers.length === 0 ? (
          <p className={styles.empty}>
            {data.ready && data.credentials.length === 0
              ? t('dashboard.runway_no_credentials')
              : t('dashboard.runway_loading')}
          </p>
        ) : (
          <>
            <section className={styles.band} aria-label={t('dashboard.runway_first_out')}>
              <div className={styles.kpis}>
                <div>
                  <div className={styles.label}>{t('dashboard.runway_first_out')}</div>
                  <div className={styles.hero}>
                    {first
                      ? durationParts(data.nowMs, first.atMs, t).map(([value, unit]) => (
                          <span key={unit}>
                            {value}
                            <small>{unit}</small>
                          </span>
                        ))
                      : t('dashboard.runway_none_out')}
                  </div>
                  <div className={styles.line}>
                    {first ? (
                      <>
                        <i className={styles.swatch} style={{ background: first.provider.color }} />{' '}
                        <b>{first.provider.label}</b> · {t('dashboard.runway_empty_at', { when: when(first.atMs) })}
                      </>
                    ) : (
                      t('dashboard.runway_none_out_line', { days: aheadDays })
                    )}
                  </div>
                </div>
                {providers.map((view) => {
                  const emptyAt = view.runway.empty[0]?.fromMs;
                  return (
                    <div key={view.provider}>
                      <div className={styles.label}>
                        <i className={styles.swatch} style={{ background: view.color }} />
                        {view.label}
                      </div>
                      <div className={styles.mid}>
                        {view.runway.burnPerHour === null
                          ? '—'
                          : emptyAt !== undefined
                            ? durationText(data.nowMs, emptyAt, t)
                            : t('dashboard.runway_over', { days: aheadDays })}
                      </div>
                      <div className={styles.line}>
                        {view.runway.burnPerHour === null
                          ? t('dashboard.runway_left_only', { left: percent(view.runway.left) })
                          : t('dashboard.runway_left_rate', {
                              left: percent(view.runway.left),
                              rate: t('dashboard.runway_rate', { value: view.runway.burnPerHour.toFixed(1) }),
                            })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {providers.map((view) => (
              <ProviderSection
                key={view.provider}
                view={view}
                nowMs={data.nowMs}
                burnHours={burnHours}
                aheadDays={aheadDays}
                format={format}
                chartText={chartText}
                onScope={(key) => setScopeByProvider((current) => ({ ...current, [view.provider]: key }))}
              />
            ))}
            <p className={styles.foot}>{t('dashboard.runway_footnote', { timeZone: format.timeZone })}</p>
          </>
        )}
      </div>
    </div>
  );
}
