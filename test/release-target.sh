#!/usr/bin/env bash
# Run before Release Please can tag a merge, then again under the npm publication lock.
set -euo pipefail
repo="repos/$GITHUB_REPOSITORY"
sha=$GITHUB_SHA
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
test "$(gh api "$repo/commits/main" --jq .sha)" = "$sha"
pr=$(gh api "$repo/commits/$sha/pulls" --jq '
  .[] | select(.merged_at and .base.ref == "main" and
    .user.login == "github-actions[bot]" and .base.repo.full_name == .head.repo.full_name and
    (.head.ref | startswith("release-please--branches--main")) and
    any(.labels[]; .name == "autorelease: pending" or .name == "autorelease: tagged"))
  | .merge_commit_sha')
if [[ "$pr" != "$sha" ]]; then
  if [[ "$1" == prepare && "$GITHUB_EVENT_NAME" == workflow_run ]]; then
    echo "release=false" >> "$GITHUB_OUTPUT"
    exit 0
  fi
  echo "Expected a merged Release Please PR at the workflow commit" >&2
  exit 1
fi
gh api "$repo/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$sha&status=success" \
  --jq '.workflow_runs[].head_sha' | grep -Fx "$sha"
if [[ "$1" == prepare ]]; then
  echo "release=true" >> "$GITHUB_OUTPUT"
  exit 0
fi
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
test "$(gh api "$repo/releases/latest" --jq .tag_name)" = "$TAG"
test "$(gh api "$repo/commits/refs/tags/$TAG" --jq .sha)" = "$sha"
