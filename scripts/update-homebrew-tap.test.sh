#!/usr/bin/env bash
# Exercise retries with a local tap and fixture responses in place of GitHub writes.
set -euo pipefail
update="$PWD/scripts/update-homebrew-tap.sh"
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
cd "$fixture"
mkdir -p Formula dist

export fixture GITHUB_REF_NAME=v1.2.3 GH_TOKEN=source-fixture TAP_TOKEN=tap-fixture
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$fixture/tap.git.insteadOf"
export GIT_CONFIG_VALUE_0=https://github.com/clqn-org/homebrew-tap.git
export asset_url=https://github.com/clqn-org/clqn/releases/download/v1.2.3/clqn-cli-1.2.3.tgz
printf 'tested bytes\n' > dist/clqn-cli-1.2.3.tgz
digest=$(sha256sum dist/clqn-cli-1.2.3.tgz | cut -d' ' -f1)
printf '# Generated for the legacy tap\n  url "%s"\n  sha256 "%s"\n' "$asset_url" "$digest" > Formula/clqn.rb
cp Formula/clqn.rb dist/clqn.rb
cp dist/clqn-cli-1.2.3.tgz public.tgz
jq -n --arg url "$asset_url" --arg digest "sha256:$digest" '{
  tagName: "v1.2.3", isDraft: false, isPrerelease: false,
  assets: [{name: "clqn-cli-1.2.3.tgz", url: $url, digest: $digest}]
}' > release.json
echo v1.2.3 > latest

git init -qb main seed
mkdir seed/Formula
sed 's/1\.2\.3/1.2.1/g' Formula/clqn.rb > seed/Formula/clqn.rb
git -C seed add Formula
git -C seed commit -qm 'Initial tap'
git clone -q --bare seed tap.git
export branch_ref=refs/heads/automation/clqn-v1.2.3

curl() {
  [[ "${@: -1}" == "$asset_url" && "${@: -3:1}" == --output ]] || return 1
  cp "$fixture/public.tgz" "${@: -2:1}"
}

gh() {
  case "$1 $2 ${3:-} ${4:-}" in
    'release view v1.2.3 -R')
      [[ "$GH_TOKEN" == source-fixture ]] && cat "$fixture/release.json"
      ;;
    'api repos/clqn-org/clqn/releases/latest --jq .tag_name')
      [[ "$GH_TOKEN" == source-fixture ]] && cat "$fixture/latest"
      ;;
    'api --method GET repos/clqn-org/homebrew-tap/pulls')
      [[ "$GH_TOKEN" == tap-fixture && " $* " == *" head=clqn-org:automation/clqn-v1.2.3 "* ]] || return 1
      if [[ -f "$fixture/pr" ]]; then cat "$fixture/pr"; fi
      ;;
    'api --method POST repos/clqn-org/homebrew-tap/git/refs')
      [[ "$GH_TOKEN" == tap-fixture && "$6" == "ref=$branch_ref" ]] || return 1
      git --git-dir="$fixture/tap.git" update-ref "$branch_ref" "${8#sha=}" ""
      ;;
    'api graphql --input -')
      [[ "$GH_TOKEN" == tap-fixture && -z "${FAIL_COMMIT:-}" ]] || return 1
      local input head blob tree commit
      input=$(jq -ce '.variables.input | select(
        .branch.repositoryNameWithOwner == "clqn-org/homebrew-tap" and
        .branch.branchName == "automation/clqn-v1.2.3" and
        [.fileChanges.additions[].path] == ["Formula/clqn.rb"]
      )') || return 1
      head=$(jq -r .expectedHeadOid <<< "$input")
      blob=$(jq -r '.fileChanges.additions[0].contents' <<< "$input" |
        base64 -d | git --git-dir="$fixture/tap.git" hash-object -w --stdin)
      export GIT_INDEX_FILE="$fixture/index"
      git --git-dir="$fixture/tap.git" read-tree "$head"
      git --git-dir="$fixture/tap.git" update-index --cacheinfo "100644,$blob,Formula/clqn.rb"
      tree=$(git --git-dir="$fixture/tap.git" write-tree)
      commit=$(git --git-dir="$fixture/tap.git" commit-tree "$tree" -p "$head" -m 'Update formula')
      git --git-dir="$fixture/tap.git" update-ref "$branch_ref" "$commit" "$head"
      ;;
    'api --method POST repos/clqn-org/homebrew-tap/pulls')
      [[ "$GH_TOKEN" == tap-fixture && -z "${FAIL_PR:-}" && ! -e "$fixture/pr" ]] || return 1
      echo $'open\thttps://example.com/pull/1' > "$fixture/pr"
      ;;
    *) printf 'Unexpected gh command: %s\n' "$*" >&2; return 1 ;;
  esac
}
export -f curl gh

# Verification gates all tap writes.
cp release.json stable.json
jq '.isPrerelease = true' stable.json > release.json
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Expected a published stable release' trace
jq '.assets[0].digest = "sha256:wrong"' stable.json > release.json
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Expected a published stable release' trace
mv stable.json release.json

# Reject a modified public archive even when the advertised digest matches.
printf 'corrupt\n' > public.tgz
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Published release bytes differ' trace
cp dist/clqn-cli-1.2.3.tgz public.tgz

TAP_TOKEN= bash "$update" --verify-only
echo v1.2.4 > latest
bash "$update" | grep -F 'Skipping v1.2.3'
echo v1.2.3 > latest
! git --git-dir=tap.git show-ref --verify --quiet "$branch_ref"

# Interrupt after creation of the branch, then after committing the formula.
if FAIL_COMMIT=yes bash "$update"; then exit 1; fi
[[ "$(git --git-dir=tap.git rev-parse "$branch_ref")" == "$(git -C seed rev-parse HEAD)" ]]
if FAIL_PR=yes bash "$update"; then exit 1; fi
head=$(git --git-dir=tap.git rev-parse "$branch_ref")
[[ "$head" != "$(git -C seed rev-parse HEAD)" && ! -e pr ]]

# An unrelated change on main still permits reuse of the existing branch.
echo 'Tap documentation' > seed/README.md
git -C seed add README.md
git -C seed commit -qm 'Update tap documentation'
git -C seed push -q "$fixture/tap.git" main
bash "$update"
bash "$update" | grep -F 'Tap PR already open'
[[ "$(git --git-dir=tap.git rev-parse "$branch_ref")" == "$head" ]]

# A release landed after the branch was created. Reject it whether the PR
# already exists or the previous attempt stopped before opening it.
sed 's/1\.2\.3/1.2.2/g' Formula/clqn.rb > seed/Formula/clqn.rb
git -C seed commit -qam 'Update formula to 1.2.2'
git -C seed push -q "$fixture/tap.git" main
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Merge tap main into automation/clqn-v1.2.3' trace
rm pr
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Merge tap main into automation/clqn-v1.2.3' trace
[[ ! -e pr && "$(git --git-dir=tap.git rev-parse "$branch_ref")" == "$head" ]]

# A stale branch without a formula commit must also stop before writing.
initial=$(git --git-dir=tap.git rev-parse "$head^")
git --git-dir=tap.git update-ref "$branch_ref" "$initial" "$head"
if bash "$update" > trace 2>&1; then exit 1; fi
grep -Fq 'Merge tap main into automation/clqn-v1.2.3' trace
[[ ! -e pr && "$(git --git-dir=tap.git rev-parse "$branch_ref")" == "$initial" ]]
git --git-dir=tap.git update-ref "$branch_ref" "$head" "$initial"

# The documented recovery makes the branch reusable again.
git -C seed fetch -q "$fixture/tap.git" "$branch_ref"
git -C seed switch -q --detach FETCH_HEAD
if git -C seed merge --no-edit main > trace 2>&1; then exit 1; fi
git --git-dir=tap.git show "$head:Formula/clqn.rb" > seed/Formula/clqn.rb
git -C seed add Formula
git -C seed commit -qm 'Merge tap main and keep the verified formula'
git -C seed push -q "$fixture/tap.git" "HEAD:$branch_ref"
bash "$update"
bash "$update" | grep -F 'Tap PR already open'

echo $'closed\thttps://example.com/pull/1' > pr
bash "$update" | grep -F 'The tap PR was already closed'
git -C seed push -q "$fixture/tap.git" HEAD:main
bash "$update" | grep -F 'Tap main already matches'
echo 'Homebrew tap retry and checksum checks passed'
