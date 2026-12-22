package quotasnapshot

import (
	"context"
	"database/sql"
)

// HistoryPoint is the last used percentage one provider window recorded in one time bucket.
type HistoryPoint struct {
	ProviderWindowID string
	ObservedAtMS     int64
	UsedPercent      float64
	CycleEndMS       *int64
}

// ListHistory returns, for each provider window of one account, the latest
// recorded used percentage in every bucketMS-wide slice of [sinceMS, untilMS],
// ordered by window and time.
func (r *repository) ListHistory(ctx context.Context, accountKey, provider string, sinceMS, untilMS, bucketMS int64) ([]HistoryPoint, error) {
	// With a single max() aggregate, SQLite takes the bare columns from the row holding that maximum.
	rows, err := r.db.QueryContext(ctx, `select
		provider_window_id, max(observed_at_ms) as observed_at_ms, used_percent, cycle_end_ms
	from account_quota_snapshots
	where account_key = ? and provider = ?
		and observed_at_ms >= ? and observed_at_ms <= ?
		and used_percent is not null
	group by provider_window_id, observed_at_ms / ?
	order by provider_window_id, observed_at_ms`,
		accountKey, provider, sinceMS, untilMS, bucketMS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var points []HistoryPoint
	for rows.Next() {
		var point HistoryPoint
		var cycleEnd sql.NullInt64
		if err := rows.Scan(&point.ProviderWindowID, &point.ObservedAtMS, &point.UsedPercent, &cycleEnd); err != nil {
			return nil, err
		}
		if cycleEnd.Valid {
			value := cycleEnd.Int64
			point.CycleEndMS = &value
		}
		points = append(points, point)
	}
	return points, rows.Err()
}
