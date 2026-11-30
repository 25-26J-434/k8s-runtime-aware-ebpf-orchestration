package scaling

import (
	"testing"
	"time"

	"github.com/IrushiGunawardana/k8s-runtime-aware-ebpf-orchestration/daemon/pkg/telemetry"
)

func TestObserveUsesOnlyRecentEvents(t *testing.T) {
	p, src, now := newPodValues(), metricSources["dns_latency"], time.Now()
	at := func(events, avgTotal float64, after time.Duration) (float64, bool) {
		return p.observe("k", src, map[string]float64{"total_events": events, "total_latency_ns": avgTotal}, now.Add(after))
	}

	if _, ok := at(1000, 1e9, 0); ok {
		t.Fatal("first sight must not count as a value")
	}
	if v, ok := at(1010, 1e9+10*400e6, 5*time.Second); !ok || v != 400e6 {
		t.Fatalf("got %v %v, want the 400 ms of the new events only", v, ok)
	}
	if v, ok := at(1010, 1e9+10*400e6, 20*time.Second); !ok || v != 400e6 {
		t.Fatalf("got %v %v, want the value kept while still fresh", v, ok)
	}
	if _, ok := at(1010, 1e9+10*400e6, 40*time.Second); ok {
		t.Fatal("a value with no new events must expire")
	}
	if _, ok := at(5, 5e6, 45*time.Second); ok {
		t.Fatal("a counter reset must start a new baseline")
	}
}

func TestNumericFieldsLocalAndRemote(t *testing.T) {
	local := numericFields(telemetry.DNSMetricValue{TotalEvents: 3, TotalLatencyNs: 9})
	remote := numericFields(map[string]interface{}{"total_events": 3.0, "total_latency_ns": 9.0, "name": "x"})
	for _, f := range []map[string]float64{local, remote} {
		if f["total_events"] != 3 || f["total_latency_ns"] != 9 {
			t.Fatalf("unexpected fields %v", f)
		}
	}
}

func TestBreachMustBeSustained(t *testing.T) {
	b, now := make(breachTracker), time.Now()
	if b.sustained("r", true, now) || b.sustained("r", true, now.Add(5*time.Second)) {
		t.Fatal("acted before the hold time")
	}
	if !b.sustained("r", true, now.Add(breachHold)) {
		t.Fatal("did not act after the hold time")
	}
	b.sustained("r", false, now.Add(breachHold+time.Second))
	if b.sustained("r", true, now.Add(breachHold+2*time.Second)) {
		t.Fatal("a recovery must restart the hold time")
	}
}
