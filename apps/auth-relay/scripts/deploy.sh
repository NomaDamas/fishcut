#!/usr/bin/env bash
# Deploys the auth relay to the user's Cloudflare account (#1128, README "배포"). Nothing here prints a value, an email or
# an account id; values reach wrangler only through stdin or the environment of one command.
#   bash apps/auth-relay/scripts/deploy.sh check     # names present, wrangler signed in with the account key
#   bash apps/auth-relay/scripts/deploy.sh secrets   # put the Worker secrets (values never on a command line)
#   bash apps/auth-relay/scripts/deploy.sh check-business | business-secrets # independent Business app only
#   bash apps/auth-relay/scripts/deploy.sh deploy    # wrangler deploy, then GET /health on the real address
# Where the values are:
#   - the Cloudflare account key in the global agents-env store: CLOUDFLARE_EMAIL, CLOUDFLARE_API_KEY (wrangler reads them);
#   - the relay's own values in the maintainer's git-ignored .env at the root of the main checkout (read with
#     `agents-env --local`, never written here): META_APP_ID, META_CONFIG_ID, META_APP_SECRET, TIKTOK_CLIENT_KEY,
#     TIKTOK_CLIENT_SECRET, FISHCUT_RELAY_STATE_KEY. FISHCUT_RELAY_ENV_DIR names another folder holding that .env.
set -euo pipefail
RELAY=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WRANGLER_TS="$RELAY/scripts/wrangler.ts"
# the main checkout (the first worktree) holds the .env; a worktree has none
ENV_DIR=${FISHCUT_RELAY_ENV_DIR:-$(git -C "$RELAY" worktree list --porcelain | awk 'NR == 1 { print $2 }')}

CF=(CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY)
# Worker secret name=.env name (the Worker's STATE_KEY is FISHCUT_RELAY_STATE_KEY in the .env)
SECRETS=(
    META_APP_ID=META_APP_ID
    META_CONFIG_ID=META_CONFIG_ID
    META_APP_SECRET=META_APP_SECRET
    TIKTOK_CLIENT_KEY=TIKTOK_CLIENT_KEY
    TIKTOK_CLIENT_SECRET=TIKTOK_CLIENT_SECRET
    STATE_KEY=FISHCUT_RELAY_STATE_KEY
)
# Business credentials are independent. Never rotate other secrets to enable this app.
case "${1:-check}" in
check-business|business-secrets)
    SECRETS=(
        TIKTOK_BUSINESS_APP_ID=TIKTOK_BUSINESS_APP_ID
        TIKTOK_BUSINESS_APP_SECRET=TIKTOK_BUSINESS_APP_SECRET
    )
    ;;
esac
wrangler() { agents-env run "${CF[@]}" -- bun "$WRANGLER_TS" "$@"; }

check() {
    local global local_names missing=0
    global=$(agents-env ls 2>/dev/null | awk '{print $1}')
    local_names=$(cd "$ENV_DIR" && agents-env --local ls 2>/dev/null | awk '{print $1}')
    for n in "${CF[@]}"; do
        if grep -qx "$n" <<<"$global"; then echo "PASS global agents-env has $n"; else echo "FAIL global agents-env has no $n"; missing=1; fi
    done
    for n in "${SECRETS[@]#*=}"; do
        if grep -qx "$n" <<<"$local_names"; then echo "PASS .env of the main checkout has $n"; else echo "FAIL .env of the main checkout has no $n"; missing=1; fi
    done
    # grep reads all of it (-q would close the pipe early and pipefail would count that as a failure)
    if wrangler whoami 2>&1 | grep -i "logged in with" >/dev/null; then echo "PASS wrangler signs in with the account key"; else echo "FAIL wrangler is not signed in"; missing=1; fi
    return "$missing"
}

case "${1:-check}" in
check|check-business) check ;;
secrets|business-secrets)
    check
    for pair in "${SECRETS[@]}"; do
        secret=${pair%%=*} source=${pair#*=}
        # the global run gives the account key, the local run (in the .env's folder) the one value; it goes through
        # stdin only (printf is a shell builtin, so the value is on no command line)
        upload_status=0
        (cd "$ENV_DIR" && agents-env run "${CF[@]}" -- agents-env --local run "$source" -- \
            sh -c 'printf %s "$(printenv "$1")" | bun "$3" secret put "$2"' _ "$source" "$secret" "$WRANGLER_TS") |
            grep -E "Success|ERROR|✘" || upload_status=${PIPESTATUS[0]}
        # No matching display line is harmless; an upload failure must stop the remaining secrets.
        if [ "$upload_status" -ne 0 ]; then
            echo "FAIL uploading Worker secret $secret" >&2
            exit "$upload_status"
        fi
    done
    ;;
deploy)
    check
    wrangler deploy
    url=$(bun -p "require('$RELAY/../../packages/core/publishing/oauth.json').authRelayUrl")
    curl -fsS "$url/health" && echo
    ;;
*)
    echo "usage: deploy.sh check|secrets|check-business|business-secrets|deploy" >&2
    exit 2
    ;;
esac
