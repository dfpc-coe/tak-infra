#!/bin/bash
set -euo pipefail

for env in LOG_GROUP LOG_STREAM_PREFIX AWS_REGION; do
    if [[ -z "${!env:-}" ]]; then
        echo "not ok - Logs - ${env} Environment Variable not set"
        exit 1
    fi
done

TASK_ID="${TASK_ID:-}"
if [[ -z "${TASK_ID}" && -n "${ECS_CONTAINER_METADATA_URI_V4:-}" ]]; then
    TaskARN=$(curl -fsS --retry 5 --retry-all-errors --max-time 5 "${ECS_CONTAINER_METADATA_URI_V4}/task" \
        | sed -n 's/.*"TaskARN":"\([^"]*\)".*/\1/p')
    TASK_ID="${TaskARN##*/}"
fi
export TASK_ID="${TASK_ID:-unknown}"

echo "ok - Logs - Shipping /opt/tak/logs to ${LOG_GROUP} as ${LOG_STREAM_PREFIX}/<log name>/${TASK_ID}"

exec /fluent-bit/bin/fluent-bit -c /fluent-bit/etc/takserver.yaml "$@"
