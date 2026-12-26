#!/usr/bin/env bash
# Run before the workflow can tag a merge, then again under the npm publication lock.
set -euo pipefail
repo="repos/$GITHUB_REPOSITORY"
sha=$GITHUB_SHA
[[ "$sha" =~ ^[0-9a-f]{40}$ ]]
test "$(gh api "$repo/commits/main" --jq .sha)" = "$sha"
pr=$(gh api "$repo/commits/$sha/pulls" | node -e '
  const prs = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  const matches = prs.filter(p => p.merged_at && p.merge_commit_sha === process.env.GITHUB_SHA &&
    p.base.ref === "main" && p.user.login === "github-actions[bot]" &&
    p.head.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    /^release-please--branches--main(?:--components--simwren)?$/.test(p.head.ref) &&
    p.labels.some(l => ["autorelease: pending","autorelease: tagged"].includes(l.name)));
  if (matches.length === 1) console.log(matches[0].number);
')
if ! [[ "$pr" =~ ^[0-9]+$ ]]; then
  if [[ "$1" == prepare && "$GITHUB_EVENT_NAME" == workflow_run ]]; then
    # Release Please stops without an error while a merged release PR keeps its pending label.
    pending=$(gh api "$repo/issues?state=closed&labels=autorelease%3A%20pending" | node -e '
      const issues = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
      console.log(issues.filter(i => i.pull_request?.merged_at).map(i => "#" + i.number).join(" "));
    ')
    if [[ -n "$pending" ]]; then
      echo "Merged release PR $pending still has the label \"autorelease: pending\", so no new release PR can open." \
        "Follow \"Recover an untagged release merge\" in docs/release.md, then rerun this workflow." >&2
      exit 1
    fi
    echo "release=false" >> "$GITHUB_OUTPUT"
    exit 0
  fi
  echo "Expected a merged Release Please PR at the workflow commit" >&2
  exit 1
fi
gh api "$repo/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$sha&status=success" \
  --jq '.workflow_runs[].head_sha' | grep -Fx "$sha"
if [[ "$1" == prepare ]]; then
  echo "pr=$pr" >> "$GITHUB_OUTPUT"
  echo "release=true" >> "$GITHUB_OUTPUT"
  exit 0
fi
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
test "$(gh api "$repo/releases/latest" --jq .tag_name)" = "$TAG"
test "$(gh api "$repo/commits/refs/tags/$TAG" --jq .sha)" = "$sha"
