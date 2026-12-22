package quotasnapshot

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usageidentity"
)

const (
	defaultHistoryBucketMS = int64(30 * 60 * 1000)
	minHistoryBucketMS     = int64(5 * 60 * 1000)
	maxHistorySpanMS       = int64(31 * 24 * 60 * 60 * 1000)
)

type HistoryRequest struct {
	Accounts []QueryAccount `json:"accounts"`
	SinceMS  int64          `json:"since_ms"`
	UntilMS  int64          `json:"until_ms,omitempty"`
	BucketMS int64          `json:"bucket_ms,omitempty"`
}

type HistoryPoint struct {
	ObservedAtMS int64   `json:"observed_at_ms"`
	UsedPercent  float64 `json:"used_percent"`
	CycleEndMS   *int64  `json:"cycle_end_ms,omitempty"`
}

type HistoryWindow struct {
	ProviderWindowID string         `json:"provider_window_id"`
	Points           []HistoryPoint `json:"points"`
}

type HistoryItem struct {
	RowKey     string          `json:"row_key"`
	AccountKey string          `json:"account_key,omitempty"`
	Provider   string          `json:"provider"`
	Windows    []HistoryWindow `json:"windows"`
}

type HistoryResponse struct {
	GeneratedAtMS int64         `json:"generated_at_ms"`
	Items         []HistoryItem `json:"items"`
}

// History returns each account's recorded used percentage per provider window,
// one point per bucket. Providers that do not record quota snapshots come back
// with no windows rather than failing the request.
func (s *Service) History(ctx context.Context, req HistoryRequest) (HistoryResponse, error) {
	if len(req.Accounts) == 0 {
		return HistoryResponse{}, errors.New("accounts are required")
	}
	if len(req.Accounts) > maxQueryAccounts {
		return HistoryResponse{}, fmt.Errorf("accounts must be less than or equal to %d", maxQueryAccounts)
	}
	nowMS := s.now().UnixMilli()
	untilMS := req.UntilMS
	if untilMS <= 0 {
		untilMS = nowMS
	}
	if req.SinceMS <= 0 || req.SinceMS >= untilMS {
		return HistoryResponse{}, errors.New("since_ms must be positive and before until_ms")
	}
	if untilMS-req.SinceMS > maxHistorySpanMS {
		return HistoryResponse{}, fmt.Errorf("history spans at most %d days", maxHistorySpanMS/(24*60*60*1000))
	}
	bucketMS := req.BucketMS
	if bucketMS == 0 {
		bucketMS = defaultHistoryBucketMS
	}
	if bucketMS < minHistoryBucketMS {
		return HistoryResponse{}, fmt.Errorf("bucket_ms must be at least %d", minHistoryBucketMS)
	}

	items := make([]HistoryItem, 0, len(req.Accounts))
	for _, account := range req.Accounts {
		if strings.TrimSpace(account.RowKey) == "" {
			return HistoryResponse{}, errors.New("row_key is required")
		}
		provider := normalizeProvider(account.Provider)
		item := HistoryItem{RowKey: account.RowKey, Provider: provider, Windows: []HistoryWindow{}}
		if !validProviders[provider] {
			items = append(items, item)
			continue
		}
		accountKey, ok := usageidentity.AccountKey(account.Account.identityFields(provider))
		if !ok {
			return HistoryResponse{}, errors.New("account identity is required")
		}
		item.AccountKey = accountKey
		points, err := s.store.QuotaSnapshots.ListHistory(ctx, accountKey, provider, req.SinceMS, untilMS, bucketMS)
		if err != nil {
			return HistoryResponse{}, err
		}
		for _, point := range points {
			last := len(item.Windows) - 1
			if last < 0 || item.Windows[last].ProviderWindowID != point.ProviderWindowID {
				item.Windows = append(item.Windows, HistoryWindow{ProviderWindowID: point.ProviderWindowID})
				last++
			}
			item.Windows[last].Points = append(item.Windows[last].Points, HistoryPoint{
				ObservedAtMS: point.ObservedAtMS,
				UsedPercent:  point.UsedPercent,
				CycleEndMS:   point.CycleEndMS,
			})
		}
		items = append(items, item)
	}
	return HistoryResponse{GeneratedAtMS: nowMS, Items: items}, nil
}
