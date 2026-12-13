#!/usr/bin/env bash
# Which products the deploy workflow (.github/workflows/deploy.yml) deploys.
#
# A product is a workspace package with a `deploy` script in its package.json;
# no package is named here. Of those, it picks:
#   - every product, when DEPLOY_ALL=true, when BEFORE is unset/zero/unknown or
#     not an ancestor of HEAD (first push, force push, rollback), or when a file
#     every package shares changed (pnpm-lock.yaml, pnpm-workspace.yaml, the
#     root package.json, .nvmrc);
#   - otherwise the packages `scripts/verify.sh --affected` reports for
#     BEFORE..HEAD (packages with changed non-Markdown files, plus every package
#     that depends on one: catalog-factory when watershed-api changes), plus the
#     products whose `ryuiki.deployInputs` (path prefixes outside the package
#     that its Worker bundles, e.g. "data/watersheds/japan/") match a changed file.
# Other root-only changes (docs, AGENTS.md, scripts/, .github/) deploy nothing.
#
#   BEFORE=<sha> [DEPLOY_ALL=true] scripts/deploy-plan.sh
#
# Prints a JSON array of {"dir","name"} and, under GitHub Actions, writes it to
# $GITHUB_OUTPUT as `products`.

set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"

# Every product as {"dir","name","inputs"}.
ALL=$(pnpm list -r --depth -1 --json | ROOT="$ROOT" node -e '
  const fs = require("fs"), path = require("path");
  const out = JSON.parse(fs.readFileSync(0, "utf8"))
    .filter(p => p.path !== process.env.ROOT)
    .map(p => ({ p, pkg: JSON.parse(fs.readFileSync(path.join(p.path, "package.json"), "utf8")) }))
    .filter(({ pkg }) => pkg.scripts?.deploy)
    .map(({ p, pkg }) => ({
      dir: path.relative(process.env.ROOT, p.path),
      name: p.name,
      inputs: pkg.ryuiki?.deployInputs ?? [],
    }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
  console.log(JSON.stringify(out));')

BEFORE=${BEFORE:-}
reason=""
CHANGED=""
if [ "${DEPLOY_ALL:-false}" = "true" ]; then
  reason="DEPLOY_ALL"
elif [ -z "$BEFORE" ] || [[ "$BEFORE" =~ ^0+$ ]] || ! git merge-base --is-ancestor "$BEFORE" HEAD 2>/dev/null; then
  reason="no earlier commit of this branch to compare with"
else
  CHANGED=$(git diff --name-only "$BEFORE" HEAD)
  if grep -qxE 'pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|\.nvmrc' <<<"$CHANGED"; then
    reason="a file shared by every package changed"
  fi
fi

if [ -n "$reason" ]; then
  echo "deploy-plan: every product ($reason)" >&2
  AFFECTED="*"
else
  AFFECTED=$(VERIFY_BASE_REF="$BEFORE" scripts/verify.sh --affected | cut -f2)
  echo "deploy-plan: affected packages since ${BEFORE:0:7}: $(tr '\n' ' ' <<<"$AFFECTED")" >&2
fi

PLAN=$(AFFECTED="$AFFECTED" CHANGED="$CHANGED" node -e '
  const all = process.env.AFFECTED === "*";
  const affected = new Set(process.env.AFFECTED.split("\n").filter(Boolean));
  const changed = process.env.CHANGED.split("\n").filter(Boolean);
  const plan = JSON.parse(process.argv[1])
    .filter(p => all || affected.has(p.name) || changed.some(f => p.inputs.some(i => f.startsWith(i))))
    .map(({ dir, name }) => ({ dir, name }));
  console.log(JSON.stringify(plan));' "$ALL")

echo "$PLAN"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "products=$PLAN" >>"$GITHUB_OUTPUT"
fi
