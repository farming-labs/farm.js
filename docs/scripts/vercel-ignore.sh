#!/bin/sh
# Vercel's ignored build step: exit 0 skips the build, anything else builds.
# Compare with the last successful deploy, so docs changes whose deploy was skipped
# (rate limit, failed build, core-only commit) still ship. Vercel clones shallow: if that
# commit is missing, build. The agent example's quote route ships too: the site re-exports it.
#
# The site builds the workspace packages from source, but a commit that changes only their
# source waits for the next docs change or release (their package.json) to deploy: most of
# main's commits are core fixes, and each build bills 4 CPU-minutes. A commit message with
# [deploy docs] deploys anyway.
case "${VERCEL_GIT_COMMIT_MESSAGE:-}" in *"[deploy docs]"*) exit 1 ;; esac
base="${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}"
git cat-file -e "$base^{commit}" 2>/dev/null || exit 1
git diff --quiet "$base" HEAD -- \
  ":/docs" ":/pnpm-lock.yaml" ":/examples/agent/src/app/api/examples/quote" \
  ":/packages/farm/package.json" ":/packages/farm-cli/package.json" \
  ":/packages/farm-devtools/package.json" ":/packages/farm-webmcp/package.json" \
  ":(exclude,top,glob)**/__tests__/**"
