#!/usr/bin/env bash
#
# Apply a policy from turnkey/policy.json to the Turnkey organization.
#
#   ./turnkey/apply-policy.sh <id> [--apply]
#
# DRY RUN BY DEFAULT: it looks the policy up (read-only) and prints the request
# it would send. Only `--apply` changes Turnkey — a human runs that, after the
# PR that changed policy.json is merged (AGENTS.md > Turnkey).
#
# Resolves the target by the `policyId` pinned in policy.json (by `policyName`
# only when that is null), then sends update_policy if it exists and
# create_policy if not. Never deletes. Why a script: the envelope needs a fresh
# `timestampMs`, create and update spell the fields differently (`condition`
# vs `policyCondition`, ...), and a second create_policy silently adds another
# policy instead of replacing the first.
#
# Requires the turnkey CLI and jq, and the ROOT user's API key ($TK_ADMIN_KEY,
# the key name in ~/.config/turnkey/keys): the bridge's own key is non-root and
# can only sign transactions.
#
# Modeled on hackdays-io/toban pkgs/extensions/discord-bot/turnkey/apply-policy.sh
# (MIT License, Copyright (c) 2024 Hackdays; the full notice is in src/signer/turnkey.ts).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
POLICY_FILE="$SCRIPT_DIR/policy.json"
ADMIN_KEY="${TK_ADMIN_KEY:-toban-turnkey-admin}"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v jq >/dev/null || die "jq not found"
[ -f "$POLICY_FILE" ] || die "policy file not found: $POLICY_FILE"

ID=""
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --apply)   APPLY=1 ;;
    --dry-run) APPLY=0 ;;
    -*)        die "unknown flag: $arg" ;;
    *)         [ -z "$ID" ] || die "only one policy id may be given"; ID="$arg" ;;
  esac
done

if [ -z "$ID" ]; then
  printf 'usage: %s <%s> [--apply]\n' \
    "$(basename "$0")" "$(jq -r '[.policies[].id] | join("|")' "$POLICY_FILE")" >&2
  exit 64
fi

command -v turnkey >/dev/null || die "turnkey CLI not found (https://docs.turnkey.com)"

ORG="${TK_ORG:-$(jq -r '.organizationId' "$POLICY_FILE")}"
[ -n "$ORG" ] && [ "$ORG" != "null" ] || die "organizationId missing from $POLICY_FILE (or set TK_ORG)"

PARAMS="$(jq -c --arg id "$ID" '.policies[] | select(.id == $id) | .parameters' "$POLICY_FILE")"
[ -n "$PARAMS" ] || die "no policy with id '$ID' in $POLICY_FILE"
POLICY_NAME="$(jq -r '.policyName' <<<"$PARAMS")"
PINNED_ID="$(jq -r --arg id "$ID" '.policies[] | select(.id == $id) | .policyId // ""' "$POLICY_FILE")"

# Read-only, so it runs in the dry run too: create or update is the point of it.
echo "--> looking up policy '$ID' in org $ORG" >&2
LIVE="$(
  turnkey request --path /public/v1/query/list_policies \
    -k "$ADMIN_KEY" --organization "$ORG" --body "{\"organizationId\":\"$ORG\"}"
)"

# The pinned id wins over the name: matching on a renamed policy's name would
# create a second policy and leave the old one granting.
if [ -n "$PINNED_ID" ]; then
  EXISTING="$(jq -r --arg pid "$PINNED_ID" \
    '[.policies[] | select(.policyId == $pid) | .policyId] | .[0] // ""' <<<"$LIVE")"
  [ -n "$EXISTING" ] || die "policy.json pins policyId $PINNED_ID for '$ID', but the org has no such policy.
       It was probably deleted out of band. Set \"policyId\": null in policy.json to create a fresh one."
else
  EXISTING="$(jq -r --arg n "$POLICY_NAME" \
    '[.policies[] | select(.policyName == $n) | .policyId] | .[0] // ""' <<<"$LIVE")"
  [ -z "$EXISTING" ] || echo "--> note: '$POLICY_NAME' exists as $EXISTING; pin it as \"policyId\" in policy.json" >&2
fi

if [ -n "$EXISTING" ]; then
  ACTION="update"
  API_PATH="/public/v1/submit/update_policy"
  ACTIVITY="ACTIVITY_TYPE_UPDATE_POLICY_V2"
  BODY_PARAMS="$(jq -c --arg pid "$EXISTING" \
    '{policyId: $pid, policyName, policyEffect: .effect,
      policyCondition: .condition, policyConsensus: .consensus, policyNotes: .notes}' <<<"$PARAMS")"
  echo "--> policyId $EXISTING exists: UPDATE in place" >&2
else
  ACTION="create"
  API_PATH="/public/v1/submit/create_policy"
  ACTIVITY="ACTIVITY_TYPE_CREATE_POLICY_V3"
  BODY_PARAMS="$PARAMS"
  echo "--> no policy '$POLICY_NAME': CREATE" >&2
fi

BODY="$(jq -n --arg t "$ACTIVITY" --arg org "$ORG" --argjson p "$BODY_PARAMS" \
  '{type: $t, timestampMs: (now * 1000 | floor | tostring), organizationId: $org, parameters: $p}')"

if [ "$APPLY" -ne 1 ]; then
  echo "--> DRY RUN (pass --apply to send) — would POST $API_PATH:" >&2
  jq . <<<"$BODY"
  exit 0
fi

turnkey request --path "$API_PATH" -k "$ADMIN_KEY" --organization "$ORG" --body "$BODY"
echo "--> ${ACTION}d '$POLICY_NAME'. Check with:" >&2
echo "    turnkey request --path /public/v1/query/list_policies -k $ADMIN_KEY --organization $ORG --body '{\"organizationId\":\"$ORG\"}' | jq '.policies[]|{policyName,condition,consensus}'" >&2
