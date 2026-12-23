import { useEffect, useMemo, useState } from 'react';
import { buildAccountQuotaSnapshotQueryAccounts } from '@/features/accounts/model/accountQuotaSnapshots';
import { buildAccountRows } from '@/features/accounts/model/accountRows';
import {
  isQuotaRefreshSupportedProvider,
  normalizeProviderKey,
} from '@/features/authFiles/constants';
import { maskEmailLike } from '@/features/monitoring/model/base';
import { usePanelFeatureAvailability } from '@/hooks/usePanelFeatureAvailability';
import { authFilesApi } from '@/services/api';
import {
  accountQuotaSnapshotApi,
  type AccountQuotaHistoryResponse,
} from '@/services/api/usageService';
import { useAuthStore, useQuotaStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { resolveCredentialIdentity } from '@/utils/authFileCredentialIdentity';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { QUOTA_REFRESH_INTERVAL_MS, type CredentialIdentityKeys } from '../credentialQuotaModel';
import { useCredentialQuota, type CredentialQuotaView } from '../hooks/useCredentialQuota';
import { HISTORY_BUCKET_MS, RUNWAY_PAST_MS, type QuotaHistoryPoint } from './runwayModel';

export interface RunwayCredential {
  id: string;
  label: string;
  provider: string;
  quota: CredentialQuotaView | undefined;
}

/** Recorded used percentages by credential id, then by provider window id. */
export type RunwayHistory = ReadonlyMap<string, ReadonlyMap<string, QuotaHistoryPoint[]>>;

export interface RunwayData {
  credentials: RunwayCredential[];
  history: RunwayHistory;
  nowMs: number;
  /** The credential list has loaded. */
  ready: boolean;
  error: string | null;
}

const NO_HISTORY: RunwayHistory = new Map();

const toHistory = (
  response: AccountQuotaHistoryResponse,
  nameByRowKey: ReadonlyMap<string, string>
): RunwayHistory => {
  const history = new Map<string, Map<string, QuotaHistoryPoint[]>>();
  for (const item of response.items) {
    const name = nameByRowKey.get(item.row_key);
    if (!name) continue;
    history.set(
      name,
      new Map(
        item.windows.map((window) => [
          window.provider_window_id,
          window.points.map((point) => ({ atMs: point.observed_at_ms, usedPercent: point.used_percent })),
        ])
      )
    );
  }
  return history;
};

const providerOf = (file: AuthFileItem) => normalizeProviderKey(String(file.type ?? file.provider ?? ''));

const labelOf = (file: AuthFileItem) => {
  const identity = resolveCredentialIdentity(file);
  return maskEmailLike(
    [identity.accountSnapshot, identity.authLabelSnapshot, identity.physicalName, file.name].find(
      (value) => value?.trim()
    ) ?? file.name
  );
};

/**
 * The credentials Runway forecasts, with their current quota and recorded history.
 * Quota refreshes the way the usage view refreshes it, so an open Runway tab keeps
 * recording history too.
 */
export function useRunwayData(refreshSignal: number): RunwayData {
  const apiBase = useAuthStore((state) => state.apiBase);
  const managementKey = useAuthStore((state) => state.managementKey);
  const availability = usePanelFeatureAvailability();
  const managerBase = availability.checking ? '' : availability.managerServiceBase;
  const requestScope = useMemo(() => ({ apiBase, managementKey }), [apiBase, managementKey]);

  const [files, setFiles] = useState<AuthFileItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<RunwayHistory>(NO_HISTORY);

  useEffect(() => {
    let current = true;
    authFilesApi
      .list(requestScope)
      .then((response) => {
        if (!current) return;
        setFiles(
          (response.files ?? []).filter(
            (file) => !file.disabled && isQuotaRefreshSupportedProvider(providerOf(file))
          )
        );
        setError(null);
      })
      .catch((reason: unknown) => {
        if (current) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      current = false;
    };
  }, [requestScope, refreshSignal]);

  const keys = useMemo<CredentialIdentityKeys[]>(
    () =>
      (files ?? []).map((file) => ({
        id: file.name,
        authFile: file.name,
        authIndex: normalizeAuthIndex(file['auth_index'] ?? file.authIndex) ?? '',
      })),
    [files]
  );
  const quota = useCredentialQuota(keys);

  // History follows the quota refresh cadence, which is also when new points are saved.
  useEffect(() => {
    if (!managerBase || !files || files.length === 0) return;
    const rows = buildAccountRows(files, useQuotaStore.getState());
    const nameByRowKey = new Map(rows.map((row, index) => [row.selectionKey, files[index].name]));
    const accounts = buildAccountQuotaSnapshotQueryAccounts(rows);
    if (accounts.length === 0) return;
    const controller = new AbortController();
    const load = () =>
      accountQuotaSnapshotApi
        .history(
          managerBase,
          managementKey,
          accounts,
          { sinceMs: Date.now() - RUNWAY_PAST_MS, bucketMs: HISTORY_BUCKET_MS },
          controller.signal
        )
        .then((response) => {
          if (!controller.signal.aborted) setHistory(toHistory(response, nameByRowKey));
        })
        .catch(() => {
          // Without history the forecast says so; current quota still shows.
        });
    void load();
    const timer = setInterval(() => void load(), QUOTA_REFRESH_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [files, managementKey, managerBase, refreshSignal]);

  const credentials = useMemo<RunwayCredential[]>(
    () =>
      (files ?? []).map((file) => ({
        id: file.name,
        label: labelOf(file),
        provider: providerOf(file),
        quota: quota.byCredentialId.get(file.name),
      })),
    [files, quota.byCredentialId]
  );

  return { credentials, history, nowMs: quota.nowMs, ready: files !== null, error };
}
