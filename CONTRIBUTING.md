# Contributing to Pager HZ

English and Chinese are welcome in issues and discussions. Use English for commit messages, pull request titles and release notes.

## Report a problem or suggest a feature

Search [existing issues](https://github.com/Heptazero/obsidian-PDF-pager/issues) first. For a bug, include the Pager HZ, Obsidian and OS versions, steps, expected result and actual result. For example, say whether you opened a PDF in its own tab or inside a note, which way you held the phone and whether you tapped the page or the floating arrow.

For a feature, describe the reading task and the outcome you want. Discuss changes to stored records, dependencies or permissions before implementing them. Small fixes and documentation corrections can go straight to a pull request.

Use a synthetic book or note. Remove private paths, device identifiers and tokens. Keep vaults, reading records, full logs and copyrighted books out of public reports.

## Develop and verify

Branch from `main`. Use Node.js 24 and npm in the repository root. Run the same checks as [pull request CI](.github/workflows/checks.yml).

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run build
```

The build type-checks the plugin, checks the bundle for executable scripts and generates `main.js` and `styles.css`. Edit [TypeScript and CSS sources](src/). Keep generated bundles, settings, reading records and local packages out of your changes.

- For reader UI, gestures or pagination changes, also run `npm run test:epub-browser`. It uses synthetic fixtures and Chrome. Set `PAGER_CHROME` to your Chrome or Chromium executable if needed.
- For manual checks, copy only `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/pdf-pager-hz/` in a test vault and reload the plugin. Check rotation, text selection and reopening at the same position when relevant. Distinguish browser simulation from device testing.
- Keep UI text available in English and Chinese. Add a regression test for a fix when practical. Test changes to reading records against synthetic older records and two devices. For docs, check examples and links.

## Test on mobile without publishing

1. Build once and install the three runtime files in a separate test vault. Preserve any existing plugin data.
2. In desktop Obsidian, open Developer Tools and run `this.app.emulateMobile(true)` in the Console. Resize the reading pane to portrait and landscape. Run `this.app.emulateMobile(false)` to exit. See [Obsidian mobile development](https://docs.obsidian.md/plugins/mobile).
3. For a device check, transfer the same files to the test vault on the phone. If using sync, verify it includes the plugin directory and wait for all three files before reopening Obsidian. Keep the everyday vault on the stable build.
4. Test a cold start with a PDF tab open, rotate the phone, turn a page, then check the EPUB chapter list. Record which checks ran on a physical device. Desktop emulation cannot reproduce every WebView or touch behavior.

## Commits and pull requests

Keep each commit focused on one independently reviewable change. Split unrelated fixes or refactors. Verify the change before committing. Local previews, rebuilds and retries do not need commits.

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for the subject and PR title. Write the entire commit message in plain ASCII English without Chinese text or emoji. Use `type(scope): imperative summary`, with an optional lowercase scope and an optional `!` before the colon for breaking changes. Limit the subject to 72 characters and omit the final period. After a blank line, explain the reason and any migration steps.

Allowed types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `build`, `ci`, `chore` and `revert`.

```text
fix(pdf): keep page controls visible after rotation
feat(epub): show the current chapter in the reading panel
docs: explain how to test in a separate vault
```

Check a title locally with the optional [commit-msg hook](.githooks/commit-msg). It checks syntax and character limits. Review the English wording yourself.

```sh
printf '%s\n' 'fix(pdf): keep page controls visible after rotation' | sh .githooks/commit-msg -
```

The hook also accepts a commit message file. It is not installed automatically. Pull request checks validate the title and each non-merge commit introduced by the branch. In the PR, link the issue, describe the reader-visible effect, list checks and mention any untested platforms.

## Releases for maintainers

Publish when a complete feature or a group of related fixes is ready for readers. Collect small layout and wording changes for the next milestone. Keep previews, device checks, documentation updates and CI changes off the release feed. An urgent fix for a crash or data loss can ship separately.

Use a patch version for compatible fixes, a minor version for backward-compatible features and a major version for breaking changes. Keep implementation commits separate from release preparation. Only a numeric version tag triggers publication.

1. Copy [the example](releases/template.json) to `releases/X.Y.Z.json` using the planned numeric version. Replace the example with a short English title and at least one concrete change readers will notice. Omit the product name and version from the title. Keep only relevant sections. Use `upgrade` for required steps or changes to saved data.
2. Preview the example with `node scripts/release-notes.mjs --example`. Preview your own file with `node scripts/release-notes.mjs X.Y.Z` after replacing `X.Y.Z` with the version. Both commands only print text.
3. Match the version in `manifest.json`, `package.json` and both root entries in `package-lock.json`. Map that version to the manifest's `minAppVersion` in `versions.json`. Run the checks above and review the diff. Include the notes and version changes in the release commit.
4. Only when ready to publish, push the matching numeric tag without a `v` prefix on the reviewed commit. The [release workflow](.github/workflows/release.yml) validates the version and notes, builds, tests, attests and publishes `main.js`, `manifest.json` and `styles.css`. Check all three downloads and their attestations. If a step fails, inspect the run and existing assets before retrying.
