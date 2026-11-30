package redirection

import (
	"testing"
	"time"
)

func TestPolicyMetricIsTheChosenOne(t *testing.T) {
	cases := []struct{ metric, scope, want string }{
		{"rtt_us", "cluster", "rtt"}, {"rtt", "local", "rtt"},
		{"dns_latency", "cluster", "dns_latency"}, {"disk_io", "local", "disk_io"},
		{"", "cluster", "disk_io"}, {"", "local", "dns_latency"},
	}
	for _, c := range cases {
		p := &Policy{Scope: c.scope, Telemetry: TelemetryConfig{Metric: c.metric}}
		if got := policyMetric(p); got != c.want {
			t.Errorf("policyMetric(%q, %q) = %q, want %q", c.metric, c.scope, got, c.want)
		}
	}
}

func TestRedirectActive(t *testing.T) {
	t0, t1 := time.Unix(100, 0), time.Unix(200, 0)
	p := &Policy{}
	if redirectActive(p) {
		t.Fatal("never applied")
	}
	p.Status.LastAppliedAt = &t0
	if !redirectActive(p) {
		t.Fatal("applied and not expired")
	}
	p.Status.LastExpiredAt = &t1
	if redirectActive(p) {
		t.Fatal("expired after being applied")
	}
	p.Status.LastAppliedAt, p.Status.LastExpiredAt = &t1, &t0
	if !redirectActive(p) {
		t.Fatal("applied again after expiring")
	}
}

func TestAutoFlagFromPayload(t *testing.T) {
	body := map[string]interface{}{
		"policy_name": "p", "namespace": "demo", "scope": "cluster",
		"frontend":  map[string]interface{}{"service": "inventory", "port": 80.0},
		"telemetry": map[string]interface{}{"metric": "rtt", "violation_threshold": 100000.0},
		"action":    map[string]interface{}{"backend_selector": "app=b", "backend_port": 8080.0, "ttl_seconds": 60.0, "auto": true},
	}
	p, err := NormalizeCreatePayload(body)
	if err != nil || !p.Action.Auto {
		t.Fatalf("auto not read: %v %+v", err, p)
	}
	if err := ApplyUpdatePayload(p, map[string]interface{}{"action": map[string]interface{}{"ttl_seconds": 90.0}}); err != nil || !p.Action.Auto {
		t.Fatal("an update that does not mention auto must keep it")
	}
	if err := ApplyUpdatePayload(p, map[string]interface{}{"action": map[string]interface{}{"auto": false}}); err != nil || p.Action.Auto {
		t.Fatal("auto not turned off")
	}
}
