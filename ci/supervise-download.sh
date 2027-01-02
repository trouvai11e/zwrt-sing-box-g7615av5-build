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
leftovers=0
trap 'cancelled=1' INT TERM HUP
trap 'leftovers=1' USR2
setpriv --pdeathsig USR1 bash -s -- "$$" "$@" 3>&- <<'GROUP' &
    trap 'kill -KILL -- -$$' USR1
    trap 'sleep 0.5 & wait "$!"; kill -KILL -- -$$' TERM
    supervisor=$1
    [[ $PPID == "$supervisor" ]] || exit 130
    shift
    has_peers() {
        local members scanner pid group state probe=$BASHPID
        members=$(printf '%s\n' "$BASHPID"; exec ps -eo pid=,pgid=,stat=) || return 0
        {
            read -r scanner
            while read -r pid group state; do
                if [[ $group == "$$" && $pid != "$$" && $pid != "$probe" && $pid != "$scanner" && $state != Z* ]]; then
                    return 0
                fi
            done
        } <<<"$members"
        return 1
    }
    # The top-level download recipe chains submakes with semicolons. Keep -e
    # local to that recipe so an early failure cannot be hidden by the last one.
    make "$@" -f Makefile -f - download <<< 'download: private .SHELLFLAGS := -ec' &
    wait "$!"
    rc=$?
    # Bash can run the parent-death trap during wait even if ps is blocked.
    has_peers &
    if wait "$!"; then
        # Keep the parent-death trap armed until the supervisor cleans the group.
        kill -USR2 "$supervisor" 2>/dev/null || kill -KILL -- -$$
        while :; do sleep 0.1 & wait "$!"; done
    fi
    exit "$rc"
GROUP
job=$!
trap 'cleanup; exit 130' INT TERM HUP
if (( cancelled )); then cleanup; exit 130; fi
# Linux reports monotonic uptime in seconds with two fractional digits.
read -r start _ < /proc/uptime || { cleanup; exit 125; }
while kill -0 "$job" 2>/dev/null; do
    kill -0 "$owner" 2>/dev/null || { cleanup; exit 130; }
    if (( leftovers )); then cleanup; exit 125; fi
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
