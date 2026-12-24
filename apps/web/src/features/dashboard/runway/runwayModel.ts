import type { CredentialQuota, CredentialQuotaWindow } from '../credentialQuotaModel';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How far back the burn rate looks, in hours: a day evens out busy and quiet hours. */
export const BURN_WINDOW_HOURS = 24;

/** How far ahead the forecast runs, in days. */
export const AHEAD_DAYS = [7, 14] as const;
export type AheadDays = (typeof AHEAD_DAYS)[number];

/** Recorded history shown before now; also the longest burn basis. */
export const RUNWAY_PAST_MS = 3 * DAY;
export const RUNWAY_STEP_MS = 30 * MINUTE;
/**
 * Recorded history comes back as the last point in each slice this wide. Narrow
 * slices keep the earliest record close to when it was taken, which the burn
 * rate's coverage is measured from.
 */
export const HISTORY_BUCKET_MS = 10 * MINUTE;
/** With less recorded history than this, there is no burn rate to project. */
export const MIN_HISTORY_MS = HOUR;

export type RunwayPeriod = 'weekly' | 'monthly';

export interface QuotaHistoryPoint {
  atMs: number;
  usedPercent: number;
}

export interface RunwayAccountInput {
  id: string;
  label: string;
  usedPercent: number;
  /** Null when the provider gives no upcoming reset. */
  resetAtMs: number | null;
  period: RunwayPeriod;
  /** One cycle's length when the provider gives it; otherwise `period` decides. */
  periodMs: number | null;
  /** Recorded points for this window, oldest first. */
  history: readonly QuotaHistoryPoint[];
}

export interface RunwayPoint {
  atMs: number;
  /** Quota left across the provider's accounts, in account-percent. */
  left: number;
}

export interface RunwayAccount {
  id: string;
  label: string;
  left: number;
  resetAtMs: number | null;
  /** When this account runs out before its own next reset; null if it does not. */
  dryAtMs: number | null;
}

export interface EmptyZone {
  fromMs: number;
  /** When quota comes back; null when it is still empty at the end of the forecast. */
  toMs: number | null;
}

export interface ProviderRunway {
  startMs: number;
  endMs: number;
  capacity: number;
  left: number;
  /** Account-percent per hour; null when there is too little recorded history. */
  burnPerHour: number | null;
  past: RunwayPoint[];
  forecast: RunwayPoint[];
  empty: EmptyZone[];
  nextReset: { accountId: string; label: string; atMs: number; gain: number } | null;
  accounts: RunwayAccount[];
}

export interface RunwayOptions {
  nowMs: number;
  aheadDays: AheadDays;
}

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

export const nextResetAfter = (period: RunwayPeriod, atMs: number, periodMs: number | null = null) => {
  if (periodMs && periodMs > 0) return atMs + periodMs;
  if (period === 'weekly') return atMs + 7 * DAY;
  const next = new Date(atMs);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.getTime();
};

/** The account's used percentage at each recorded point, ending with its current value now. */
const timeline = (account: RunwayAccountInput, nowMs: number): QuotaHistoryPoint[] => [
  ...account.history.filter((point) => point.atMs < nowMs),
  { atMs: nowMs, usedPercent: account.usedPercent },
];

/**
 * Quota one account used since `fromMs`, and when the record it is measured from starts.
 * A drop in the used percentage is a reset: the new value is what was used since.
 * When readings straddle `fromMs`, only the share of that stretch inside the window
 * counts, as if usage ran evenly between them; quota is only saved while a dashboard
 * is open, so a stretch can span a whole night.
 */
function consumedSince(points: readonly QuotaHistoryPoint[], fromMs: number) {
  const first = points.findIndex((point) => point.atMs > fromMs);
  if (first < 0) return null;
  const delta = (from: QuotaHistoryPoint, to: QuotaHistoryPoint) => {
    const change = to.usedPercent - from.usedPercent;
    return change >= 0 ? change : to.usedPercent;
  };
  let used = 0;
  for (let index = first + 1; index < points.length; index += 1) {
    used += delta(points[index - 1], points[index]);
  }
  if (first === 0) {
    if (points.length === 1) return null;
    return { used, fromMs: points[0].atMs };
  }
  const before = points[first - 1];
  const after = points[first];
  const inside = (after.atMs - fromMs) / (after.atMs - before.atMs);
  return { used: used + delta(before, after) * inside, fromMs };
}

/** Quota the accounts used per hour over the last `burnHours`, or null without enough record. */
export function burnRate(
  accounts: readonly RunwayAccountInput[],
  nowMs: number,
  burnHours: number
): number | null {
  const fromMs = nowMs - burnHours * HOUR;
  let used = 0;
  let coveredFromMs = nowMs;
  for (const account of accounts) {
    const consumed = consumedSince(timeline(account, nowMs), fromMs);
    if (!consumed) continue;
    used += consumed.used;
    coveredFromMs = Math.min(coveredFromMs, consumed.fromMs);
  }
  const coveredMs = nowMs - coveredFromMs;
  return coveredMs < MIN_HISTORY_MS ? null : used / (coveredMs / HOUR);
}

/** Recorded quota left across the accounts, at every recorded time in the past window. */
function pastSeries(accounts: readonly RunwayAccountInput[], nowMs: number): RunwayPoint[] {
  const fromMs = nowMs - RUNWAY_PAST_MS;
  const lines = accounts.map((account) => timeline(account, nowMs));
  const times = [
    ...new Set(lines.flatMap((line) => line.map((point) => point.atMs)).filter((at) => at >= fromMs)),
  ].sort((a, b) => a - b);
  const cursors = lines.map(() => 0);
  return times.map((atMs) => {
    let left = 0;
    lines.forEach((line, index) => {
      while (cursors[index] + 1 < line.length && line[cursors[index] + 1].atMs <= atMs) {
        cursors[index] += 1;
      }
      // Before an account's first record, its earliest known value stands in.
      left += 100 - clampPercent(line[cursors[index]].usedPercent);
    });
    return { atMs, left };
  });
}

/**
 * Projects a provider's pooled quota forward at a flat burn rate. The rate is
 * spread over the accounts that still have quota, as the proxy spreads requests,
 * and each account refills at its own reset.
 */
export function buildProviderRunway(
  accounts: readonly RunwayAccountInput[],
  options: RunwayOptions
): ProviderRunway {
  const { nowMs } = options;
  const endMs = nowMs + options.aheadDays * DAY;
  const burnPerHour = burnRate(accounts, nowMs, BURN_WINDOW_HOURS);
  const state = accounts.map((account) => ({
    account,
    left: 100 - clampPercent(account.usedPercent),
    resetAtMs: account.resetAtMs ?? Number.POSITIVE_INFINITY,
    dryAtMs: null as number | null,
  }));
  const pool = () => state.reduce((sum, item) => sum + item.left, 0);
  const left = pool();

  let nextReset: ProviderRunway['nextReset'] = null;
  const forecast: RunwayPoint[] = [];
  const empty: EmptyZone[] = [];
  if (burnPerHour !== null) {
    forecast.push({ atMs: nowMs, left });
    const perStep = burnPerHour * (RUNWAY_STEP_MS / HOUR);
    for (let atMs = nowMs + RUNWAY_STEP_MS; atMs <= endMs; atMs += RUNWAY_STEP_MS) {
      for (const item of state) {
        while (atMs >= item.resetAtMs) {
          // The first reset to land is the one the "next reset" headline describes.
          if (!nextReset) {
            nextReset = {
              accountId: item.account.id,
              label: item.account.label,
              atMs: item.resetAtMs,
              gain: 100 - item.left,
            };
          }
          item.left = 100;
          item.resetAtMs = nextResetAfter(item.account.period, item.resetAtMs, item.account.periodMs);
        }
      }
      let remaining = perStep;
      for (let pass = 0; pass < state.length && remaining > 1e-9; pass += 1) {
        const live = state.filter((item) => item.left > 1e-9);
        if (live.length === 0) break;
        const share = remaining / live.length;
        remaining = 0;
        for (const item of live) {
          const taken = Math.min(item.left, share);
          item.left -= taken;
          remaining += share - taken;
          if (
            item.left <= 1e-9 &&
            item.dryAtMs === null &&
            (item.account.resetAtMs === null || atMs < item.account.resetAtMs)
          ) {
            item.dryAtMs = atMs;
          }
        }
      }
      const total = pool();
      const last = empty[empty.length - 1];
      if (total <= 1e-6) {
        if (!last || last.toMs !== null) empty.push({ fromMs: atMs, toMs: null });
      } else if (last && last.toMs === null) {
        last.toMs = atMs;
      }
      forecast.push({ atMs, left: total });
    }
  }
  if (!nextReset) {
    const soonest = accounts
      .filter((account) => account.resetAtMs !== null && account.resetAtMs > nowMs)
      .sort((a, b) => (a.resetAtMs ?? 0) - (b.resetAtMs ?? 0))[0];
    if (soonest?.resetAtMs) {
      nextReset = {
        accountId: soonest.id,
        label: soonest.label,
        atMs: soonest.resetAtMs,
        gain: clampPercent(soonest.usedPercent),
      };
    }
  }

  return {
    startMs: nowMs - RUNWAY_PAST_MS,
    endMs,
    capacity: accounts.length * 100,
    left,
    burnPerHour,
    past: pastSeries(accounts, nowMs),
    forecast,
    empty,
    nextReset,
    accounts: state.map((item) => ({
      id: item.account.id,
      label: item.account.label,
      left: 100 - clampPercent(item.account.usedPercent),
      resetAtMs: item.account.resetAtMs,
      dryAtMs: item.dryAtMs,
    })),
  };
}

/** One quota a provider's accounts can be forecast on. */
export interface RunwayScope {
  key: string;
  /**
   * The scope's name, such as "Fable" or "Vibe Code"; empty for the account-wide
   * weekly limit and for xAI's credits, which the view names.
   */
  label: string;
  period: RunwayPeriod;
}

/** The window of `quota` that a scope forecasts. */
export function windowForScope(
  quota: CredentialQuota,
  scope: RunwayScope
): CredentialQuotaWindow | null {
  if (scope.key === 'weekly') return quota.weekly;
  if (scope.key === 'credits') return quota.extra?.kind === 'credits' ? quota.extra : null;
  if (scope.key.startsWith('scoped:')) {
    return quota.extra?.kind === 'scoped_weekly' && `scoped:${quota.extra.scope}` === scope.key
      ? quota.extra
      : null;
  }
  return quota.monthly.find((window) => `monthly:${window.scope}` === scope.key) ?? null;
}

/**
 * The scopes a provider's accounts share: the weekly limit first, then xAI's
 * credits, then scoped and monthly ones.
 */
export function listRunwayScopes(quotas: readonly CredentialQuota[]): RunwayScope[] {
  const scopes = new Map<string, RunwayScope>();
  if (quotas.some((quota) => quota.weekly)) {
    scopes.set('weekly', { key: 'weekly', label: '', period: 'weekly' });
  }
  if (quotas.some((quota) => quota.extra?.kind === 'credits')) {
    scopes.set('credits', { key: 'credits', label: '', period: 'weekly' });
  }
  for (const quota of quotas) {
    if (quota.extra?.kind === 'scoped_weekly') {
      const key = `scoped:${quota.extra.scope}`;
      scopes.set(key, { key, label: quota.extra.scope, period: 'weekly' });
    }
  }
  for (const quota of quotas) {
    for (const window of quota.monthly) {
      const key = `monthly:${window.scope}`;
      scopes.set(key, { key, label: window.scope, period: 'monthly' });
    }
  }
  return [...scopes.values()];
}

/** The provider whose quota runs out first, and when. */
export function firstToRunOut<T extends { runway: ProviderRunway }>(
  providers: readonly T[]
): { provider: T; atMs: number } | null {
  let first: { provider: T; atMs: number } | null = null;
  for (const provider of providers) {
    const atMs = provider.runway.empty[0]?.fromMs;
    if (atMs !== undefined && (!first || atMs < first.atMs)) first = { provider, atMs };
  }
  return first;
}
