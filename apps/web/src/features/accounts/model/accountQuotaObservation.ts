import type { AccountQuotaSnapshotObservationInput } from '@/services/api/usageService';
import { getCredentialScopedQuotaState } from '@/utils/quota/credentialScope';
import type { AccountQuotaStores } from './accountQuotaSummary';
import type { AccountRow } from './accountRows';

type InventoryMode = AccountQuotaSnapshotObservationInput['inventory_mode'];

/** The observation a provider quota query that finished at `fetchedAtMs` records. */
export const toProviderQueryQuotaObservation = (
  provider: string,
  fetchedAtMs: number | undefined,
  inventoryMode: InventoryMode
): AccountQuotaSnapshotObservationInput | undefined => {
  if (typeof fetchedAtMs !== 'number' || !Number.isFinite(fetchedAtMs) || fetchedAtMs <= 0) {
    return undefined;
  }
  return {
    source: 'api_query',
    source_observation_id: `accounts-provider-query:${Math.trunc(fetchedAtMs)}`,
    observed_at_ms: Math.trunc(fetchedAtMs),
    inventory_scope_key: provider === 'codex' ? 'codex:rate-limits' : `${provider}:quota-windows`,
    inventory_mode: inventoryMode,
  };
};

/**
 * The observation the last successful quota query recorded for a non-Codex row,
 * if it is worth saving. Codex quota depends on Credential Manager's evidence
 * boundaries, so this returns nothing for it, nor for providers snapshots do not cover.
 */
export const buildProviderQueryQuotaObservation = (
  row: AccountRow,
  stores: AccountQuotaStores
): AccountQuotaSnapshotObservationInput | undefined => {
  let fetchedAtMs: number | undefined;
  let inventoryMode: InventoryMode = 'complete';
  switch (row.provider) {
    case 'claude': {
      const state = getCredentialScopedQuotaState(stores.claudeQuota, row.raw);
      if (
        state?.status === 'success' &&
        (state.quotaInventoryObserved === true || state.windows.length > 0)
      ) {
        fetchedAtMs = state.fetchedAtMs;
        if (state.quotaInventoryObserved !== true) inventoryMode = 'partial';
      }
      break;
    }
    case 'antigravity': {
      const state = getCredentialScopedQuotaState(stores.antigravityQuota, row.raw);
      if (
        state?.status === 'success' &&
        (state.quotaInventoryObserved === true || state.groups.length > 0)
      ) {
        fetchedAtMs = state.fetchedAtMs;
        if (state.quotaInventoryObserved !== true) inventoryMode = 'partial';
      }
      break;
    }
    case 'kimi': {
      const state = getCredentialScopedQuotaState(stores.kimiQuota, row.raw);
      if (
        state?.status === 'success' &&
        (state.quotaInventoryObserved === true || state.rows.length > 0)
      ) {
        fetchedAtMs = state.fetchedAtMs;
        if (state.quotaInventoryObserved !== true) inventoryMode = 'partial';
      }
      break;
    }
    case 'xai': {
      const state = getCredentialScopedQuotaState(stores.xaiQuota, row.raw);
      if (state?.status === 'success' && state.billing && !state.billing.officialApiHealth) {
        fetchedAtMs = state.fetchedAtMs;
        if (state.billing.partial !== false) inventoryMode = 'partial';
      }
      break;
    }
    case 'devin': {
      const state = getCredentialScopedQuotaState(stores.devinQuota, row.raw);
      if (state?.status === 'success' && state.windows.length > 0) {
        fetchedAtMs = state.fetchedAtMs ?? state.observedAtMs ?? undefined;
      }
      break;
    }
    case 'meta': {
      const state = getCredentialScopedQuotaState(stores.metaQuota, row.raw);
      if (state?.status === 'success' && state.windows.length > 0) {
        fetchedAtMs = state.fetchedAtMs ?? state.observedAtMs ?? undefined;
        if (!state.quotaInventoryObserved) inventoryMode = 'partial';
      }
      break;
    }
    case 'mistral': {
      const state = getCredentialScopedQuotaState(stores.mistralQuota, row.raw);
      if (state?.status === 'success' && state.windows.length > 0) {
        fetchedAtMs = state.fetchedAtMs ?? state.observedAtMs;
      }
      break;
    }
    default:
      return undefined;
  }
  return toProviderQueryQuotaObservation(row.provider, fetchedAtMs, inventoryMode);
};
