#!/bin/bash
# Load probe for the local router: is it still served when the CPUs are oversubscribed?
#
#   omni-load-ab-test.sh [BUSY_THREADS=84] [NICE=0] [SECONDS=15]
#
# Three loops request /login from the router (its main thread at work) while BUSY_THREADS busy loops compete for
# the CPUs; the health endpoint is timed throughout. It sends no model request and needs no key.
# Reference, Mac Studio M4 Max, 2026-12-06, 84 threads, 15 s: 63 pages and health p50 336 ms with the service at
# launchd's default priority 20; 1,484 pages and p50 3 ms at priority 31 (ProcessType=Interactive).
B=${1:-84}; NI=${2:-0}; S=${3:-15}; PID=$(cat ~/.omniroute-local/server/.pid)
echo "server pid $PID pri=$(ps -o pri= -p $PID)  burners=$B nice=$NI secs=$S  load: $(sysctl -n vm.loadavg)"
T=$(mktemp -d "${TMPDIR:-/tmp}/omni-ab.XXXX")
trap 'rm -rf "$T"' EXIT
end=$(( $(date +%s) + S ))
for i in 1 2 3; do ( n=0; while [ $(date +%s) -lt $end ]; do [ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' http://127.0.0.1:28128/login)" = "200" ] && n=$((n+1)); done; echo $n > $T/login.$i ) & done
for i in $(seq 1 $B); do nice -n $NI perl -e 'my $e='"$end"'; 1 while time<$e' & done
sleep 2
while [ $(date +%s) -lt $end ]; do curl -s -m 20 -o /dev/null -w "%{time_total}\n" http://127.0.0.1:28128/api/health >> $T/health; perl -e 'select(undef,undef,undef,0.1)'; done
CPU=$(ps -o %cpu= -p $PID)
wait
sort -n $T/health | awk -v cpu="$CPU" '{a[NR]=$1} END{printf "health n=%d  p50=%.0fms  p90=%.0fms  max=%.0fms   (server cpu %s%%)\n", NR, a[int(NR*0.5)+1]*1000, a[int(NR*0.9)+1]*1000, a[NR]*1000, cpu}'
echo "login pages served (HTTP 200 only): $(cat $T/login.* | paste -sd+ - | bc) in ${S}s"
