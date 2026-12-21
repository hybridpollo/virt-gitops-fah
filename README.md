# Folding @ Home Gitops Sample Applications For OpenShift

Argo CD / OpenShift GitOps use cases for OpenShift, built around Folding@home (FAH):

| Use case | Directory | Application |
|---|---|---|
| FAH clients as 8 Fedora VMs on OpenShift Virtualization (KubeVirt), configured by cloud-init | `vm-artifacts/` | `argocd/app-acanorex-fah-nodes.yaml` |
| FAH clients as a StatefulSet of 8 pods, from an image built in the cluster | `pod-artifacts/` | `argocd/app-acanorex-fah-pods.yaml` |
| fah-stats, a web app built and deployed through GitOps that charts FAH team and donor statistics | `fah-stats-artifacts/` | `argocd/app-acanorex-fah-stats.yaml` |

The use cases are independent of each other. They share only the `acanorex-fah-nodes` AppProject, created by `argocd/app-acanorex-appproject-bootstrap.yaml` from `bootstrap-artifacts/`. The AppProject allows only this repo as a source, the namespaces `acanorex-fah-virt`, `acanorex-fah-pods`, `fah-stats` and `openshift-gitops` as destinations, and `Project` and `Namespace` as cluster-scoped kinds.

All Applications auto-sync with `prune` and `selfHeal`. `ansible/` holds a standalone playbook for the VMs (dnf update and reboot) and isn't part of GitOps.

## Prerequisites

- OpenShift GitOps (Argo CD) and the Sealed Secrets controller.
- VMs: OpenShift Virtualization, the `fedora` DataSource in `openshift-virtualization-os-images`, and the Multus network `default/ac4rex-virt-net`.
- Pods and fah-stats: the internal image registry and a default StorageClass. fah-stats also needs outbound HTTPS to `api.foldingathome.org`.

## Deploying

Apply the bootstrap Application first, wait for it to sync the AppProject, then apply the use cases you want:

```sh
oc apply -f argocd/app-acanorex-appproject-bootstrap.yaml
oc apply -f argocd/app-acanorex-fah-nodes.yaml   # VMs
oc apply -f argocd/app-acanorex-fah-pods.yaml    # pods
oc apply -f argocd/app-acanorex-fah-stats.yaml   # fah-stats
```

Validate changes before pushing with `kubectl kustomize <directory>`, or `oc apply --dry-run=server --validate=strict -k <directory>` to catch misplaced fields.

## VMs (`vm-artifacts/`)

Each VM `vm-NN` is made of three pieces whose names must agree:

- `vm-NN.yaml`: the `VirtualMachine` `acanorex-fah-vm-NN`, with a disk cloned from the `fedora` DataSource and a bridge NIC on `default/ac4rex-virt-net`.
- `cloud-init/sealed-secret-vm-NN.yaml`: its cloud-init userdata, sealed (key `userdata`).
- `cloud-init/networkdata-vm-NN`: its static IP, `172.31.99.(230+NN)`, in plaintext. A `secretGenerator` in `kustomization.yaml` turns it into a Secret.

Keep plaintext userdata in the git-ignored `tmp/` directory and seal it per VM:

```sh
kubectl create secret generic acanorex-fah-vm-NN-cloudinit-userdata \
  -n acanorex-fah-virt --from-file=userdata=tmp/userdata-vm-NN \
  --dry-run=client -o yaml \
| kubeseal -o yaml > vm-artifacts/cloud-init/sealed-secret-vm-NN.yaml
```

Example `tmp/userdata-vm-NN`. Replace the placeholders, and give each VM a unique `machine-name`:

```yaml
#cloud-config
user: fedora
password: <password>
chpasswd: { expire: False }
shell: /bin/bash
ssh_authorized_keys:
  - <public-ssh-key>
write_files:
  - path: /etc/fah-client/config.xml
    permissions: '0644'
    owner: root:root
    content: |
      <config>
      <account-token>FAH account token</account-token>
      <machine-name>acanorex-fah-vm-NN</machine-name>
      <team>FAH team ID</team>
      <user>FAH user</user>
      </config>
runcmd:
  - [ curl, -fL, -o, /tmp/fah_client.rpm, https://download.foldingathome.org/releases/public/fah-client/debian-10-64bit/release/fah_client-8.5.6-1.x86_64.rpm ]
  - [ dnf, install, -y, /tmp/fah_client.rpm ]
```

## Pods (`pod-artifacts/`)

A StatefulSet `acanorex-fah` runs 8 pods with 8 CPUs each and a 10Gi PVC each at `/var/lib/fah-client`, which keeps every client's identity and work in progress. The BuildConfig `acanorex-fah-client` builds the image in the cluster (Fedora plus the FAH RPM). `entrypoint.sh` writes `config.xml` from the SealedSecret `acanorex-fah-client`, using the pod name as the machine name.

The StatefulSet pins the image by digest, so a new build reaches the pods only once its digest is committed. On a fresh cluster the first build gets a different digest from the one in git, so the pods stay in `ImagePullBackOff` until you commit it:

```sh
oc -n acanorex-fah-pods get istag acanorex-fah-client:latest -o jsonpath='{.image.dockerImageReference}'
```

Seal the client secret:

```sh
kubectl create secret generic acanorex-fah-client -n acanorex-fah-pods \
  --from-literal=account-token='<FAH account token>' \
  --from-literal=user='<FAH user>' \
  --from-literal=team='<FAH team ID>' \
  --dry-run=client -o yaml \
| kubeseal -o yaml > pod-artifacts/sealed-secret-fah-client.yaml
```

## fah-stats (`fah-stats-artifacts/`)

A small Python web app, served at https://fah-stats.apps.ovelab.acanorex.io, that shows the team's top 50 members and charts one donor's credit per hour and per day. The public FAH API keeps no history, so the app snapshots the donor's totals every hour into SQLite on the PVC `fah-stats-data`. Argo CD never prunes or deletes that PVC, because the history can't be recovered. The app doesn't use the VMs or pods; all its data comes from the FAH API.

Argo CD doesn't build the image. To release a new version, from the repo root:

```sh
oc -n fah-stats start-build fah-stats --from-dir=fah-stats-artifacts --follow
oc -n fah-stats get istag fah-stats:latest -o jsonpath='{.image.dockerImageReference}'
```

Put the printed reference in `image:` in `fah-stats-artifacts/deploy/deployment.yaml`, then commit and push. See `fah-stats-artifacts/README.md` for configuration, tests and running it locally.

## Secrets

FAH account tokens, passwords and SSH keys are committed only as Sealed Secrets. VM network configuration is committed in plaintext.
