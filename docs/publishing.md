# Publishing packages to npm

The [Publish to npm workflow](../.github/workflows/publish.yml) publishes one stable version directly to npm when you push a new Git tag for a package in the table below. Each release target has its own version and GitHub environment. Only new package names need a one-time manual stage.

| Package               | Example Git tag             | GitHub environment | Allowed deployment tags |
| --------------------- | --------------------------- | ------------------ | ----------------------- |
| `pure-expr`           | `pure-expr@0.5.1`           | `npm-core`         | `pure-expr@*`           |
| `@pure-expr/template` | `@pure-expr/template@0.1.1` | `npm-template`     | `@pure-expr/template@*` |
| `@pure-expr/zod`      | `@pure-expr/zod@0.0.1`      | `npm-zod`          | `@pure-expr/zod@*`      |

## Release a version

Complete the [one-time setup](#one-time-setup) for the package before pushing its first release tag.

1. Update the selected package's `package.json` and its changelog ([core](../CHANGELOG.md), [template](../packages/template/CHANGELOG.md) or [Zod](../packages/zod/CHANGELOG.md)). Use a stable `MAJOR.MINOR.PATCH` version. Run `pnpm run ci`, merge to `main`, and check out the reviewed commit.
2. To preview, open **Actions → Publish to npm → Run workflow**, select the ref and package, and run it. This runs the workspace checks, packs the package and runs `npm publish --dry-run`. It has no publishing credentials and cannot test OIDC or the live dependency check.
3. Push only the tag for the package you want to publish. It must match the full name and version in the package manifest. The workflow checks that the tagged commit is reachable from `main`. Creating release notes for an existing tag does not trigger another publish.

For example, to release `pure-expr` 0.5.1, push its tag alone.

```sh
git tag -a pure-expr@0.5.1 -m 'pure-expr 0.5.1'
git push origin refs/tags/pure-expr@0.5.1
```

Both extensions have independent release cycles. Before tagging either one, check the core dependency on npm. [pnpm pack](https://pnpm.io/workspaces#publishing-workspace-packages) converts `workspace:^` to a range such as `^0.5.1`. The workflow requires a matching version on npm. After the core workflow succeeds, check `npm view 'pure-expr@^0.5.1' version`.

For example, publish `@pure-expr/zod` 0.0.1 with a separate tag on the commit containing its version and workflow.

```sh
git tag -a '@pure-expr/zod@0.0.1' -m '@pure-expr/zod 0.0.1'
git push origin 'refs/tags/@pure-expr/zod@0.0.1'
```

Each tag runs the workspace checks on Node.js 24, then packs and previews one tarball. A separate GitHub-hosted job downloads that artifact, verifies its manifest against the tag, checks npm for duplicate versions and runs `npm publish` with public access and the default `latest` dist-tag. Only that job has `id-token: write`. npm generates provenance automatically for this public repository and its public packages.

## One-time setup

### GitHub

1. Merge `.github/workflows/publish.yml` into `main`. Ensure Actions is enabled and the repository allows the pinned actions in the workflow.
2. Under **Settings → Environments**, create `npm-core`, `npm-template` and `npm-zod`. For each, set **Deployment branches and tags** to **Selected branches and tags**. Add only the corresponding **Tag** pattern from the table above. Leave required reviewers off for fully automatic releases. See [Managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
3. Under **Settings → Rules → Rulesets**, create an active [tag ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) covering all three patterns. Restrict creation to release maintainers by granting them bypass permission. Restrict updates and deletions. Protect changes to `main` and review workflow edits. The tagged commit supplies the workflow, so limiting who can create release tags matters even with the ancestry check.

### New package names only

Skip this step for `pure-expr` and any package that already exists on npm. [Trusted publishing requires an existing package](https://docs.npmjs.com/cli/v12/commands/npm-trust/#prerequisites). For a new scoped package such as `@pure-expr/zod`, confirm that you can create packages under the [`@pure-expr` scope](https://docs.npmjs.com/about-scopes/). Ownership of the unscoped `pure-expr` package does not grant that right.

Use Node.js 24 with npm 11.15.0 or newer, log in to `https://registry.npmjs.org/` with 2FA enabled and run the following from the repository root. The temporary copy keeps the release manifest untouched. The distinct bootstrap version leaves `0.0.1` available to Actions because [staged versions reserve their version number](https://docs.npmjs.com/cli/v12/commands/npm-stage/).

```sh
tmp=$(mktemp -d)
(
  set -eu
  git archive HEAD | tar -x -C "$tmp"
  cd "$tmp"
  pnpm install --frozen-lockfile
  pnpm run ci
  npm --prefix packages/zod pkg set version=0.0.1-bootstrap.0
  pnpm --dir packages/zod pack --out "$tmp/zod.tgz"
  npm stage publish "$tmp/zod.tgz" --access public --tag bootstrap --dry-run
)
```

Check that the preview shows `@pure-expr/zod@0.0.1-bootstrap.0`. In the same shell, submit it once. [npm staged publishing](https://docs.npmjs.com/staged-publishing/) makes a **public `0.0.0-stage` placeholder** for a new package. The submitted bootstrap version remains pending.

```sh
npm stage publish "$tmp/zod.tgz" --access public --tag bootstrap
npm stage list '@pure-expr/zod'
```

**Do not approve the bootstrap version.** Save its stage ID. Configure the package's trusted publisher below, then push the release tag after the core dependency is available. Once the release succeeds, verify the pending version with `npm stage view <stage-id>` and discard only `0.0.1-bootstrap.0` with `npm stage reject <stage-id>`.

### npm trusted publishers

Configure each package shortly before its first tag. A new connection must successfully publish within **two days** or you must recreate it. In the package's **Settings → Trusted publishing**, select **GitHub Actions** and use these values.

| Field                | Value                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| Organization or user | `billstark001`                                                                                       |
| Repository           | `pure-expr`                                                                                          |
| Workflow filename    | `publish.yml`                                                                                        |
| Environment name     | `npm-core` for `pure-expr`, `npm-template` for `@pure-expr/template`, `npm-zod` for `@pure-expr/zod` |
| Allowed actions      | Enable **Allow npm publish**. Leave **Allow npm dist-tag** disabled.                                 |

Alternatively, run the corresponding command locally with an authenticated npm session and 2FA. Run each command only once, after the package exists.

```sh
npm trust github pure-expr --repo billstark001/pure-expr \
  --file publish.yml --environment npm-core --allow-publish
npm trust github '@pure-expr/template' --repo billstark001/pure-expr \
  --file publish.yml --environment npm-template --allow-publish
npm trust github '@pure-expr/zod' --repo billstark001/pure-expr \
  --file publish.yml --environment npm-zod --allow-publish
```

After verifying the first [trusted publish](https://docs.npmjs.com/trusted-publishers/) for each package, set **Publishing access** to **Require two-factor authentication and disallow tokens**. Remove any obsolete `NPM_TOKEN` secret and revoke unused npm automation tokens. The workflow needs no npm secrets.

## Recover a failed release

Check `npm view '<name>@<version>' version` before retrying. If the version is already public, bump the version for any fix. If the target version is still unpublished, check for a pending stage with `npm stage list '<name>'`, verify the environment and trusted publisher settings, and confirm the core dependency is available. After fixing an external issue, re-run the original tag workflow in Actions. Re-run all jobs if the artifact has expired. Keep existing release tags immutable.
