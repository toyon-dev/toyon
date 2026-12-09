#!/bin/sh
# Runs as root only long enough to own the volume and move the secrets out of the environment, then
# drops to `toyon`. /data is the volume and that user's home folder, laid out as a home is on any
# machine: Toyon's state in ~/.toyon (transcripts, worktrees, the agent adapters), projects in
# ~/Projects, and ~/.claude and bun's cache beside them, so all of it survives restarts. Nothing of
# Toyon's sits where a project goes, so no project's name can be taken already.
set -eu

export HOME=/data
STATE="$HOME/.toyon"
mkdir -p "$STATE" "$HOME/Projects"

# Platform secrets arrive in the environment, and everything the daemon starts inherits its
# environment. The token and the git credentials go to files in the state folder, which the daemon
# reads and no agent may (packages/daemon/src/agent/sandbox.ts), and leave the environment before it
# starts.
if [ -n "${TOYON_TOKEN:-}" ]; then
  (umask 077 && printf %s "$TOYON_TOKEN" > "$STATE/token")
fi
if [ -n "${GITHUB_TOKEN:-}" ]; then
  (umask 077 && printf 'https://x-access-token:%s@github.com\n' "$GITHUB_TOKEN" > "$STATE/git-credentials")
fi
unset TOYON_TOKEN GITHUB_TOKEN
chown -R toyon:toyon /data

exec runuser -u toyon -- /bin/sh -c '
set -eu
export HOME=/data
STATE="$HOME/.toyon"
PROJECTS="$HOME/Projects"

git config --global user.name  >/dev/null 2>&1 || git config --global user.name  "toyon"
git config --global user.email >/dev/null 2>&1 || git config --global user.email "toyon@localhost"
git config --global init.defaultBranch main
if [ -f "$STATE/git-credentials" ]; then
  git config --global credential.helper "store --file=$STATE/git-credentials"
fi

# the first git repository in ~/Projects, by name; nothing when there is none
first_project() {
  for dir in "$PROJECTS"/*/; do
    if [ -e "${dir}.git" ]; then
      printf %s "${dir%/}"
      return
    fi
  done
}

# Only a daemon with no state yet is handed a project: one put in ~/Projects before the first
# start, or else one made here. From then on the daemon keeps its own list, and a project the
# person closed stays closed across restarts.
OPEN=""
if [ ! -f "$STATE/state.json" ]; then
  OPEN="$(first_project)"
  if [ -z "$OPEN" ] && [ -n "${TOYON_REPO_URL:-}" ]; then
    echo "cloning $TOYON_REPO_URL"
    # no folder named: git names it after the repository, which is the name the project then has
    (cd "$PROJECTS" && git clone "$TOYON_REPO_URL")
    OPEN="$(first_project)"
  elif [ -z "$OPEN" ]; then
    echo "scaffolding a vite react-ts starter"
    OPEN="$PROJECTS/starter"
    (cd "$PROJECTS" && bunx --bun create-vite@latest starter --template react-ts < /dev/null)
    # the run contract: listen on $PORT (vite ignores the variable by default)
    cat > "$OPEN/vite.config.ts" <<EOF
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.PORT) || 5173,
    strictPort: true,
  },
});
EOF
    # explicit settings: without them the daemon treats the detected procs as a guess and starts
    # nothing until the first-run card confirms
    mkdir -p "$OPEN/.toyon"
    cat > "$OPEN/.toyon/settings.json" <<EOF
{ "setup": ["bun install"], "run": { "web": "bun run dev" } }
EOF
    (cd "$OPEN" && bun install)
    (cd "$OPEN" && git init -q && git add -A && git commit -qm "vite react-ts starter")
  fi
fi

exec bun /app/dist/daemon.js ${OPEN:+"$OPEN"}
'
