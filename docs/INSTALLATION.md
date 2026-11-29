# Kernel Eye Installation Guide

Kernel Eye provides real-time Kubernetes observability and runtime-aware orchestration using eBPF. It runs without sidecars and needs no changes to your applications.

This guide is for cluster administrators. It covers a Helm installation from start to finish. A new installation usually takes 10 to 15 minutes.

**Contents**

1. [What is installed](#1-what-is-installed)
2. [Requirements](#2-requirements)
3. [Prepare the cluster](#3-prepare-the-cluster)
4. [Install](#4-install)
5. [Verify the installation](#5-verify-the-installation)
6. [Open the console](#6-open-the-console)
7. [Configure](#7-configure)
8. [Enable optional features](#8-enable-optional-features)
9. [Upgrade and roll back](#9-upgrade-and-roll-back)
10. [Uninstall](#10-uninstall)
11. [Security](#11-security)
12. [Troubleshooting](#12-troubleshooting)

## 1. What is installed

| Component | Kubernetes resource | Purpose |
|---|---|---|
| eBPF daemon | DaemonSet `ebpf-daemon` | Collects kernel telemetry on every node. Serves the API, routing and autoscaling. |
| Scheduler | Deployment `kerneleye-scheduler` | Places pods using live telemetry. Used only by workloads that select it. |
| Console | Deployment `kerneleye-ui` | Web interface. Forwards API requests to the daemon. |
| MongoDB | StatefulSet `kerneleye-mongo` | Stores scaling rules, routing policies and notification settings. An external MongoDB can be used instead. |

## 2. Requirements

| Requirement | Details |
|---|---|
| Kubernetes | 1.26 or later |
| Helm | 3.8 or later |
| `kubectl` | Configured with cluster administrator access |
| Nodes | Linux, x86_64 (amd64), kernel 5.8 or later with BTF |
| Pod security | Privileged pods must be allowed in the installation namespace |
| Network port | 8080 must be free on every node. It can be changed with `daemon.port`. |
| Storage | A default StorageClass for MongoDB (three 5 GiB volumes by default) |
| Cilium | Required only for routing, with `localRedirectPolicy` enabled |

**Supported platforms:** kind, k3s, kubeadm, minikube (kvm2 or docker driver), EKS, AKS and GKE Standard.

**Not supported:** platforms that do not allow privileged pods, such as GKE Autopilot and EKS Fargate.

## 3. Prepare the cluster

**3.1 Confirm the tool versions and the target cluster.**

```bash
kubectl config current-context
kubectl version
helm version
```

**3.2 Check the nodes.** Each node must be `Ready`, use `amd64`, and run kernel 5.8 or later.

```bash
kubectl get nodes -o custom-columns='NAME:.metadata.name,ARCH:.status.nodeInfo.architecture,KERNEL:.status.nodeInfo.kernelVersion'
```

**3.3 Check for BTF.** Run this on a node. The file must exist.

```bash
ls /sys/kernel/btf/vmlinux
```

**3.4 Check for a default StorageClass.** One entry must be marked `(default)`.

```bash
kubectl get storageclass
```

**3.5 Create the namespace and allow privileged pods.**

```bash
kubectl create namespace ebpf-telemetry
kubectl label namespace ebpf-telemetry pod-security.kubernetes.io/enforce=privileged
```

## 4. Install

Choose **one** option.

| Option | Use when |
|---|---|
| [A. Published release](#option-a-published-release) | A release is available from the container registry |
| [B. From source](#option-b-from-source) | You are evaluating local changes, or the registry is not accessible |

### Option A: published release

```bash
helm install kerneleye oci://ghcr.io/25-26j-434/charts/kerneleye \
  --version 0.1.0 \
  --namespace ebpf-telemetry
```

If Helm reports `403` or `not found`, that release is not publicly available. Use Option B.

### Option B: from source

Building requires Git, Docker, and the eBPF toolchain on an x86_64 Linux machine.

**1. Install the toolchain** (Ubuntu or Debian).

```bash
sudo apt-get update
sudo apt-get install -y git clang llvm libbpf-dev linux-libc-dev
```

**2. Get the source.**

```bash
git clone https://github.com/25-26J-434/k8s-runtime-aware-ebpf-orchestration.git
cd k8s-runtime-aware-ebpf-orchestration
```

**3. Build the images.**

```bash
./scripts/build-ebpf.sh
docker build -t kerneleye-daemon:0.1.0 daemon
docker build -t kerneleye-ui:0.1.0 frontend
```

**4. Make the images available to the cluster.**

For kind, replace `<cluster-name>` with the name shown by `kind get clusters`:

```bash
kind load docker-image kerneleye-daemon:0.1.0 kerneleye-ui:0.1.0 --name <cluster-name>
```

For any other cluster, push the images to a registry that it can reach:

```bash
export REGISTRY=registry.example.com/kerneleye
docker tag kerneleye-daemon:0.1.0 $REGISTRY/kerneleye-daemon:0.1.0
docker tag kerneleye-ui:0.1.0 $REGISTRY/kerneleye-ui:0.1.0
docker push $REGISTRY/kerneleye-daemon:0.1.0
docker push $REGISTRY/kerneleye-ui:0.1.0
```

**5. Install the chart.**

For kind:

```bash
helm install kerneleye ./charts/kerneleye --namespace ebpf-telemetry \
  --set daemon.image.repository=kerneleye-daemon --set daemon.image.tag=0.1.0 \
  --set ui.image.repository=kerneleye-ui --set ui.image.tag=0.1.0
```

For a registry:

```bash
helm install kerneleye ./charts/kerneleye --namespace ebpf-telemetry \
  --set daemon.image.repository=$REGISTRY/kerneleye-daemon --set daemon.image.tag=0.1.0 \
  --set ui.image.repository=$REGISTRY/kerneleye-ui --set ui.image.tag=0.1.0
```

**Evaluation clusters:** add the following to either option to run a single MongoDB instance without persistent storage. Data is lost when the MongoDB pod is removed.

```bash
  --set mongo.replicas=1 --set mongo.persistence.enabled=false
```

## 5. Verify the installation

**5.1 Wait for each component.** The daemon starts after MongoDB is ready, which takes one to two minutes on a new installation.

```bash
kubectl -n ebpf-telemetry rollout status statefulset/kerneleye-mongo --timeout=5m
kubectl -n ebpf-telemetry rollout status daemonset/ebpf-daemon --timeout=5m
kubectl -n ebpf-telemetry rollout status deployment/kerneleye-scheduler --timeout=5m
kubectl -n ebpf-telemetry rollout status deployment/kerneleye-ui --timeout=5m
```

Skip the first command if you use an external MongoDB.

**5.2 Confirm one daemon pod per node.** The two counts must match.

```bash
kubectl get nodes --no-headers | wc -l
kubectl -n ebpf-telemetry get pods -l app.kubernetes.io/name=ebpf-daemon --no-headers | wc -l
```

**5.3 Check the API.** In one terminal:

```bash
kubectl -n ebpf-telemetry port-forward svc/ebpf-daemon 8080:8080
```

In another terminal. The response must be `OK`:

```bash
curl http://localhost:8080/health
```

## 6. Open the console

```bash
kubectl -n ebpf-telemetry port-forward svc/kerneleye-ui 3000:80
```

Open <http://localhost:3000>. The status at the bottom of the navigation shows **Live** when telemetry is arriving.

For permanent access, use an Ingress. Read [Security](#11-security) first, because the console has no login. Save the following as `kerneleye-values.yaml`:

```yaml
clusterName: production
ui:
  ingress:
    enabled: true
    className: nginx
    annotations:
      # Keeps live WebSocket connections open
      nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    hosts:
      - host: kerneleye.example.com
        paths:
          - path: /
            pathType: Prefix
```

Apply it as shown in [Configure](#7-configure).

## 7. Configure

| Setting | Default | Description |
|---|---|---|
| `clusterName` | empty | Name shown in the console |
| `daemon.port` | `8080` | Port the daemon uses on each node |
| `daemon.verboseLogs` | `false` | Logs every event. For debugging only. |
| `daemon.nodeSelector` | `{}` | Limits the nodes that run the daemon |
| `scheduler.enabled` | `true` | Installs the scheduler |
| `ui.enabled` | `true` | Installs the console |
| `ui.service.type` | `ClusterIP` | `ClusterIP`, `NodePort` or `LoadBalancer` |
| `ui.ingress.enabled` | `false` | Creates an Ingress for the console |
| `mongo.enabled` | `true` | Installs MongoDB |
| `mongo.replicas` | `3` | Number of MongoDB members |
| `mongo.persistence.size` | `5Gi` | Storage for each member |
| `mongo.persistence.storageClass` | cluster default | StorageClass for MongoDB |

The complete list is in [`charts/kerneleye/values.yaml`](../charts/kerneleye/values.yaml).

Apply changes with `helm upgrade`. Use the same chart source as the installation: `./charts/kerneleye`, or the `oci://` address together with its `--version`.

```bash
helm upgrade kerneleye ./charts/kerneleye --namespace ebpf-telemetry \
  --reuse-values -f kerneleye-values.yaml
```

**External MongoDB.** It must be a replica set. Store the connection string in a Secret, then add both settings to the install command:

```bash
kubectl -n ebpf-telemetry create secret generic kerneleye-mongo-uri \
  --from-literal=uri='mongodb://USER:PASSWORD@HOST:27017/kerneleye?replicaSet=rs0&authSource=admin'
```

```bash
  --set mongo.enabled=false --set mongo.existingSecret.name=kerneleye-mongo-uri
```

## 8. Enable optional features

**Scheduler.** Set the scheduler name in each workload that should use it. Other workloads are not affected.

```yaml
spec:
  template:
    spec:
      schedulerName: kerneleye-scheduler
```

**Routing.** Enable local redirect policies in an existing Cilium installation:

```bash
cilium config set enable-local-redirect-policy true
```

**Pod restart from the console.** The chart does not grant permission to delete pods, so the *Down Pod*, *Restart Pod* and *Delete Pod* actions are refused by default. To allow them in every namespace, apply:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: kerneleye-pod-restart
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["delete"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: kerneleye-pod-restart
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: kerneleye-pod-restart
subjects:
  - kind: ServiceAccount
    name: ebpf-daemon
    namespace: ebpf-telemetry
```

Anyone who can open the console can then delete pods. To limit this to one namespace, use a `Role` and `RoleBinding` instead.

**Metrics collection.** The daemon exposes Prometheus metrics at `/metrics` on its API port.

## 9. Upgrade and roll back

**Published release:**

```bash
helm upgrade kerneleye oci://ghcr.io/25-26j-434/charts/kerneleye \
  --version <new-version> --namespace ebpf-telemetry --reuse-values
```

**From source:** build and load the images with a **new tag**, then:

```bash
helm upgrade kerneleye ./charts/kerneleye --namespace ebpf-telemetry --reuse-values \
  --set daemon.image.tag=<new-tag> --set ui.image.tag=<new-tag>
```

**Roll back:**

```bash
helm history kerneleye --namespace ebpf-telemetry
helm rollback kerneleye <revision> --namespace ebpf-telemetry
```

## 10. Uninstall

```bash
helm uninstall kerneleye --namespace ebpf-telemetry
```

MongoDB volumes are kept so that data is not lost by accident. **The next command permanently deletes all stored rules, policies and settings:**

```bash
kubectl -n ebpf-telemetry delete pvc -l app.kubernetes.io/name=kerneleye-mongo
```

If the namespace contains nothing else, and you no longer need it:

```bash
kubectl delete namespace ebpf-telemetry
```

If you applied the optional pod restart permission:

```bash
kubectl delete clusterrolebinding,clusterrole kerneleye-pod-restart
```

## 11. Security

- **Privileged access.** The daemon runs as a privileged pod on the host network and process namespaces, because it loads eBPF programs. Install it in a dedicated namespace and restrict access to that namespace.
- **No authentication.** Neither the console nor the API has a login. Users who can reach them can view cluster data and change scaling rules and routing policies. Do not expose them to the internet without an authenticating proxy.
- **Node port.** The daemon listens on port 8080 of every node. Restrict that port to trusted networks with a firewall.
- **Bundled MongoDB.** For production, consider an external MongoDB with authentication enabled.

## 12. Troubleshooting

Start with these commands:

```bash
kubectl -n ebpf-telemetry get pods -o wide
kubectl -n ebpf-telemetry get events --sort-by=.lastTimestamp
kubectl -n ebpf-telemetry logs daemonset/ebpf-daemon --tail=100
```

| Symptom | Cause and resolution |
|---|---|
| Daemon pods are not created; events show `violates PodSecurity` | The namespace does not allow privileged pods. Repeat step 3.5. |
| Daemon stays in `Init:0/1` | It is waiting for MongoDB. Check `kubectl -n ebpf-telemetry get pvc`. A `Pending` volume usually means there is no default StorageClass. |
| Daemon is `Pending` with `didn't have free ports` | Port 8080 is in use on the node. Set `daemon.port` to a free port. |
| Daemon is in `CrashLoopBackOff` and the log mentions BTF | The node kernel does not meet the requirements in section 2. |
| `exec format error` | The node is not x86_64. Set `daemon.nodeSelector` to `kubernetes.io/arch: amd64`. |
| `ImagePullBackOff` | The cluster cannot reach the images. Repeat step 4 of Option B, or check registry access. |
| Scheduler stays in `Init:0/1` | It is waiting for the daemon API. Confirm that the daemon pods are ready. |
| Console opens but shows no data | Run `kubectl -n ebpf-telemetry get endpoints ebpf-daemon`. At least one address must be listed. |
| Restarting a pod from the console fails | See *Pod restart from the console* in section 8. |
| Routing reports an error for `ciliumlocalredirectpolicies` | Cilium is not installed, or local redirect policies are disabled. See section 8. |
| `kind create cluster` fails with `could not find a log line` | Run `sudo sysctl fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288`, then try again. |

To report a problem, open an issue in the [project repository](https://github.com/25-26J-434/k8s-runtime-aware-ebpf-orchestration/issues) and include the Kubernetes version, the node kernel version, the output of `helm list -n ebpf-telemetry`, and the daemon log.
