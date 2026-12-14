#!/bin/sh
# The daemon or the Vite shell as a toyon proc, so toyon can run toyon: `dev.sh daemon` or
# `dev.sh shell`. `dev.sh clean` is the worktree's teardown.
#
# Two things have to move for a nested daemon. It binds $PORT, the port the supervisor polls to
# call the proc up and the preview proxy forwards to; the default 4141 belongs to whichever daemon
# is running this one. And it keeps its state elsewhere: state.json holds live records the daemon
# mutates and rewrites whole, so two daemons sharing ~/.toyon clobber each other's worktrees. One
# state dir per worktree, named after it, so parallel worktrees stay independent and a restart
# finds the same token.
#
# The shell is told the same state dir, because the preview is a browser origin that has never
# held this daemon's token and would otherwise knock with nobody to answer: Vite reads the token
# from there and writes it into the page (vite.config.ts). Both roles derive the dir here so the
# two cannot drift apart.
#
# The agent adapters are the exception to keeping state apart: a fresh state dir would download
# every one again, minutes before the nested composer takes a message. The nested daemon links
# each adapter from the running daemon's dir while both pin the same version, and fetches its own
# only once this worktree moves a pin.
#
# The state dir is named after the worktree and nothing else knows it exists, so it has to leave
# with the worktree: an adapter that moved a pin is hundreds of megabytes, and a dir per worktree
# ever made adds up. A restored worktree starts a nested daemon with no state, which is what a new
# one gets. A home named by TOYON_DEV_HOME was made by whoever named it and is left alone.
set -eu
home="${TOYON_DEV_HOME:-$HOME/.toyon-dev/$(basename "$(pwd)")}"
agents_from="${TOYON_AGENTS_FROM:-$HOME/.toyon/agents}"
need_port() {
  : "${PORT:?no PORT in the environment: run this through Toyon, not by hand}"
}
case "${1:-}" in
  daemon)
    need_port
    exec env TOYON_PORT="$PORT" TOYON_HOME="$home" TOYON_AGENTS_FROM="$agents_from" bun run --cwd packages/daemon dev
    ;;
  shell)
    need_port
    : "${DAEMON_URL:?no DAEMON_URL in the environment: the daemon proc has to run beside this one}"
    exec env TOYON_DAEMON_URL="$DAEMON_URL" TOYON_HOME="$home" bun run --cwd packages/shell dev
    ;;
  clean) [ -n "${TOYON_DEV_HOME:-}" ] || rm -rf "$home" ;;
  *) echo "usage: scripts/dev.sh daemon|shell|clean" >&2; exit 2 ;;
esac
