#!/usr/bin/env bash
# Run from the repository root with the tested cli-release artifact in dist/.
set -euo pipefail

die() { echo "$*" >&2; exit 1; }

source_repo=clqn-org/clqn
tap=clqn-org/homebrew-tap
formula=Formula/clqn.rb
stable='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
tag=${GITHUB_REF_NAME:?Missing release tag}
[[ "$tag" =~ ^v$stable$ ]] || die "Expected a stable vX.Y.Z tag"
[[ $# == 0 || ( $# == 1 && "$1" == --verify-only ) ]] || die "Usage: $0 [--verify-only]"
version=${tag#v}
name="clqn-cli-$version.tgz"
url="https://github.com/$source_repo/releases/download/$tag/$name"
archive="dist/$name"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

# Verify the publicly downloadable bytes against both the tested archive and
# GitHub's published digest before using the release formula.
cmp "$formula" dist/clqn.rb
digest=$(sha256sum "$archive" | cut -d' ' -f1)
grep -Fxq "  url \"$url\"" dist/clqn.rb || die "The tested formula URL does not match $tag"
grep -Fxq "  sha256 \"$digest\"" dist/clqn.rb || die "The tested formula checksum does not match the CI archive"
gh release view "$tag" -R "$source_repo" --json tagName,isDraft,isPrerelease,assets |
  jq -e --arg tag "$tag" --arg name "$name" --arg url "$url" --arg digest "sha256:$digest" '
    .tagName == $tag and (.isDraft or .isPrerelease | not) and
    ([.assets[] | select(.name == $name and .url == $url and .digest == $digest)] | length == 1)
  ' >/dev/null || die "Expected a published stable release with a matching asset digest"
curl --fail --silent --show-error --location --retry 3 --output "$tmp/release.tgz" "$url"
cmp "$archive" "$tmp/release.tgz" || die "Published release bytes differ from the CI archive"
echo "Verified $url ($digest)"

if [[ ${1:-} == --verify-only ]]; then
  exit 0
fi

latest=$(gh api "repos/$source_repo/releases/latest" --jq .tag_name)
if [[ "$latest" != "$tag" ]]; then
  echo "Skipping $tag because $latest is the latest published release"
  exit 0
fi
export GH_TOKEN=${TAP_TOKEN:?Missing tap GitHub App installation token}

# Reuse the generated formula body. Its original header is for the legacy tap.
candidate="$tmp/clqn.rb"
{
  printf '%s\n' '# Keep the release URL and SHA-256 in sync with the flagship release.'
  tail -n +2 dist/clqn.rb
} > "$candidate"
git clone --quiet --no-tags --single-branch --branch main "https://github.com/$tap.git" "$tmp/tap"
cd "$tmp/tap"
if cmp -s "$formula" "$candidate"; then
  echo "Tap main already matches $tag"
  exit 0
fi
current=$(sed -nE 's|^  url "https://github.com/clqn-org/clqn/releases/download/v([^/]+)/.*"$|\1|p' "$formula")
[[ "$current" =~ ^$stable$ ]] || die "Cannot determine the current tap version"
if [[ "$current" == "$version" ]]; then
  die "Tap main already references $tag with different formula contents"
fi
if [[ "$(printf '%s\n' "$current" "$version" | sort -V | tail -n 1)" == "$current" ]]; then
  echo "Skipping $tag because tap main is already at $current"
  exit 0
fi

branch="automation/clqn-$tag"
ref="refs/heads/$branch"
pr=$(gh api --method GET "repos/$tap/pulls" -f state=all -f base=main -f head="clqn-org:$branch" \
  --jq '.[0] // empty | [.state, .html_url] | @tsv')
if [[ "$pr" == closed$'\t'* ]]; then
  echo "The tap PR was already closed: ${pr#*$'\t'}"
  exit 0
fi

# Keep one branch per version. A retry can resume after creating the branch or
# after committing the formula. Refuse to overwrite unexpected branch changes.
if git ls-remote --exit-code origin "$ref" >/dev/null; then
  git fetch --quiet --no-tags origin "$ref"
  head=$(git rev-parse FETCH_HEAD)
  changes=$(git diff --name-only "HEAD...$head")
  if [[ -n "$changes" ]]; then
    [[ "$changes" == "$formula" ]] && git show "$head:$formula" | cmp -s - "$candidate" \
      || die "Tap branch $branch has unexpected changes"
  fi
elif [[ $? == 2 && -z "$pr" ]]; then
  head=$(git rev-parse HEAD)
  gh api --method POST "repos/$tap/git/refs" -f ref="$ref" -f sha="$head" --silent
  changes=
else
  die "Cannot read tap branch $branch"
fi

recovery="Merge tap main into $branch, keep the verified $tag formula in $formula, push the branch, and rerun the tap job."
if [[ -z "$changes" ]]; then
  [[ -z "$pr" ]] || die "The open tap PR is missing its expected formula update"
  # The pending commit would replace this file on the existing branch head.
  git diff --quiet HEAD "$head" -- "$formula" || die "$recovery"

  # Compare the full branch head so a concurrent change cannot enter this PR.
  contents=$(base64 < "$candidate" | tr -d '\n')
  jq -n --arg repository "$tap" --arg branch "$branch" --arg head "$head" \
    --arg formula "$formula" --arg contents "$contents" --arg message "Update clqn to $version" '{
      query: "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }",
      variables: {input: {
        branch: {repositoryNameWithOwner: $repository, branchName: $branch},
        expectedHeadOid: $head,
        message: {headline: $message},
        fileChanges: {additions: [{path: $formula, contents: $contents}]}
      }}
    }' | gh api graphql --input - --jq '.data.createCommitOnBranch.commit.oid'
else
  # The three-dot diff validates the branch against its merge base. Check
  # the actual merge against tap main, including the formula it would install.
  merged=$(git merge-tree --write-tree HEAD "$head") || die "$recovery"
  [[ "$(git diff --name-only HEAD "$merged")" == "$formula" ]] &&
    git show "$merged:$formula" | cmp -s - "$candidate" || die "$recovery"
fi

main_ref=$(git ls-remote --exit-code origin refs/heads/main)
[[ "${main_ref%%$'\t'*}" == "$(git rev-parse HEAD)" ]] || die "Tap main moved during this run. Rerun the tap job."
if [[ -n "$pr" ]]; then
  echo "Tap PR already open: ${pr#*$'\t'}"
  exit 0
fi

gh api --method POST "repos/$tap/pulls" -f base=main -f head="$branch" \
  -f title="Update clqn to $version" \
  -f body="Install [clqn $version](https://github.com/$source_repo/releases/tag/$tag) from its verified release archive. SHA-256: \`$digest\`." \
  --jq .html_url
