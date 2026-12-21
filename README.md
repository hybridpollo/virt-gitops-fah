# virt-gitops-fah

GitOps manifests that run Folding@home (FAH) clients on OpenShift with Argo CD / OpenShift GitOps. The same workload is deployed two ways, to demonstrate Argo CD concepts:

- **As virtual machines** (`vm-artifacts/`): 8 Fedora VMs on OpenShift Virtualization (KubeVirt), each seeded with cloud-init that installs the FAH client and writes `/etc/fah-client/config.xml`.
- **As Kubernetes pods** (`pod-artifacts/`): a StatefulSet of 8 FAH client pods, each with its own persistent volume, built from an image the cluster builds itself.

## Contents

- `app-acanorex-appproject-bootstrap.yaml` — Argo CD Application (in the `default` project) syncing `bootstrap-artifacts/` into `openshift-gitops`.
- `bootstrap-artifacts/argocd-appproject.yaml` — the `acanorex-fah-nodes` AppProject, restricting sources to this repo, destinations to `acanorex-fah-virt`, `acanorex-fah-pods`, `fah-stats` and `openshift-gitops`, and cluster-scoped kinds to `Project` and `Namespace`.
- `app-acanorex-fah-nodes.yaml` — Argo CD Application syncing `vm-artifacts/` into the `acanorex-fah-virt` namespace.
- `app-acanorex-fah-pods.yaml` — Argo CD Application syncing `pod-artifacts/` into the `acanorex-fah-pods` namespace.
- `app-acanorex-fah-stats.yaml` — Argo CD Application syncing `fah-stats-artifacts/deploy/` into the `fah-stats` namespace.
- `fah-stats-artifacts/` — a small web app showing the FAH team's top contributors and one donor's score and work units per hour and per day. See `fah-stats-artifacts/README.md`.
- `ansible/` — standalone inventory and playbook for the VMs (dnf update and reboot). Not part of GitOps.

All Applications auto-sync with `prune` and `selfHeal` enabled.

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
- For the pods and the stats app: the internal image registry, and a default StorageClass.

## Deploying

```sh
oc apply -f app-acanorex-appproject-bootstrap.yaml
oc apply -f app-acanorex-fah-nodes.yaml   # VMs
oc apply -f app-acanorex-fah-pods.yaml    # pods
oc apply -f app-acanorex-fah-stats.yaml   # stats web app
```

Apply the stats app after the bootstrap Application has synced the AppProject; until then its sync is refused because `fah-stats` is not yet an allowed destination.

The pods show `ImagePullBackOff` for the first few minutes, until the first image build finishes; they then start on their own. Follow the build with `oc logs -f bc/acanorex-fah-client -n acanorex-fah-pods`.

The stats app's image is not built automatically. On a fresh cluster, build it and commit its digest as described in `fah-stats-artifacts/README.md`.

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

Validate the rendered manifests with `kubectl kustomize vm-artifacts`, `kubectl kustomize pod-artifacts` and `kubectl kustomize fah-stats-artifacts/deploy`.

## Disclaimer

Cloud-init userdata (FAH account token, cloud-init password, SSH public keys) is stored as Sealed Secrets. Network configuration is committed in plaintext.
