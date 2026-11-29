import { describe, expect, it } from 'vitest';
import { parseMistralQuotaPayload } from './mistralQuota';

const OBSERVED_AT_MS = Date.UTC(2026, 10, 28, 12);
const RESET_AT_MS = Date.UTC(2026, 11, 1);

// The cpa-mistral-vibe plugin's response for a Pro subscription.
const payload = {
  subscription: { plan: 'Pro' },
  summary: [
    { key: 'vibe_used', label: 'Vibe Code used', value: 0.01, format: 'currency', currency: 'USD' },
    {
      key: 'vibe_total',
      label: 'Vibe Code allowance',
      value: 300,
      format: 'currency',
      currency: 'USD',
    },
    { key: 'api_used', label: 'API used', value: 0, format: 'currency', currency: 'USD' },
  ],
  groups: [
    {
      displayName: 'Vibe Code · resets Dec 1',
      buckets: [
        {
          remainingFraction: 0.9999566956666667,
          resetTime: '2026-12-01T00:00:00Z',
          description: '$0.01 of $300.00 used',
        },
      ],
    },
    {
      displayName: 'API · resets Dec 1',
      buckets: [
        {
          remainingFraction: 1,
          resetTime: '2026-12-01T00:00:00Z',
          description: '$0.00 of $30.00 used',
        },
      ],
    },
  ],
};

describe('parseMistralQuotaPayload', () => {
  it('reads the plan and both monthly allowances, taking the API allowance from its description', () => {
    const quota = parseMistralQuotaPayload(payload, { observedAtMs: OBSERVED_AT_MS });

    expect(quota?.plan).toBe('Pro');
    expect(quota?.observedAtMs).toBe(OBSERVED_AT_MS);
    expect(quota?.windows).toHaveLength(2);
    const [vibe, api] = quota!.windows;
    expect(vibe).toMatchObject({
      id: 'vibe',
      usedUsd: 0.01,
      totalUsd: 300,
      resetAtMs: RESET_AT_MS,
    });
    expect(vibe.usedPercent).toBeCloseTo(0.0043, 4);
    expect(api).toEqual({
      id: 'api',
      usedUsd: 0,
      totalUsd: 30,
      usedPercent: 0,
      resetAtMs: RESET_AT_MS,
    });
  });

  it('matches groups by name, not position, and parses amounts with thousands separators', () => {
    const quota = parseMistralQuotaPayload({
      groups: [
        {
          displayName: 'API · resets Jan 1',
          buckets: [{ remainingFraction: 0.25, description: '$1,500.00 of $2,000.00 used' }],
        },
        {
          displayName: 'Vibe Code · resets Jan 1',
          buckets: [{ remainingFraction: 0.5, description: '$150.00 of $300.00 used' }],
        },
      ],
    });

    expect(quota?.windows).toEqual([
      { id: 'vibe', usedUsd: 150, totalUsd: 300, usedPercent: 50, resetAtMs: null },
      { id: 'api', usedUsd: 1500, totalUsd: 2000, usedPercent: 75, resetAtMs: null },
    ]);
  });

  it('derives usage from the summary amounts when the groups are missing', () => {
    const quota = parseMistralQuotaPayload({
      subscription: { plan: 'Pro' },
      summary: payload.summary,
    });

    expect(quota?.windows).toEqual([
      {
        id: 'vibe',
        usedUsd: 0.01,
        totalUsd: 300,
        usedPercent: (0.01 / 300) * 100,
        resetAtMs: null,
      },
      // An amount without an allowance gives no usage percentage.
      { id: 'api', usedUsd: 0, totalUsd: null, usedPercent: null, resetAtMs: null },
    ]);
  });

  it('keeps a successful response without quota fields distinct from a malformed one', () => {
    expect(parseMistralQuotaPayload({})).toMatchObject({ windows: [], plan: null });
    expect(parseMistralQuotaPayload({ subscription: { plan: '  ' } })?.plan).toBeNull();
    for (const malformed of [null, undefined, [], 42, '<html></html>']) {
      expect(parseMistralQuotaPayload(malformed)).toBeNull();
    }
  });
});
