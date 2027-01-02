#!/usr/bin/env bash
exec 3>&2 2>&1
set -m
owner=$PPID
limit=$1
shift
cleanup() {
    trap '' INT TERM HUP
    kill -TERM -- "-$job" 2>/dev/null || :
    for _ in 1 2 3 4 5; do
        kill -0 -- "-$job" 2>/dev/null || break
        sleep 0.1
    done
    kill -KILL -- "-$job" 2>/dev/null || :
    wait "$job" 2>/dev/null || :
    for _ in 1 2 3 4 5; do
        kill -0 -- "-$job" 2>/dev/null || return 0
        sleep 0.1
    done
    exit 125
}
cancelled=0
trap 'cancelled=1' INT TERM HUP
setpriv --pdeathsig USR1 bash -s -- "$$" "$@" 3>&- <<'GROUP' &
    trap 'kill -KILL -- -$$' USR1
    trap 'sleep 0.5 & wait "$!"; kill -KILL -- -$$' TERM
    [[ $PPID == "$1" ]] || exit 130
    shift
    make "$@" download &
    wait "$!"
GROUP
job=$!
trap 'cleanup; exit 130' INT TERM HUP
if (( cancelled )); then cleanup; exit 130; fi
# Linux reports monotonic uptime in seconds with two fractional digits.
read -r start _ < /proc/uptime || { cleanup; exit 125; }
while kill -0 "$job" 2>/dev/null; do
    kill -0 "$owner" 2>/dev/null || { cleanup; exit 130; }
    read -r now _ < /proc/uptime || { cleanup; exit 125; }
    if (( 10#${now/./} - 10#${start/./} >= limit )); then
        while read -r group pid name; do
            [[ $group == "$job" ]] || continue
            echo "active: $name"
            cwd=$(readlink "/proc/$pid/cwd") || continue
            [[ $cwd == "$PWD/"* ]] && echo "active task: ${cwd#"$PWD/"}"
        done < <(ps -eo pgid=,pid=,comm=)
        cleanup
        exit 124
    fi
    if (( limit >= 1000 )); then sleep 1; else sleep 0.05; fi
done
wait "$job"
rc=$?
if kill -0 -- "-$job" 2>/dev/null; then cleanup; exit 125; fi
if (( rc != 0 )); then echo make >&3; fi
exit "$rc"
