package telemetry

import (
	"os"
	"strings"
)

// verboseLogs enables per-event logging (every DNS query, every TCP event).
// Off by default: at normal traffic levels it produces >1 MB of logs per minute,
// which makes Kubernetes rotate away the startup messages within minutes.
// Enable with KERNELEYE_VERBOSE_LOGS=true (Helm: --set daemon.verboseLogs=true).
var verboseLogs = isTrue(os.Getenv("KERNELEYE_VERBOSE_LOGS"))

func isTrue(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}
