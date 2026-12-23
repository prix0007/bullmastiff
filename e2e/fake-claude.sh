#!/bin/sh
# Test double for the Claude Code CLI (never contacts Anthropic).
# Signed out while a `.signed-out` file sits in FAKE_CLAUDE_STATE_DIR (a spec's own server sets it to
# its workspace, so parallel shards never see each other's marker), else next to this script.
if [ "$1" = "auth" ]; then
  if [ -f "${FAKE_CLAUDE_STATE_DIR:-$(dirname "$0")}/.signed-out" ]; then echo '{"loggedIn":false}'; else echo '{"loggedIn":true,"subscriptionType":"max","email":"e2e@example.com"}'; fi
  exit 0
fi
cat > /dev/null
echo '{"is_error":false,"structured_output":{"reply":"From your Claude subscription.","proposals":[]}}'
