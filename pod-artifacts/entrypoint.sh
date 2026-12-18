#!/bin/bash
# Writes config.xml from the pod's environment, then runs the FAH client in the
# foreground so it receives SIGTERM directly and logs to the container's stdout.
set -euo pipefail

: "${FAH_ACCOUNT_TOKEN:?missing from secret acanorex-fah-client}"
: "${FAH_USER:?missing from secret acanorex-fah-client}"
: "${FAH_TEAM:?missing from secret acanorex-fah-client}"
: "${POD_NAME:?set from metadata.name}"

DATA_DIR=/var/lib/fah-client
CONFIG=/tmp/config.xml
CPUS="${FAH_CPUS:-$(nproc)}"

if ! touch "${DATA_DIR}/.write-test" 2>/dev/null; then
  echo "ERROR: ${DATA_DIR} is not writable by uid $(id -u) gid $(id -g)" >&2
  exit 1
fi
rm -f "${DATA_DIR}/.write-test"

umask 077
cat > "${CONFIG}" <<XML
<config>
<account-token>${FAH_ACCOUNT_TOKEN}</account-token>
<machine-name>${POD_NAME}</machine-name>
<user>${FAH_USER}</user>
<team>${FAH_TEAM}</team>
<cpus>${CPUS}</cpus>
</config>
XML

echo "Starting fah-client as machine ${POD_NAME} with ${CPUS} CPUs"
cd "${DATA_DIR}"
exec /usr/bin/fah-client --config="${CONFIG}"
