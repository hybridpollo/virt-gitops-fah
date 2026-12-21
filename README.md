# Folding @ Home Gitops Sample Applications For OpenShift

GitOps manifests for OpenShift, deployed with Argo CD / OpenShift GitOps. The repository holds two independent things:

1. **Folding@home client examples.** Folding@home (FAH) clients, deployed two ways to demonstrate Argo CD concepts:
   - **As virtual machines** (`vm-artifacts/`): 8 Fedora VMs on OpenShift Virtualization (KubeVirt), each seeded with cloud-init that installs the FAH client and writes `/etc/fah-client/config.xml`.
   - **As Kubernetes pods** (`pod-artifacts/`): a StatefulSet of 8 FAH client pods, each with its own persistent volume, built from an image the cluster builds itself.
2. **fah-stats** (`fah-stats-artifacts/`): a standalone web application that reports Folding@home statistics. It doesn't run FAH, and it doesn't depend on, read from or manage the client examples. See [fah-stats](#fah-stats-independent-application) below.

The two only share the Argo CD AppProject they're deployed through.

## Contents

Shared:

- `app-acanorex-appproject-bootstrap.yaml` — Argo CD Application (in the `default` project) syncing `bootstrap-artifacts/` into `openshift-gitops`.
- `bootstrap-artifacts/argocd-appproject.yaml` — the `acanorex-fah-nodes` AppProject, restricting sources to this repo, destinations to `acanorex-fah-virt`, `acanorex-fah-pods`, `fah-stats` and `openshift-gitops`, and cluster-scoped kinds to `Project` and `Namespace`.

Folding@home client examples:

- `app-acanorex-fah-nodes.yaml` — Argo CD Application syncing `vm-artifacts/` into the `acanorex-fah-virt` namespace.
- `app-acanorex-fah-pods.yaml` — Argo CD Application syncing `pod-artifacts/` into the `acanorex-fah-pods` namespace.
- `ansible/` — standalone inventory and playbook for the VMs (dnf update and reboot). Not part of GitOps.

fah-stats:

- `app-acanorex-fah-stats.yaml` — Argo CD Application syncing `fah-stats-artifacts/deploy/` into the `fah-stats` namespace.
- `fah-stats-artifacts/` — the application's code, image build and manifests.

All Applications auto-sync with `prune` and `selfHeal` enabled.

The sections below, up to [fah-stats](#fah-stats-independent-application), cover the Folding@home client examples.

### `vm-artifacts/` (KubeVirt VMs)

- `kustomization.yaml` — the Project, 8 VMs, their sealed userdata secrets, and a `secretGenerator` per VM's networkdata secret.
- `project.yaml` — OpenShift `Project` for `acanorex-fah-virt`.
- `vm-XX.yaml` — KubeVirt `VirtualMachine` manifests (vm-01 … vm-08).
- `cloud-init/sealed-secret-vm-XX.yaml` — `SealedSecret` holding each VM's cloud-init userdata (key `userdata`).
- `cloud-init/networkdata-vm-XX` — static network config per VM (IPs 172.31.99.231 … .238), stored unencrypted.

### `pod-artifacts/` (StatefulSet)

- `kustomization.yaml` — lists the resources below and generates the entrypoint ConfigMap (with a hash suffix, so editing the script rolls the pods).
- `project.yaml` — OpenShift `Project` for `acanorex-fah-pods`.
- `imagestream.yaml`, `buildconfig.yaml` — build the FAH client image in the cluster (Fedora base + the FAH RPM) into the internal registry as `acanorex-fah-client:latest`.
- `service.yaml` — headless Service required by the StatefulSet.
- `statefulset.yaml` — 8 replicas (`acanorex-fah-0` … `-7`), 8 CPUs each, a 10Gi PVC per pod at `/var/lib/fah-client`, spread across worker nodes.
- `entrypoint.sh` — writes `config.xml` from the Secret and the pod name (used as the FAH machine name), then runs `fah-client`.
- `sealed-secret-fah-client.yaml` — `SealedSecret` `acanorex-fah-client` with keys `account-token`, `user` and `team`.

## Prerequisites

- OpenShift GitOps (Argo CD) installed, and the Sealed Secrets controller.
- For the VMs: OpenShift Virtualization, the `fedora` DataSource in `openshift-virtualization-os-images`, and the Multus network `default/ac4rex-virt-net`.
- For the pods: the internal image registry, and a default StorageClass.

## Deploying

```sh
oc apply -f app-acanorex-appproject-bootstrap.yaml
oc apply -f app-acanorex-fah-nodes.yaml   # VMs
oc apply -f app-acanorex-fah-pods.yaml    # pods
```

The pods show `ImagePullBackOff` for the first few minutes, until the first image build finishes; they then start on their own. Follow the build with `oc logs -f bc/acanorex-fah-client -n acanorex-fah-pods`.

## Sealing the pod secret

```sh
kubectl create secret generic acanorex-fah-client -n acanorex-fah-pods \
  --from-literal=account-token='<FAH account token>' \
  --from-literal=user='<FAH user>' \
  --from-literal=team='<FAH team ID>' \
  --dry-run=client -o yaml \
| kubeseal -o yaml > pod-artifacts/sealed-secret-fah-client.yaml
```

## Sealing cloud-init userdata

Plaintext userdata lives in the git-ignored `tmp/` directory and is never committed. Seal each VM's userdata under its own secret name:

```sh
kubectl create secret generic acanorex-fah-vm-NN-cloudinit-userdata \
  -n acanorex-fah-virt --from-file=userdata=tmp/userdata-vm-NN \
  --dry-run=client -o yaml \
| kubeseal -o yaml > vm-artifacts/cloud-init/sealed-secret-vm-NN.yaml
```

### Example cloud-init userdata

Reference `tmp/userdata-vm-NN` file. Replace the placeholders, and set a unique `machine-name` per VM (e.g. `acanorex-fah-vm-NN`).

```yaml
#cloud-config
user: fedora
password: <password>
chpasswd: { expire: False }
shell: /bin/bash
ssh_authorized_keys:
  - <public-ssh-key>
  - <public-ssh-key>
write_files:
  - path: /etc/fah-client/config.xml
    permissions: '0644'
    owner: root:root
    content: |
      <config>
      <account-token>Folding@Home Account Token</account-token>
      <machine-name>virtual-machine-hostname</machine-name>
      <team>Folding@Home Team ID</team>
      <user>Folding@Home User</user>
      </config>
runcmd:
  - [ curl, -fL, -o, /tmp/fah_client.rpm, https://download.foldingathome.org/releases/public/fah-client/debian-10-64bit/release/fah_client-8.5.6-1.x86_64.rpm ]
  - [ dnf, install, -y, /tmp/fah_client.rpm ]
```

Validate the rendered manifests with `kubectl kustomize vm-artifacts` and `kubectl kustomize pod-artifacts`.

### Disclaimer

Cloud-init userdata (FAH account token, cloud-init password, SSH public keys) is stored as Sealed Secrets. Network configuration is committed in plaintext.

## fah-stats (independent application)

fah-stats is a small web application that reports Folding@home statistics for one team and one donor. It is independent of the Folding@home client examples above. It doesn't run FAH, and it doesn't read from, depend on or manage the VMs or pods. All its data comes from the public FAH stats API at `https://api.foldingathome.org`, so it shows the same numbers whether or not those examples are running. It counts credit from all of the donor's machines, wherever they run.

It lives in this repository only to be deployed by the same Argo CD instance.

### Purpose

The public FAH stats site shows a donor's running totals, but no history of when the work was done. fah-stats fills that gap. It records the donor's totals every hour and charts the credit earned per hour and per day, next to a live leaderboard of the team.

### What it shows

- **Top contributors**: the team's top 50 members by score, with work units, each member's share of the team score and their global rank. The configured donor's row is highlighted.
- **My contributions**: the donor's totals, rank and active clients, plus score and work units charted per hour (last 24 hours) or per day (7 days, 30 days or all), with a table view and a time-zone picker.
- Text size and light/dark mode can be changed on the page.

### How it works

- A single Python process (standard library only) serves the page and a small JSON API, and takes a snapshot of the donor's totals at the top of every hour.
- The FAH API keeps no history, so the snapshots, stored in SQLite on a PersistentVolume, are the history. Charts start on the day the app was first deployed. Losing the volume loses the history.
- The team leaderboard is fetched live from the API and cached for 10 minutes.

### Reference

| | |
|---|---|
| URL | https://fah-stats.apps.ovelab.acanorex.io |
| Argo CD Application | `acanorex-fah-stats` (`app-acanorex-fah-stats.yaml`), project `acanorex-fah-nodes` |
| Namespace | `fah-stats` |
| Manifests | `fah-stats-artifacts/deploy/`: Namespace, ImageStream, BuildConfig, PVC, Deployment, Service, Route |
| Image | built in the cluster into ImageStream `fah-stats`, pinned by digest in `deploy/deployment.yaml` |
| Storage | PVC `fah-stats-data` (5Gi), protected from Argo CD pruning and deletion |
| Team and donor | team `11812`, donor `hybridpollo_alberto`, set in `deploy/deployment.yaml` |
| HTTP API | `/api/team`, `/api/donor`, `/healthz` |
| Configuration | environment variables, listed in `fah-stats-artifacts/README.md` |

### Prerequisites

- OpenShift GitOps (Argo CD), with the `acanorex-fah-nodes` AppProject synced by the bootstrap Application.
- The internal image registry, and a default StorageClass.
- Outbound HTTPS from the cluster to `api.foldingathome.org`.

### Deploying

```sh
oc apply -f app-acanorex-appproject-bootstrap.yaml   # if not already applied
oc apply -f app-acanorex-fah-stats.yaml
```

Apply `app-acanorex-fah-stats.yaml` after the bootstrap Application has synced the AppProject. Until then, Argo CD refuses the sync because `fah-stats` isn't yet an allowed destination.

Argo CD doesn't build the image. On a fresh cluster, build it once and commit its digest, as described in `fah-stats-artifacts/README.md`. Until then, the pod stays in `ImagePullBackOff`.

### Releasing a new version

From the repo root:

```sh
oc -n fah-stats start-build fah-stats --from-dir=fah-stats-artifacts --follow
oc -n fah-stats get istag fah-stats:latest -o jsonpath='{.image.dockerImageReference}'
```

Put the printed reference in `image:` in `fah-stats-artifacts/deploy/deployment.yaml`, then commit and push. Argo CD rolls out the new version.

Validate the manifests with `kubectl kustomize fah-stats-artifacts/deploy`. For the code, tests and local runs, see `fah-stats-artifacts/README.md`.
