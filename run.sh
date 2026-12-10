#!/bin/sh
set -e

export PORT=8099
export DATA_DIR=/data
export MEDIA_DIR=/media/photobackup

if [ -f /data/options.json ]; then
  MAX=$(sed -n 's/.*"max_upload_mb": *\([0-9]*\).*/\1/p' /data/options.json)
  if [ -n "$MAX" ]; then
    export MAX_UPLOAD_MB="$MAX"
  fi
fi

echo "[photobackup] starting on port ${PORT}, media: ${MEDIA_DIR}, max upload: ${MAX_UPLOAD_MB} MB"
exec node /app/src/server.js
