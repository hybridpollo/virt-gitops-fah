# virt-gitops-fah

GitOps manifests for deploying Folding@home (FAH) client VMs on OpenShift Virtualization (KubeVirt) via Argo CD / OpenShift GitOps — a demo of GitOps-based virtual machine provisioning.

## Purpose

Provision 4 Fedora VMs as KubeVirt `VirtualMachine` objects, each seeded with cloud-init that installs the FAH client (RPM download + `dnf`) and writes `/etc/fah-client/config.xml` (account token, team, unique machine name per VM).

## Contents

- `app-acanorex-appproject-bootstrap.yaml` — Argo CD Application (in the `default` project) syncing `bootstrap-artifacts/` into `openshift-gitops`.
- `app-acanorex-fah-nodes.yaml` — Argo CD Application (in the `acanorex-fah-nodes` project) syncing `app-artifacts/` into the `acanorex-virt-fah` namespace.
- `bootstrap-artifacts/argocd-appproject.yaml` — the `acanorex-fah-nodes` AppProject, restricting sources to this repo and destinations to `acanorex-virt-fah` / `openshift-gitops`.
- `app-artifacts/kustomization.yaml` — Kustomize base: the Project, 4 VMs, their sealed userdata secrets, and a `secretGenerator` per VM's networkdata secret.
- `app-artifacts/project.yaml` — OpenShift `Project` for the target namespace.
- `app-artifacts/vm-XX.yaml` — KubeVirt `VirtualMachine` manifests (vm-01 … vm-04).
- `app-artifacts/cloud-init/sealed-secret-vm-XX.yaml` — `SealedSecret` holding each VM's cloud-init userdata (key `userdata`).
- `app-artifacts/cloud-init/networkdata-vm-XX` — static network config per VM (IPs 172.31.99.231 … .234), stored unencrypted.

Both Applications auto-sync with `prune` and `selfHeal` enabled.

## Prerequisites

- OpenShift GitOps (Argo CD) and OpenShift Virtualization installed.
- Sealed Secrets controller installed.
- `fedora` DataSource available in `openshift-virtualization-os-images`.
- Multus network `default/ac4rex-virt-net`.

## Deploying

```sh
oc apply -f app-acanorex-appproject-bootstrap.yaml
oc apply -f app-acanorex-fah-nodes.yaml
```

## Sealing cloud-init userdata

Plaintext userdata lives in the git-ignored `tmp/` directory and is never committed. Seal each VM's userdata under its own secret name:

```sh
kubectl create secret generic acanorex-fah-vm-NN-cloudinit-userdata \
  -n acanorex-virt-fah --from-file=userdata=tmp/userdata-vm-NN \
  --dry-run=client -o yaml \
| kubeseal -o yaml > app-artifacts/cloud-init/sealed-secret-vm-NN.yaml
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

Validate the rendered manifests with `kubectl kustomize app-artifacts`.

## Disclaimer

Cloud-init userdata (FAH account token, cloud-init password, SSH public keys) is stored as Sealed Secrets. Network configuration is committed in plaintext.
