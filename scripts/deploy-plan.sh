#!/usr/bin/env bash
# Which products the deploy workflow (.github/workflows/deploy.yml) deploys.
#
# A product is a workspace package with a `deploy` script in its package.json;
# no package is named here. Of those, it picks:
#   - every product, when DEPLOY_ALL=true, when BEFORE is unset/zero/unknown
#     (first push, force push), or when a file every package shares changed
#     (pnpm-lock.yaml, pnpm-workspace.yaml, the root package.json, .nvmrc);
#   - otherwise the packages `scripts/verify.sh --affected` reports for
#     BEFORE..HEAD: packages with changed non-Markdown files, plus every
#     package that depends on one (catalog-factory when watershed-api changes).
# Root-only changes (docs, AGENTS.md, scripts/, .github/) deploy nothing.
#
#   BEFORE=<sha> [DEPLOY_ALL=true] scripts/deploy-plan.sh
#
# Prints a JSON array of {"dir","name"} and, under GitHub Actions, writes it to
# $GITHUB_OUTPUT as `products`.

set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"

# Every product as {"dir","name"}.
ALL=$(pnpm list -r --depth -1 --json | ROOT="$ROOT" node -e '
  const fs = require("fs"), path = require("path");
  const out = JSON.parse(fs.readFileSync(0, "utf8"))
    .filter(p => p.path !== process.env.ROOT)
    .filter(p => JSON.parse(fs.readFileSync(path.join(p.path, "package.json"), "utf8")).scripts?.deploy)
    .map(p => ({ dir: path.relative(process.env.ROOT, p.path), name: p.name }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
  console.log(JSON.stringify(out));')

BEFORE=${BEFORE:-}
reason=""
if [ "${DEPLOY_ALL:-false}" = "true" ]; then
  reason="DEPLOY_ALL"
elif [ -z "$BEFORE" ] || [[ "$BEFORE" =~ ^0+$ ]] || ! git cat-file -e "$BEFORE^{commit}" 2>/dev/null; then
  reason="no previous commit to compare with"
elif grep -qxE 'pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|\.nvmrc' <<<"$(git diff --name-only "$BEFORE" HEAD)"; then
  reason="a file shared by every package changed"
fi

if [ -n "$reason" ]; then
  echo "deploy-plan: every product ($reason)" >&2
  PLAN=$ALL
else
  AFFECTED=$(VERIFY_BASE_REF="$BEFORE" scripts/verify.sh --affected | cut -f2)
  echo "deploy-plan: affected packages since ${BEFORE:0:7}: $(tr '\n' ' ' <<<"$AFFECTED")" >&2
  PLAN=$(AFFECTED="$AFFECTED" node -e '
    const affected = new Set(process.env.AFFECTED.split("\n").filter(Boolean));
    console.log(JSON.stringify(JSON.parse(process.argv[1]).filter(p => affected.has(p.name))));' "$ALL")
fi

echo "$PLAN"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "products=$PLAN" >>"$GITHUB_OUTPUT"
fi
