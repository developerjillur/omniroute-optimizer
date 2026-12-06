#!/bin/bash
# Stops the OmniRoute service, trims and compacts its database with omni-db-compact.cjs, starts it again.
# Keeps an APFS clone of the database until the service is healthy; restores it when anything fails.
# Every Claude session on this Mac goes through the service, so run this detached (nohup) and read its log.
set -u
U=$(id -u); DOM=gui/$U; L=com.nexalance.omniroute; P=$HOME/Library/LaunchAgents/$L.plist
DATA=$HOME/.omniroute-local; DB=$DATA/storage.sqlite; PKG=$HOME/.omniroute-runtime/lib/node_modules/omniroute
NODE=/usr/local/bin/node; HERE="$(cd "$(dirname "$0")" && pwd)"
SAFE=$DATA/db_backups/storage-before-compact-$(date +%Y%m%d-%H%M%S).sqlite
log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
ready() { [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://127.0.0.1:28128/healthz 2>/dev/null)" = "200" ]; }
loaded() { launchctl print $DOM/$L >/dev/null 2>&1; }
unload() { launchctl bootout $DOM/$L 2>/dev/null; for i in $(seq 1 70); do loaded || return 0; sleep 1; done; return 1; }
load() { for i in 1 2 3 4 5 6; do launchctl bootstrap $DOM "$P" 2>&1 && return 0; sleep 3; loaded && return 0; done; return 1; }
wait_ready() { for i in $(seq 1 90); do ready && return 0; sleep 2; done; return 1; }
restore() { log "restoring the database copy"; rm -f "$DB-wal" "$DB-shm"; cp -c "$SAFE" "$DB" || cp "$SAFE" "$DB"; }

[ -f "$DB" ] || { log "no database at $DB"; exit 1; }
log "stopping the service"; unload || { log "service did not stop; nothing changed"; load; exit 1; }
if lsof "$DB" >/dev/null 2>&1; then log "database still open by another process; nothing changed"; load; wait_ready; exit 1; fi
log "safety copy (APFS clone): $SAFE"
cp -c "$DB" "$SAFE" 2>/dev/null || cp "$DB" "$SAFE" || { log "safety copy failed; nothing changed"; load; wait_ready; exit 1; }
[ -f "$DB-wal" ] && cp "$DB-wal" "$SAFE-wal"
if "$NODE" "$HERE/omni-db-compact.cjs" "$DB" "$PKG"; then
  log "compaction finished"
else
  log "compaction FAILED"; restore; [ -f "$SAFE-wal" ] && cp "$SAFE-wal" "$DB-wal"
fi
log "starting the service"; load || log "warn: bootstrap reported failure"
if wait_ready; then
  log "READY  db=$(du -h "$DB" | cut -f1)  server pid $(cat $DATA/server/.pid 2>/dev/null) pri=$(ps -o pri= -p "$(cat $DATA/server/.pid 2>/dev/null)")"
else
  log "NOT READY after compaction: restoring the copy and starting again"
  unload; restore; [ -f "$SAFE-wal" ] && cp "$SAFE-wal" "$DB-wal"; load
  wait_ready && log "restored and ready" || log "RESTORED BUT NOT READY: check ~/Library/Logs/OmniRoute/service.err.log"
  exit 2
fi
for i in $(seq 1 30); do lsof -nP -iTCP:8443 -sTCP:LISTEN >/dev/null 2>&1 && { log "bridge listening on 8443"; break; }; sleep 2; done
log "done. safety copy kept at $SAFE (remove it once the service has run well)"
