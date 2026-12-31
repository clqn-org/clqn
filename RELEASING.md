# Releasing

Maintainer notes for publishing the CLI and deploying the API and clqn.org. To run your own API, see [GCP hosting](docs/hosting.md).

## CLI release

The npm package is `clqn-cli`; its executable is `clqn`. It bundles the CLI, MCP adapter, shared client, and runtime dependencies. The same archive goes to GitHub Releases for both Homebrew taps. Keep older assets and the generated formula in this repository for legacy installs.

### Configure release access

1. Under GitHub **Settings → Environments**, create `cli-release` and allow deployments from tags matching `v*`. To reserve release tags for specific maintainers, configure a `v*` tag ruleset.
2. In the npm settings for `clqn-cli`, add a GitHub Actions trusted publisher for owner `clqn-org`, repository `clqn`, workflow filename `ci.yml`, and environment `cli-release`. The workflow uses npm's short-lived OIDC credential and GitHub's built-in token. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

### Configure the official Homebrew tap

1. Under **Organization Settings → Developer settings → GitHub Apps → New GitHub App**, register a private app installed only on this account. Disable webhooks. Grant repository **Contents** and **Pull requests** read and write access.
2. From the app's **Install App** page, choose **Only select repositories** and install it on `clqn-org/homebrew-tap`. Under **General → Private keys**, generate a key and note the **Client ID**.
3. In **clqn → Settings → Environments → homebrew-release**, set **Deployment branches and tags** to **Selected branches and tags**, with tag pattern `v*`. Add environment variable `HOMEBREW_APP_CLIENT_ID` and environment secret `HOMEBREW_APP_PRIVATE_KEY` (the PEM contents). [Registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)

### Prepare

Start from a clean checkout with Node.js 22.12+ and npm 10+. Update workspace versions, internal dependency versions, the lockfile, and `VERSION` and `RELEASE_DATE` in `packages/shared/src/index.ts` together. Finish README edits before packaging; it is included in the archive.

```sh
npm ci
npm test
npm run typecheck
npm run package:plugin
npm run package:cli
npm run test:package
cp dist/clqn.rb Formula/clqn.rb
```

`package:plugin` writes the new version and program into `plugins/clqn`. Commit the result: Claude Code and Codex install the plugin from `main`, and existing installs update when its version changes. A test fails when it is out of date.

Packaging generates the formula's SHA-256. The package test installs the archive offline and checks CLI/MCP behavior. CI saves the tested Node.js 22 archive and formula in its `cli-release` artifact. If your local checksum differs, copy the artifact's `clqn.rb` to `Formula/clqn.rb` before tagging.

### Publish

Merge release changes, including the generated formula, into `main`. Tag that commit with the new stable version. For example, to release 0.1.1 from the current remote main:

```sh
git fetch origin main
git tag v0.1.1 origin/main
git push origin refs/tags/v0.1.1
```

The tag runs the full CI matrix. CLI publication waits for the database migrations and API deployment to succeed, so hosts can use the parallel orchestration API when they upgrade. The release job checks main ancestry, the packed version, and the committed formula's URL and checksum. It uploads and verifies the GitHub draft asset, publishes the same bytes to npm with provenance, then makes the release public.

The **update-homebrew-tap** job starts after CLI publication succeeds. It downloads the public release archive, verifies it against the tested CI archive and the published SHA-256, then uses the generated formula to open a PR in [clqn-org/homebrew-tap](https://github.com/clqn-org/homebrew-tap). The tap's macOS and Linux jobs verify installation. Review and merge the tap PR after both pass.

Rerun failed jobs for the original tag after an interruption. After the seven-day artifact retention period, rerun all jobs for the tag. A retry compares the archive with any published npm version and GitHub asset. A checksum conflict stops publication.

If only **update-homebrew-tap** fails, fix the cause and rerun the failed job on the original tag run. The published CLI and API are already available. A retry reuses the version's branch or open PR and skips older releases, closed PRs, and formula updates already on tap `main`. See the [tap README](https://github.com/clqn-org/homebrew-tap#updating-the-formula) for a manual update if the original run lacks the tap job or its CI artifact has expired.

If a reused branch conflicts with tap `main`, merge tap `main` into the existing `automation/clqn-vX.Y.Z` branch and keep the formula from the original run's `cli-release` artifact. Use the official tap's header in place of the artifact's first line. Push the repaired branch and rerun **update-homebrew-tap**. An existing tap PR will pick up the repaired branch.

### Verify

```sh
npm view clqn-cli version
npm install -g clqn-cli
clqn --version
brew install clqn-org/tap/clqn
brew test clqn-org/tap/clqn
```

Verify the Homebrew version after the formula PR merges. The legacy `clqn-org/clqn/clqn` tap still uses the formula from this repository.

## API deployment

A stable `vX.Y.Z` tag on a commit on `main` deploys the API after checks pass. The `deploy-api` job builds `clqn-api:<tag>`, runs the `clqn-migrate` job with it, updates the `clqn-api` Cloud Run service to the same image, and verifies that the new revision serves all traffic and answers `/ready`. Existing env vars, secrets, and network settings are kept.

GitHub authenticates through Workload Identity Federation (pool and provider `github`, limited to `clqn-org/clqn`) as `clqn-deployer`, which holds Cloud Run Developer, Artifact Registry Writer, and permission to act as `clqn-api`. No key is stored in GitHub. Under GitHub **Settings → Environments**, create `api-production` and allow deployments from tags matching `v*`. To roll back, run `gcloud run services update-traffic clqn-api --to-revisions <previous-revision>=100`; migrations are not reversed, so keep them additive. Cloud Run preserves pinned traffic on later deployments. When you are ready to resume deployments, restore automatic traffic routing with `gcloud run services update-traffic clqn-api --to-latest`.

Before releasing, confirm the existing `clqn-cleanup` Cloud Run job runs through the `clqn-cleanup-daily` Cloud Scheduler trigger at 09:00 UTC. After the API readiness check, the deploy job updates `clqn-cleanup` to the same release image.

## Website deployment

The site builds and deploys from [clqn-org/website](https://github.com/clqn-org/website). The published guides and shared artwork still come from this repository’s `docs/` directory.
