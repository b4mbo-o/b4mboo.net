#!/bin/sh
set -eu
if [ "${RENEWED_LINEAGE:-}" = /etc/letsencrypt/live/xmr.b4mboo.net ]; then
    /usr/sbin/nginx -t
    /bin/systemctl reload nginx
fi
