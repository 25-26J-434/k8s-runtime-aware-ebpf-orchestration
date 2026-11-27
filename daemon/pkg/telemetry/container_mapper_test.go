package telemetry

import (
	"testing"
	"time"
)

func newTestMapper(ttl time.Duration) *ContainerMapper {
	return &ContainerMapper{
		pidCache:       make(map[int32]*ContainerInfo),
		failedPIDs:     make(map[int32]time.Time),
		failedCacheTTL: ttl,
	}
}

func TestFailedPIDCacheSkipsRecentFailures(t *testing.T) {
	cm := newTestMapper(time.Minute)
	if cm.recentlyFailed(42) {
		t.Fatal("unknown PID must not be reported as failed")
	}
	cm.markFailed(42)
	if !cm.recentlyFailed(42) {
		t.Fatal("PID marked failed must be skipped within the TTL")
	}
	if _, err := cm.GetContainerForPID(42); err == nil {
		t.Fatal("lookup of a recently failed PID must return an error without resolving")
	}
}

func TestFailedPIDCacheExpires(t *testing.T) {
	cm := newTestMapper(10 * time.Millisecond)
	cm.markFailed(7)
	time.Sleep(20 * time.Millisecond)
	if cm.recentlyFailed(7) {
		t.Fatal("failed entry must expire after the TTL")
	}
	if _, ok := cm.failedPIDs[7]; ok {
		t.Fatal("expired entry must be removed")
	}
}

func TestFailedPIDCacheIsBounded(t *testing.T) {
	cm := newTestMapper(time.Minute)
	for pid := int32(1); pid <= 5000; pid++ {
		cm.markFailed(pid)
	}
	if n := len(cm.failedPIDs); n > 4096 {
		t.Fatalf("failed cache grew to %d entries, want <= 4096", n)
	}
}
