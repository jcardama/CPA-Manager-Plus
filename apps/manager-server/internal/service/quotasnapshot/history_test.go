package quotasnapshot

import (
	"context"
	"fmt"
	"testing"
)

func TestHistoryKeepsTheLatestPointPerBucketAndWindow(t *testing.T) {
	const minute = int64(60_000)
	service := newQuotaSnapshotTestService(t, 120*minute)
	ctx := context.Background()
	cycleStart := minute
	cycleEnd := cycleStart + 7*24*60*minute
	duration := int64(7 * 24 * 60 * 60)
	write := func(windowID string, observedAtMS int64, used float64) {
		t.Helper()
		_, err := service.Write(ctx, WriteRequest{Entries: []WriteEntry{{
			RowKey: "row-1", Provider: "claude", Account: quotaSnapshotTestAccount(),
			Observation: &ObservationInput{
				Source: "api_query", SourceObservationID: fmt.Sprintf("%s-%d", windowID, observedAtMS),
				InventoryScopeKey: "claude:quota-windows", InventoryMode: "partial", ObservedAtMS: observedAtMS,
			},
			Windows: []WindowInput{{
				ProviderWindowID: windowID, WindowKind: "weekly", WindowMode: "fixed",
				ModelScopeKind: "all", Source: "api_query", ObservedAtMS: observedAtMS,
				BoundaryAccuracy: "exact", UsedPercent: &used,
				CycleStartMS: &cycleStart, CycleEndMS: &cycleEnd, DurationSeconds: &duration,
			}},
		}}})
		if err != nil {
			t.Fatalf("write %s at %d: %v", windowID, observedAtMS, err)
		}
	}
	write("seven-day", 31*minute, 10)
	write("seven-day", 52*minute, 12)
	write("seven-day", 61*minute, 15)
	write("weekly-scoped-fable", 40*minute, 30)

	result, err := service.History(ctx, HistoryRequest{
		Accounts: []QueryAccount{
			{RowKey: "row-1", Provider: "claude", Account: quotaSnapshotTestAccount()},
			{RowKey: "row-2", Provider: "gemini", Account: quotaSnapshotTestAccount()},
		},
		SinceMS:  minute,
		UntilMS:  100 * minute,
		BucketMS: 30 * minute,
	})
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	if len(result.Items) != 2 {
		t.Fatalf("items = %#v", result.Items)
	}
	got := map[string][]HistoryPoint{}
	for _, window := range result.Items[0].Windows {
		got[window.ProviderWindowID] = window.Points
	}
	sevenDay := got["seven-day"]
	if len(sevenDay) != 2 ||
		sevenDay[0].ObservedAtMS != 52*minute || sevenDay[0].UsedPercent != 12 ||
		sevenDay[1].ObservedAtMS != 61*minute || sevenDay[1].UsedPercent != 15 {
		t.Fatalf("seven-day points = %#v", sevenDay)
	}
	if sevenDay[0].CycleEndMS == nil || *sevenDay[0].CycleEndMS != cycleEnd {
		t.Fatalf("seven-day cycle end = %#v", sevenDay[0].CycleEndMS)
	}
	if fable := got["weekly-scoped-fable"]; len(fable) != 1 || fable[0].UsedPercent != 30 {
		t.Fatalf("fable points = %#v", fable)
	}
	if gemini := result.Items[1]; gemini.RowKey != "row-2" || len(gemini.Windows) != 0 {
		t.Fatalf("unsupported provider item = %#v", gemini)
	}
}

func TestMistralMonthlyAllowanceHistoryIsRecorded(t *testing.T) {
	const minute = int64(60_000)
	service := newQuotaSnapshotTestService(t, 120*minute)
	ctx := context.Background()
	used := 25.0
	cycleStart := minute
	cycleEnd := cycleStart + 31*24*60*minute
	_, err := service.Write(ctx, WriteRequest{Entries: []WriteEntry{{
		RowKey: "row-1", Provider: "mistral", Account: quotaSnapshotTestAccount(),
		Observation: &ObservationInput{
			Source: "api_query", SourceObservationID: "mistral-1",
			InventoryScopeKey: "mistral:quota-windows", InventoryMode: "complete", ObservedAtMS: 30 * minute,
		},
		Windows: []WindowInput{{
			ProviderWindowID: "mistral:vibe", WindowKind: "monthly", WindowMode: "calendar",
			ModelScopeKind: "all", Source: "api_query", ObservedAtMS: 30 * minute,
			BoundaryAccuracy: "exact", UsedPercent: &used, CycleStartMS: &cycleStart, CycleEndMS: &cycleEnd,
		}},
	}}})
	if err != nil {
		t.Fatalf("write mistral allowance: %v", err)
	}

	result, err := service.History(ctx, HistoryRequest{
		Accounts: []QueryAccount{{RowKey: "row-1", Provider: "mistral", Account: quotaSnapshotTestAccount()}},
		SinceMS:  minute,
		UntilMS:  100 * minute,
	})
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	windows := result.Items[0].Windows
	if len(windows) != 1 || windows[0].ProviderWindowID != "mistral:vibe" ||
		len(windows[0].Points) != 1 || windows[0].Points[0].UsedPercent != used {
		t.Fatalf("mistral history = %#v", windows)
	}
}
