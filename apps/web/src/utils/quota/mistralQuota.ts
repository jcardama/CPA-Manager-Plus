/**
 * Mistral quota, read from the cpa-mistral-vibe plugin's management endpoint.
 * The plugin owns Mistral's billing format; this only maps its summary and groups.
 */

import type { TFunction } from 'i18next';
import type { AuthFileItem, MistralQuotaData, MistralQuotaWindow } from '@/types';
import type { ApiClientRequestScope } from '@/services/api/client';
import { apiClient, createScopedApiRequestConfig } from '@/services/api/client';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { normalizeIsoTimestampMs, normalizePlanName } from './devinQuota';

export const MISTRAL_QUOTA_PATH = '/plugins/cpa-mistral-vibe/quota';

type MistralQuotaWindowId = MistralQuotaWindow['id'];

const MISTRAL_QUOTA_WINDOW_IDS: MistralQuotaWindowId[] = ['vibe', 'api'];

// Groups carry only a display name, such as "Vibe Code · resets Dec 1"; its first word names the allowance.
const GROUP_NAME_PATTERNS: Record<MistralQuotaWindowId, RegExp> = {
  vibe: /^vibe\b/i,
  api: /^api\b/i,
};

// A bucket description reads "$0.01 of $300.00 used".
const DESCRIPTION_AMOUNTS_PATTERN = /\$\s*(\d[\d,]*(?:\.\d+)?)\s+of\s+\$\s*(\d[\d,]*(?:\.\d+)?)/i;

export interface ParseMistralQuotaOptions {
  observedAtMs?: number;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asRecords = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];

const readAmount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const readDescriptionAmount = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const amount = Number(value.replace(/,/g, ''));
  return Number.isFinite(amount) ? amount : null;
};

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

const parseMistralQuotaWindow = (
  id: MistralQuotaWindowId,
  summary: Map<string, unknown>,
  groups: Record<string, unknown>[]
): MistralQuotaWindow | null => {
  const group = groups.find(
    (entry) =>
      typeof entry.displayName === 'string' &&
      GROUP_NAME_PATTERNS[id].test(entry.displayName.trim())
  );
  const bucket = group ? (asRecords(group.buckets)[0] ?? null) : null;
  const descriptionAmounts =
    typeof bucket?.description === 'string'
      ? bucket.description.match(DESCRIPTION_AMOUNTS_PATTERN)
      : null;

  // The summary has exact amounts but no API allowance; the description fills what it lacks.
  const usedUsd =
    readAmount(summary.get(`${id}_used`)) ?? readDescriptionAmount(descriptionAmounts?.[1]);
  const totalUsd =
    readAmount(summary.get(`${id}_total`)) ?? readDescriptionAmount(descriptionAmounts?.[2]);
  const remainingFraction =
    typeof bucket?.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
      ? bucket.remainingFraction
      : null;
  const usedPercent =
    remainingFraction !== null
      ? clampPercent((1 - remainingFraction) * 100)
      : usedUsd !== null && totalUsd !== null && totalUsd > 0
        ? clampPercent((usedUsd / totalUsd) * 100)
        : null;
  const resetAtMs = normalizeIsoTimestampMs(bucket?.resetTime);

  if (usedUsd === null && totalUsd === null && usedPercent === null && resetAtMs === null) {
    return null;
  }
  return { id, usedUsd, totalUsd, usedPercent, resetAtMs };
};

export function parseMistralQuotaPayload(
  payload: unknown,
  options: ParseMistralQuotaOptions = {}
): MistralQuotaData | null {
  const root = asRecord(payload);
  if (!root) return null;

  const summary = new Map<string, unknown>();
  asRecords(root.summary).forEach((entry) => {
    if (typeof entry.key === 'string') summary.set(entry.key, entry.value);
  });
  const groups = asRecords(root.groups);

  return {
    windows: MISTRAL_QUOTA_WINDOW_IDS.map((id) =>
      parseMistralQuotaWindow(id, summary, groups)
    ).filter((window): window is MistralQuotaWindow => window !== null),
    observedAtMs: options.observedAtMs ?? Date.now(),
    plan: normalizePlanName(asRecord(root.subscription)?.plan),
  };
}

export const fetchMistralQuota = async (
  file: AuthFileItem,
  t: TFunction,
  requestScope?: ApiClientRequestScope
): Promise<MistralQuotaData> => {
  const authIndex = normalizeAuthIndex(file.authIndex ?? file.auth_index);
  if (!authIndex) {
    throw new Error(t('mistral_quota.missing_auth_index'));
  }

  const body = await apiClient.get(MISTRAL_QUOTA_PATH, {
    ...(requestScope ? createScopedApiRequestConfig(requestScope) : {}),
    params: { auth_index: authIndex },
  });
  const quota = parseMistralQuotaPayload(body);
  if (!quota) {
    throw new Error(t('mistral_quota.invalid_response'));
  }
  return quota;
};
