import { describe, expect, it } from 'vitest';
import type { CredentialQuota, CredentialQuotaWindow } from '../credentialQuotaModel';
import {
  buildProviderRunway,
  burnRate,
  listRunwayScopes,
  windowForScope,
  type RunwayAccountInput,
} from './runwayModel';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 14, 0);

const account = (
  id: string,
  usedPercent: number,
  history: Array<[hoursAgo: number, used: number]>,
  resetInHours: number | null = null
): RunwayAccountInput => ({
  id,
  label: id,
  usedPercent,
  resetAtMs: resetInHours === null ? null : NOW + resetInHours * HOUR,
  period: 'weekly',
  periodMs: null,
  history: history.map(([hoursAgo, used]) => ({ atMs: NOW - hoursAgo * HOUR, usedPercent: used })),
});

describe('burn rate', () => {
  it('counts what was used over the recorded span, measuring from the last point before it', () => {
    const rate = burnRate([account('a', 22, [[3, 10], [2, 16]])], NOW, 3);
    expect(rate).toBeCloseTo(4);
  });

  it('treats a drop as a reset and counts what was used since', () => {
    const rate = burnRate([account('a', 7, [[2, 90], [1, 5]])], NOW, 3);
    expect(rate).toBeCloseTo(3.5);
  });

  it('counts only the share of a long gap between readings that falls inside the window', () => {
    // 20 points used across a 10-hour gap: the last 3 hours hold 6 of them.
    const rate = burnRate([account('a', 30, [[10, 10]])], NOW, 3);
    expect(rate).toBeCloseTo(2);
  });

  it('gives no rate when less than an hour is recorded', () => {
    expect(burnRate([account('a', 30, [[0.5, 20]])], NOW, 3)).toBeNull();
  });
});

describe('provider runway', () => {
  it('runs out when every account is empty and comes back at the next reset', () => {
    const runway = buildProviderRunway(
      [account('a', 50, [[10, 0]], 12), account('b', 50, [[10, 0]], 20)],
      { nowMs: NOW, aheadDays: 7 }
    );

    expect(runway.burnPerHour).toBeCloseTo(10);
    expect(runway.left).toBe(100);
    expect(runway.empty[0]).toEqual({ fromMs: NOW + 10 * HOUR, toMs: NOW + 12 * HOUR });
    expect(runway.nextReset).toMatchObject({ accountId: 'a', atMs: NOW + 12 * HOUR, gain: 100 });
    expect(runway.accounts.map((item) => item.dryAtMs)).toEqual([NOW + 10 * HOUR, NOW + 10 * HOUR]);
  });

  it('projects nothing without a burn rate', () => {
    const runway = buildProviderRunway([account('a', 40, [], 12)], {
      nowMs: NOW,
      aheadDays: 7,
    });

    expect(runway.burnPerHour).toBeNull();
    expect(runway.forecast).toEqual([]);
    expect(runway.empty).toEqual([]);
    expect(runway.nextReset).toMatchObject({ accountId: 'a', gain: 40 });
  });
});

describe('runway scopes', () => {
  const window = (
    kind: CredentialQuotaWindow['kind'],
    providerWindowId: string,
    scope = ''
  ): CredentialQuotaWindow => ({
    kind,
    providerWindowId,
    periodMs: null,
    scope,
    usedPercent: 10,
    level: 'normal',
    resetAtMs: null,
  });
  const quota = (overrides: Partial<CredentialQuota>): CredentialQuota => ({
    fiveHour: null,
    weekly: null,
    extra: null,
    monthly: [],
    observedAtMs: null,
    expired: false,
    ...overrides,
  });

  it('offers the weekly limit first, then scoped and monthly ones, and picks each window', () => {
    const claude = quota({
      weekly: window('weekly', 'seven-day'),
      extra: window('scoped_weekly', 'weekly-scoped-fable', 'Fable'),
    });
    const mistral = quota({ monthly: [window('monthly', 'vibe', 'Vibe Code')] });
    const xai = quota({ extra: window('credits', 'credits-period') });

    const scopes = listRunwayScopes([claude, mistral, xai]);

    expect(scopes.map((scope) => scope.key)).toEqual([
      'weekly',
      'credits',
      'scoped:Fable',
      'monthly:Vibe Code',
    ]);
    expect(windowForScope(claude, scopes[2])?.providerWindowId).toBe('weekly-scoped-fable');
    expect(windowForScope(xai, scopes[1])?.providerWindowId).toBe('credits-period');
    expect(windowForScope(mistral, scopes[0])).toBeNull();
    expect(scopes[3].period).toBe('monthly');
  });
});
