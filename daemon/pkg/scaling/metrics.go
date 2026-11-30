package scaling

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/IrushiGunawardana/k8s-runtime-aware-ebpf-orchestration/daemon/pkg/telemetry"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/client-go/kubernetes"
)

// podValueMaxAge is how long a pod's value counts as current after its last new event.
const podValueMaxAge = 20 * time.Second

// metricSource says where a rule's metric is found in a pod's cluster-wide telemetry.
// When total is set, the value is the average over new events. Otherwise it is the
// field named by value.
type metricSource struct {
	metric telemetry.MetricType
	events string
	total  string
	value  string
}

var metricSources = map[string]metricSource{
	"dns_latency":        {metric: telemetry.MetricTypeDNS, events: "total_events", total: "total_latency_ns"},
	"rtt":                {metric: telemetry.MetricTypeRTT, events: "total_events", total: "total_rtt_ns"},
	"tcp_retrans":        {metric: telemetry.MetricTypeTCP, events: "total_events", value: "retransmissions"},
	"disk_read_latency":  {metric: telemetry.MetricType("disk_io"), events: "total_reads", value: "avg_read_latency_ns"},
	"disk_write_latency": {metric: telemetry.MetricType("disk_io"), events: "total_writes", value: "avg_write_latency_ns"},
}

type podState struct {
	events    float64
	total     float64
	value     float64
	changedAt time.Time
	seenAt    time.Time
}

// podValues derives current per-pod values from lifetime counters.
type podValues struct {
	mu   sync.Mutex
	pods map[string]*podState
}

func newPodValues() *podValues {
	return &podValues{pods: make(map[string]*podState)}
}

var currentPodValues = newPodValues()

// observe records the latest counters and returns the pod's current value. It reports
// false until a new event has been seen, and again once events stop arriving.
func (p *podValues) observe(key string, src metricSource, fields map[string]float64, now time.Time) (float64, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()

	events, total := fields[src.events], fields[src.total]
	st := p.pods[key]
	if st == nil || events < st.events || (src.total != "" && total < st.total) {
		// First sight, or the daemon restarted: this is only a baseline.
		p.pods[key] = &podState{events: events, total: total, seenAt: now}
		return 0, false
	}
	st.seenAt = now
	if events > st.events {
		if src.total != "" {
			st.value = (total - st.total) / (events - st.events)
		} else {
			st.value = fields[src.value]
		}
		st.events, st.total, st.changedAt = events, total, now
	}
	if st.changedAt.IsZero() || now.Sub(st.changedAt) > podValueMaxAge {
		return 0, false
	}
	return st.value, true
}

// prune forgets pods that are no longer queried.
func (p *podValues) prune(now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for key, st := range p.pods {
		if now.Sub(st.seenAt) > 10*time.Minute {
			delete(p.pods, key)
		}
	}
}

// numericFields reads a telemetry value that is a struct when local and a decoded JSON
// map when it came from another node.
func numericFields(value interface{}) map[string]float64 {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var decoded map[string]interface{}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil
	}
	out := make(map[string]float64, len(decoded))
	for k, v := range decoded {
		if f, ok := v.(float64); ok {
			out[k] = f
		}
	}
	return out
}

// PodValue returns a pod's current value for a scaling metric, from whichever node runs it.
func PodValue(metric, podKey string) (float64, bool) {
	src, ok := metricSources[metric]
	if !ok {
		return 0, false
	}
	m, ok := telemetry.GetClusterPodMetric(podKey, src.metric)
	if !ok {
		return 0, false
	}
	return currentPodValues.observe(metric+"|"+podKey, src, numericFields(m.Value), time.Now())
}

// AveragePodValue averages a metric over the pods that have a current value.
func AveragePodValue(metric string, pods []corev1.Pod) (float64, bool) {
	var sum float64
	var count int
	for _, pod := range pods {
		if pod.DeletionTimestamp != nil || pod.Status.Phase != corev1.PodRunning {
			continue
		}
		if v, ok := PodValue(metric, pod.Namespace+"/"+pod.Name); ok {
			sum += v
			count++
		}
	}
	if count == 0 {
		return 0, false
	}
	return sum / float64(count), true
}

// GetDeploymentMetricValue returns the metric averaged over a deployment's pods on all
// nodes. There is deliberately no node-level fallback: another workload's traffic must
// not scale this deployment.
func GetDeploymentMetricValue(k8sClient *kubernetes.Clientset, rule ScalingRule) (float64, error) {
	if k8sClient == nil {
		return 0, fmt.Errorf("k8s client not initialized")
	}
	if _, ok := metricSources[rule.Metric]; !ok {
		return 0, fmt.Errorf("unknown metric: %s", rule.Metric)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	dep, err := k8sClient.AppsV1().
		Deployments(rule.Namespace).
		Get(ctx, rule.Deployment, metav1.GetOptions{})
	if err != nil {
		return 0, err
	}
	if len(dep.Spec.Selector.MatchLabels) == 0 {
		return 0, fmt.Errorf("deployment selector is empty")
	}

	selector := labels.SelectorFromSet(dep.Spec.Selector.MatchLabels).String()
	pods, err := k8sClient.CoreV1().Pods(rule.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: selector,
	})
	if err != nil {
		return 0, err
	}

	value, ok := AveragePodValue(rule.Metric, pods.Items)
	if !ok {
		return 0, fmt.Errorf("no current %s values for deployment pods", rule.Metric)
	}
	return value, nil
}
