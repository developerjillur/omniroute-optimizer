#!/bin/bash
# Keeps the three launchd jobs of the local OmniRoute at app priority.
#
# launchd starts a job that has no ProcessType as a "standard daemon": spawn type daemon (3), base priority 20,
# where an app runs at 31. The router is one single-threaded Node process and every Claude request of every
# session passes through it and through the two root daemons in front of it. Under CPU pressure a priority-20
# router got about a tenth of a core and the Agent Bridge answered "could not reach the local router", which the
# Claude app shows as "Server error" (measured 2026-12-06, nexa/docs/SERVICE-PRIORITY-AND-DB-MAINTENANCE-2026-12-06.md).
#
#   omni-daemon-priority.sh                         root: add ProcessType=Interactive to the two root daemons
#                                                   and reload them (a dated copy of each plist is kept and a
#                                                   daemon that does not come back gets its old plist again)
#   omni-daemon-priority.sh --check                 any user: the live plists and the running processes
#   omni-daemon-priority.sh --check-templates DIR   any user: every plist template in the deploy folder DIR
#
# Root cannot read an external drive on macOS (TCC): run the root mode from a copy on the internal disk.
set -u

AGENT_LABEL=com.nexalance.omniroute
DAEMON_LABELS="com.nexalance.omniroute-native-ingress com.nexalance.omni-local"
KEY_XML='<key>ProcessType</key><string>Interactive</string>'

plist_type() { /usr/bin/plutil -extract ProcessType raw -o - "$1" 2>/dev/null; }

check_templates() {
  local dir="$1" rc=0 f
  [ -d "$dir" ] || { echo "no such deploy folder: $dir" >&2; return 2; }
  # Every script in the deploy folder that writes a launchd plist of a long-running OmniRoute job.
  for f in omni-ctl.sh install-native-ingress.sh; do
    if [ ! -f "$dir/$f" ]; then echo "MISSING  $f"; rc=1; continue; fi
    if grep -qF "$KEY_XML" "$dir/$f"; then echo "ok       $f writes ProcessType=Interactive"
    else echo "FAIL     $f writes a plist with no ProcessType=Interactive (the job would start at priority 20)"; rc=1; fi
  done
  return $rc
}

job_pid() { # domain label
  launchctl print "$1/$2" 2>/dev/null | awk '/^\tpid =/{print $3; exit}'
}

check_live() {
  local rc=0 uid label plist pid pri domain
  uid="$(id -u)"
  for label in $AGENT_LABEL $DAEMON_LABELS; do
    if [ "$label" = "$AGENT_LABEL" ]; then plist="$HOME/Library/LaunchAgents/$label.plist"; domain="gui/$uid"
    else plist="/Library/LaunchDaemons/$label.plist"; domain=system; fi
    if [ ! -f "$plist" ]; then echo "skip     $label: not installed"; continue; fi
    if [ "$(plist_type "$plist")" != "Interactive" ]; then
      echo "FAIL     $label: plist has no ProcessType=Interactive"; rc=1; continue
    fi
    pid="$(job_pid "$domain" "$label")"
    if [ -z "$pid" ]; then echo "FAIL     $label: plist ok, job not running"; rc=1; continue; fi
    pri="$(ps -o pri= -p "$pid" 2>/dev/null | tr -d ' ')"
    if [ -n "$pri" ] && [ "$pri" -ge 31 ]; then echo "ok       $label: pid $pid, priority $pri"
    else echo "FAIL     $label: pid $pid runs at priority ${pri:-?} (reload it: the plist was changed after it started)"; rc=1; fi
  done
  return $rc
}

case "${1:-}" in
  --check) check_live; exit $? ;;
  --check-templates) check_templates "${2:-$(cd "$(dirname "$0")" && pwd)}"; exit $? ;;
  "") ;;
  *) echo "usage: $0 [--check | --check-templates DIR]" >&2; exit 2 ;;
esac

[ "$(id -u)" = "0" ] || { echo "run as root: sudo bash $0   (or --check / --check-templates DIR as any user)"; exit 1; }
LOGDIR=/Library/Logs/OmniRoute-Local; mkdir -p "$LOGDIR"
LOG="$LOGDIR/priority-$(date +%Y%m%d-%H%M%S).log"
log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*" | tee -a "$LOG"; }
loaded() { launchctl print "system/$1" >/dev/null 2>&1; }

fix_one() {
  local label="$1" plist="/Library/LaunchDaemons/$1.plist" bak i pid=""
  [ -f "$plist" ] || { log "$label: no plist, skipped"; return 0; }
  if [ "$(plist_type "$plist")" = "Interactive" ] && loaded "$label"; then
    pid="$(job_pid system "$label")"
    log "$label: already Interactive (pid ${pid:-?}, pri $(ps -o pri= -p "${pid:-0}" 2>/dev/null))"; return 0
  fi
  bak="$plist.before-processtype-$(date +%Y%m%d-%H%M%S).bak"
  cp -p "$plist" "$bak" || { log "$label: backup failed, skipped"; return 1; }
  cp -p "$plist" "$plist.new"
  if ! /usr/bin/plutil -replace ProcessType -string Interactive "$plist.new" || ! /usr/bin/plutil -lint "$plist.new" >/dev/null; then
    rm -f "$plist.new"; log "$label: plist edit failed, skipped"; return 1
  fi
  mv "$plist.new" "$plist"; chown root:wheel "$plist"; chmod 644 "$plist"
  launchctl bootout "system/$label" 2>/dev/null
  for i in $(seq 1 30); do loaded "$label" || break; sleep 1; done
  for i in 1 2 3 4 5; do launchctl bootstrap system "$plist" 2>>"$LOG" && break; sleep 2; loaded "$label" && break; done
  for i in $(seq 1 15); do pid="$(job_pid system "$label")"; [ -n "$pid" ] && break; sleep 1; done
  if [ -z "$pid" ]; then
    log "$label: did not start, restoring the previous plist"
    launchctl bootout "system/$label" 2>/dev/null; sleep 2
    cp -p "$bak" "$plist"; launchctl bootstrap system "$plist" 2>>"$LOG"
    return 1
  fi
  sleep 2
  log "$label: reloaded, pid $pid, pri $(ps -o pri= -p "$pid"), $(launchctl print "system/$label" | grep 'spawn type' | tr -d '\t')"
}

rc=0
for label in $DAEMON_LABELS; do fix_one "$label" || rc=1; done
log "done (rc=$rc), log: $LOG"
exit $rc
