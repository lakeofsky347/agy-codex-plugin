#!/bin/sh
# Finder starts with a different PATH than a login shell.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$HOME/.local/share/mise/shims:$HOME/.asdf/shims"
if ! command -v node >/dev/null 2>&1; then
  for runtime in "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node; do
    if [ -x "$runtime" ]; then PATH=${runtime%/*}:$PATH; fi
  done
fi
exec node "$(dirname "$0")/dist/agy-codex.mjs" --desktop "$@"
