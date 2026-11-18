# Running the project on Windows with WSL2

How to run, check and maintain this project on a Windows machine using WSL2 (Ubuntu), Docker Desktop and Kind.

## 1. How the setup is laid out

```
Windows
├─ E:\k8s-runtime-aware-ebpf-orchestration   ← your real repo (edit code here)
│   └─ frontend-next  → runs on Windows (npm run dev, :3100)
└─ WSL2 "Ubuntu" (runs as root)
    └─ ~/k8s-ebpf     ← a COPY of the repo, used only to build/deploy the backend
        └─ Docker Desktop → Kind cluster "ebpf-cluster" (3 nodes) → ebpf-daemon pods
```

- The **daemon (backend)** runs inside Kubernetes in WSL.
- The **frontend** runs on Windows and reaches the daemon through `localhost:8080`, a port-forward from WSL.
- The WSL copy was cloned from branch `feat/frontend-restructure`. Changes made in `E:\...` do **not** appear there until you pull them (section 6).

## 2. Opening WSL

In PowerShell:

```powershell
wsl -d Ubuntu              # open an Ubuntu shell (plain `wsl` opens docker-desktop)
wsl --set-default Ubuntu   # optional: make plain `wsl` open Ubuntu
wsl -l -v                  # list distros and whether they are Running
exit                       # leave the Ubuntu shell
```

Run one command without opening a shell: `wsl -d Ubuntu -u root -- kubectl get nodes`.

Tip: use Windows Terminal, or the VS Code "WSL" extension and run `code ~/k8s-ebpf` from Ubuntu.

## 3. Daily start-up (after a reboot)

1. **Start Docker Desktop** and wait until the engine is running.
2. Open Ubuntu: `wsl -d Ubuntu`
3. Check the cluster came back:

   ```bash
   kubectl get nodes                      # 3 nodes Ready (can take 1–3 min after boot)
   kubectl -n ebpf-telemetry get pods     # 3 ebpf-daemon pods Running
   ```

   The control plane can crash-loop for a few minutes while it warms up. Wait; do not rebuild.
4. **Port-forward** (leave this terminal open):

   ```bash
   kubectl -n ebpf-telemetry port-forward svc/ebpf-daemon 8080:8080
   ```

   This exits if the daemon pod restarts. A self-restarting version:

   ```bash
   while true; do kubectl -n ebpf-telemetry port-forward svc/ebpf-daemon 8080:8080; sleep 3; done
   ```
5. In a **Windows** terminal:

   ```powershell
   cd E:\k8s-runtime-aware-ebpf-orchestration\frontend-next
   npm run dev          # http://localhost:3100
   ```

### 3a. Routing and scaling need MongoDB (one-time, after creating the cluster)

Without Mongo the UI shows `503 routing backend not initialized`. The daemon connects to Mongo **only at startup**, so Mongo must exist first and the daemon must be restarted after it.

```bash
cd ~/k8s-ebpf/k8s
kubectl apply -f mongo-namespace.yaml -f mongo-headless.yaml
sed 's/replicas: 3/replicas: 1/' mongo-statefulset.yaml | kubectl apply -f -   # 1 member to save RAM
kubectl -n mongo wait --for=condition=ready pod/mongo-0 --timeout=300s
kubectl -n mongo exec mongo-0 -- mongosh --quiet --eval \
  'rs.initiate({_id:"rs0", members:[{_id:0, host:"mongo-0.mongo.mongo.svc.cluster.local:27017"}]})'
kubectl -n ebpf-telemetry rollout restart ds/ebpf-daemon
```

Check: `curl localhost:8080/api/policies` and `curl localhost:8080/api/scaling/rules` return 200 (`null` means empty, which is fine).
If Mongo restarts later, restart the daemon too.

## 4. How to check it is working

| What | Command | Good result |
|---|---|---|
| Nodes | `kubectl get nodes` | 3 × Ready |
| Cilium | `kubectl -n kube-system get pods -l k8s-app=cilium` | 3 × Running |
| Daemon pods | `kubectl -n ebpf-telemetry get pods -o wide` | 3 × 1/1 Running |
| Restarts | same command, RESTARTS column | 0 (1 or more = the known crash, see section 8) |
| eBPF alive | `kubectl -n ebpf-telemetry logs ds/ebpf-daemon --tail=20` | lines like `[TCP Metrics] …` |
| API | PowerShell: `curl http://localhost:8080/health` | `OK` |
| Metrics | `curl http://localhost:8080/metrics/json` | JSON with DNS/TCP numbers |
| Frontend | http://localhost:3100 | dashboard loads with data |

Generate traffic so charts are not empty:

```bash
cd ~/k8s-ebpf
kubectl apply -f k8s/test-services.yaml
kubectl get pods -A
```

## 5. Everyday commands

```bash
kubectl get pods -A                                        # everything in the cluster
kubectl -n ebpf-telemetry logs <pod> --tail=50 -f          # follow logs
kubectl -n ebpf-telemetry logs <pod> --previous            # logs from before a crash
kubectl -n ebpf-telemetry describe pod <pod>               # why a pod will not start
kubectl -n ebpf-telemetry rollout restart ds/ebpf-daemon   # restart the daemon
docker ps                                                  # the 3 Kind node containers
```

## 6. Changing code and redeploying

- **Frontend changes:** edit in `E:\...\frontend-next`. Hot reload handles it; nothing to do in WSL.
- **Daemon (Go) or eBPF changes:** they must reach the WSL copy, then be rebuilt:

  ```bash
  cd ~/k8s-ebpf
  git pull /mnt/e/k8s-runtime-aware-ebpf-orchestration feat/frontend-restructure   # your changes must be committed
  ./scripts/build-ebpf.sh        # only if eBPF C code changed
  ./scripts/rebuild-daemon.sh    # builds the image, loads it into Kind, redeploys
  ```

  `git pull` only brings in **committed** work. If you have not committed, copy the files with `cp`.
- **Dockerfile workaround:** in `~/k8s-ebpf/daemon/Dockerfile` the `apt-get` step was removed (and CA certificates are copied from the builder stage instead), because `archive.ubuntu.com` returned 403 on this network. If a pull overwrites it, the image build fails with that 403; re-apply the change or use a different network.
- Keep `scripts/*.sh` in LF line endings. Cloning inside WSL preserves them; do not copy scripts over from Windows.

## 7. Stopping and cleaning up

```bash
# Free RAM but keep everything: close the port-forward and npm run dev, then in PowerShell:
wsl --shutdown

# Remove the cluster completely (rebuild takes about 10 minutes):
kind delete cluster --name ebpf-cluster

# Rebuild from scratch:
cd ~/k8s-ebpf && ./scripts/setup-base-cluster.sh && ./scripts/rebuild-daemon.sh
```

**Resource limits.** WSL is capped at about 7.7 GB RAM by default (half of 15.6 GB). To set it explicitly, create `C:\Users\<you>\.wslconfig`:

```ini
[wsl2]
memory=7GB
processors=6
```

Then run `wsl --shutdown`. Do not go below about 6 GB or the control plane becomes unstable. Free disk on C: was about 16 GB; avoid pulling many extra images.

## 8. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `E_UNEXPECTED` when starting a distro | WSL too old | `wsl --update` |
| `kubectl`: `localhost:8080 refused` | Cluster not up or no kubeconfig | Check `docker ps`; start Docker Desktop |
| Nodes `NotReady` after boot | Cilium / control plane still starting | Wait 3–5 min; watch `kubectl -n kube-system get pods` |
| DaemonSet shows `0 desired` | controller-manager crash-looping (etcd slow) | Wait; it recovers once load drops |
| UI offline / empty | Port-forward died | Restart it (section 3, step 4) |
| One node blank for about 1 min | Known daemon panic; pod restarting | Wait; check RESTARTS |
| `apt` 403 errors | Network blocks `archive.ubuntu.com` over HTTP | Use the HTTPS mirror `https://mirrors.edge.kernel.org/ubuntu/` |
| Docker build very slow | Repo under `/mnt/e` | Build only from `~/k8s-ebpf` |
| Duplicate-key warning in the TCP events table | UI row key is not unique (timestamps are per second) | Fix in `TcpEventsTable.tsx` |

**Known daemon bug.** The daemon can panic with `reflect: slice index out of range` in `broadcastClusterUpdate` (`daemon/pkg/api/metrics_stream.go`), likely a data race while JSON-encoding a slice that another goroutine modifies. Kubernetes restarts the pod (about 50 seconds). It is intermittent; `go test -race` would confirm the cause.

## 9. Safe-use rules

- Keep the repo copy in `~/k8s-ebpf`, not on `/mnt/e` or `/mnt/c`. WSL scripts can delete Windows files through those paths.
- Everything in WSL runs as **root**. Read a script before running it with `sudo` or from an unfamiliar source.
- `wsl --unregister Ubuntu` **deletes the whole distro and its files**. Do not use it casually.
