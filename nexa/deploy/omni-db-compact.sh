#!/bin/bash
# Stops the OmniRoute service, trims and compacts its database with omni-db-compact.cjs, starts it again.
# Keeps a copy of the database (an APFS clone) and its -wal until the service is healthy; puts them back when the
# compaction or the start fails. Every Claude session on this Mac goes through the service, so run this detached
# (nohup) and read its log.
#
# Exit status: 0 compacted and serving; 1 nothing changed, or the compaction failed and the copy is back and
# serving; 2 the service did not come up after the compaction and the copy was put back; 3 the copy could not be
# put back (the service is left stopped and the copy's path is printed); 130 interrupted (the service is started).
set -u
U=$(id -u); DOM=gui/$U; L=com.nexalance.omniroute; P=$HOME/Library/LaunchAgents/$L.plist
DATA=$HOME/.omniroute-local; DB=$DATA/storage.sqlite; PKG=$HOME/.omniroute-runtime/lib/node_modules/omniroute
NODE=/usr/local/bin/node; HERE="$(cd "$(dirname "$0")" && pwd)"
SAFE=$DATA/db_backups/storage-before-compact-$(date +%Y%m%d-%H%M%S).sqlite
log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
ready() { [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://127.0.0.1:28128/healthz 2>/dev/null)" = "200" ]; }
loaded() { launchctl print "$DOM/$L" >/dev/null 2>&1; }
unload() { launchctl bootout "$DOM/$L" 2>/dev/null; local i; for i in $(seq 1 70); do loaded || return 0; sleep 1; done; return 1; }
load() { local i; for i in 1 2 3 4 5 6; do launchctl bootstrap "$DOM" "$P" 2>&1 && return 0; sleep 3; loaded && return 0; done; return 1; }
wait_ready() { local i; for i in $(seq 1 90); do ready && return 0; sleep 2; done; return 1; }
in_use() { lsof "$DB" >/dev/null 2>&1; }
# Puts the copy back. Returns 1 when a copy step fails: the caller must then leave the service stopped.
restore() {
  log "restoring the database copy"
  rm -f "$DB-wal" "$DB-shm"
  cp -c "$SAFE" "$DB" 2>/dev/null || cp "$SAFE" "$DB" || return 1
  if [ -f "$SAFE-wal" ]; then cp "$SAFE-wal" "$DB-wal" || return 1; fi
  return 0
}
restore_failed() {
  log "RESTORE FAILED: the service is left stopped. The copy is at $SAFE (and $SAFE-wal). Copy it back by hand,"
  log "then: launchctl bootstrap $DOM $P"
  trap - INT TERM
  exit 3
}

[ -f "$DB" ] || { log "no database at $DB"; exit 1; }
[ -f "$HERE/omni-db-compact.cjs" ] && [ -x "$NODE" ] || { log "omni-db-compact.cjs or $NODE is missing; nothing changed"; exit 1; }
mkdir -p "$DATA/db_backups" || { log "cannot create $DATA/db_backups; nothing changed"; exit 1; }

log "stopping the service"
if ! unload; then log "service did not stop; nothing changed"; load; exit 1; fi
# From here an interrupt must not leave the service down. SQLite keeps the file consistent when the job is killed.
trap 'log "interrupted: starting the service again"; load; exit 130' INT TERM
if in_use; then log "database still open by another process; nothing changed"; trap - INT TERM; load; wait_ready; exit 1; fi

log "safety copy (APFS clone): $SAFE"
if ! { cp -c "$DB" "$SAFE" 2>/dev/null || cp "$DB" "$SAFE"; }; then
  log "safety copy failed; nothing changed"; trap - INT TERM; load; wait_ready; exit 1
fi
if [ -f "$DB-wal" ] && ! cp "$DB-wal" "$SAFE-wal"; then
  log "safety copy of the -wal failed; nothing changed"; rm -f "$SAFE" "$SAFE-wal"; trap - INT TERM; load; wait_ready; exit 1
fi

rc=0; compacted=0
if "$NODE" "$HERE/omni-db-compact.cjs" "$DB" "$PKG"; then
  compacted=1; log "compaction finished"
else
  rc=1; log "compaction FAILED"
  restore || restore_failed
fi

log "starting the service"; load || log "warn: bootstrap reported failure"
if wait_ready; then
  log "READY  db=$(du -h "$DB" | cut -f1)  server pid $(cat "$DATA/server/.pid" 2>/dev/null) pri=$(ps -o pri= -p "$(cat "$DATA/server/.pid" 2>/dev/null)" 2>/dev/null)"
elif [ "$compacted" = 1 ]; then
  rc=2; log "NOT READY after compaction: putting the copy back"
  if ! unload || in_use; then
    log "cannot stop the service to put the copy back; the compacted database stays. Copy: $SAFE"
    trap - INT TERM; exit 2
  fi
  restore || restore_failed
  load || log "warn: bootstrap reported failure"
  if wait_ready; then log "restored and ready"; else log "RESTORED BUT NOT READY: read ~/Library/Logs/OmniRoute/service.err.log"; fi
else
  log "NOT READY after the restore: read ~/Library/Logs/OmniRoute/service.err.log"
fi
trap - INT TERM

bridge=0
for i in $(seq 1 30); do
  if lsof -nP -iTCP:8443 -sTCP:LISTEN >/dev/null 2>&1; then bridge=1; log "bridge listening on 8443"; break; fi
  sleep 2
done
if [ "$bridge" = 0 ]; then log "bridge NOT listening on 8443 after 60 s"; [ "$rc" = 0 ] && rc=1; fi

case "$rc" in
  0) log "done: compacted. The copy is kept at $SAFE (remove it once the service has run well)" ;;
  1) if [ "$compacted" = 1 ]; then log "done with a warning (bridge not listening). Copy: $SAFE"; else log "done: compaction failed, the database was restored. Copy: $SAFE"; fi ;;
  *) log "done: the service did not start on the compacted database, the copy was put back. Copy: $SAFE" ;;
esac
exit "$rc"
