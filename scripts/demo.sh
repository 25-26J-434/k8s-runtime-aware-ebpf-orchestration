#!/usr/bin/env bash
# Scaling and routing demo on a kind cluster: adds a controlled network delay to one pod.
# Only touches the demo namespace, its scaling rules and its routing policies.
set -euo pipefail

NS=demo
DELAY="${DEMO_DELAY:-400ms}"
DAEMON_NS="${DAEMON_NAMESPACE:-ebpf-telemetry}"
POLICIES="/api/v1/namespaces/$DAEMON_NS/services/ebpf-daemon:8080/proxy/api/policies"
RULES="/api/v1/namespaces/$DAEMON_NS/services/ebpf-daemon:8080/proxy/api/scaling/rules"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  cat <<'USAGE'
Usage: scripts/demo.sh <command> [payment|orders|inventory]

  start            Deploy the demo services at 1 pod, and add the scale-down rules
  fault [service]  Add a network delay to the oldest pod (default: payment)
  clear [service]  Remove the delay
  status           Show pods, rules and active delays
  reset            Remove delays, demo rules and policies, and return to 1 pod

payment shows DNS latency and orders shows RTT (scaling). inventory shows RTT seen by
checkout (routing). Set DEMO_DELAY to change the 400ms delay.
USAGE
}

die() { echo "demo: $*" >&2; exit 1; }

check_context() {
  local ctx; ctx="$(kubectl config current-context)"
  [[ "$ctx" == kind-* ]] || die "current context is '$ctx'; this script only runs on kind clusters"
}

check_service() { [[ "$1" == payment || "$1" == orders || "$1" == inventory ]] || die "unknown service '$1' (use payment, orders or inventory)"; }

# All running pods of a service, oldest first: "<pod> <node>"
pods_of() {
  kubectl -n "$NS" get pods -l "app=$1" --field-selector=status.phase=Running --sort-by=.metadata.creationTimestamp \
    -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{"\n"}{end}'
}

# Runs tc inside a pod's network namespace: pod_tc <pod> <node> <tc arguments...>
pod_tc() {
  local pod=$1 node=$2 cid pid; shift 2
  cid="$(docker exec "$node" crictl ps -q --label "io.kubernetes.pod.name=$pod" | head -1)"
  [[ -n "$cid" ]] || die "no running container for $pod"
  pid="$(docker exec "$node" crictl inspect -o go-template --template '{{.info.pid}}' "$cid")"
  docker exec "$node" nsenter -t "$pid" -n tc "$@"
}

# "<id> <summary>" for every rule in the demo namespace
demo_rules() {
  kubectl get --raw "$RULES" | python3 -c '
import json, sys
for r in json.load(sys.stdin) or []:
    if r["namespace"] == "demo":
        unit = r["threshold"] if r["metric"] == "tcp_retrans" else "%g ms" % (r["threshold"] / 1e6)
        print(r["_id"], r["deployment"], r["metric"], r["operator"], unit, r.get("action", ""), "%s-%s pods" % (r.get("minReplicas"), r.get("maxReplicas")))'
}

# Routing policies in the demo namespace
demo_policies() {
  kubectl get --raw "$POLICIES" | python3 -c '
import json, sys
for p in json.load(sys.stdin) or []:
    if p["namespace"] == "demo":
        print(p["policy_name"])'
}

add_scale_down_rule() {
  if demo_rules | grep -q " $1 $2 < "; then return; fi
  printf '{"namespace":"%s","deployment":"%s","metric":"%s","operator":"<","threshold":20000000,"enabled":true,"minReplicas":1,"maxReplicas":3,"step":1,"action":"scale_down"}' \
    "$NS" "$1" "$2" | kubectl create --raw "$RULES" -f - >/dev/null
}

clear_service() {
  while read -r pod node; do
    [[ -n "$pod" ]] || continue
    if pod_tc "$pod" "$node" qdisc show dev eth0 </dev/null | grep -q netem; then
      pod_tc "$pod" "$node" qdisc del dev eth0 root </dev/null
      echo "Delay removed from $1 ($pod)"
    fi
  done < <(pods_of "$1")
}

cmd="${1:-}"; service="${2:-payment}"
case "$cmd" in
  start)
    check_context
    kubectl apply -f "$ROOT/k8s/demo-scaling.yaml" >/dev/null
    for s in payment orders inventory inventory-backup checkout; do kubectl -n "$NS" rollout status "deploy/$s" --timeout=90s >/dev/null; done
    add_scale_down_rule payment dns_latency
    add_scale_down_rule orders rtt
    echo "Ready. Trigger nodes:"
    for s in payment orders; do pods_of "$s" | awk -v s="$s" 'NR==1 {print "  " s ": " $2}'; done
    ;;
  fault)
    check_context; check_service "$service"
    read -r pod node < <(pods_of "$service") || die "no running $service pod; run: scripts/demo.sh start"
    pod_tc "$pod" "$node" qdisc replace dev eth0 root netem delay "$DELAY" </dev/null
    echo "Delay of $DELAY added to $service"
    ;;
  clear)
    check_context; check_service "$service"
    clear_service "$service"
    ;;
  status)
    check_context
    kubectl -n "$NS" get pods -o wide --no-headers | awk '{print "  " $1, $2, $3, $7}'
    echo "Rules:"; demo_rules | cut -d' ' -f2- | sed 's/^/  /'
    demo_policies | sed "s/^/  policy /"
    for s in payment orders inventory; do
      while read -r pod node; do
        [[ -n "$pod" ]] || continue
        pod_tc "$pod" "$node" qdisc show dev eth0 </dev/null | awk -v p="$pod" '/netem/ {print "Delay active on " p}'
      done < <(pods_of "$s")
    done
    ;;
  reset)
    check_context
    for s in payment orders inventory; do clear_service "$s"; done
    while read -r name; do
      [[ -n "$name" ]] && kubectl delete --raw "$POLICIES/$name" >/dev/null </dev/null
    done < <(demo_policies) # deleting a policy also restores its route
    while read -r id _; do
      [[ -n "$id" ]] && kubectl delete --raw "$RULES/$id" >/dev/null </dev/null
    done < <(demo_rules)
    sleep 11 # controllers reload rules every 10 s
    kubectl -n "$NS" scale deploy payment orders --replicas=1 >/dev/null
    echo "Reset: no delays, no demo rules or policies, 1 pod each"
    ;;
  -h|--help|help) usage ;;
  *) usage >&2; exit 2 ;;
esac
