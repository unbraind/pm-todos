# Changelog

## 2027.1.2 - 2027-01-02

### Fixed

- Importing an unchanged list with --upsert sets each deadline to midnight and updates every item ([pm-todos-upsert-unchanged](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-upsert-unchanged.toon))

## 2027.1.1 - 2027-01-01

### Fixed

- Use the invocation and project author for TODO apply history ([pm-todos-9bwj](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-9bwj.toon))
- Make the npm README runnable end to end ([pm-todos-vps5](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-vps5.toon))

### Dependencies

- Bump jscpd ([#320](https://github.com/unbraind/pm-todos/pull/320))

## 2026.12.31 - 2026-12-31

### Fixed

- An edited todo.txt file that is not UTF-8 replaces letters in the tracker without a word ([pm-todos-source-not-utf8](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-source-not-utf8.toon))
- Name a short item id as the reason instead of a damaged history, and test or remove 39 places that no test ran ([pm-todos-hidden-coverage-gaps](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-hidden-coverage-gaps.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#312](https://github.com/unbraind/pm-todos/pull/312))
- Bump minimatch from 11.0.12 to 11.0.31 ([#311](https://github.com/unbraind/pm-todos/pull/311))

## 2026.12.30 - 2026-12-30

### Fixed

- Anchor the release updater to the extension version field ([pm-todos-anchor-release-version](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-anchor-release-version.toon))
- A title that ends like a type is misread on a line without a type ([pm-todos-bracket-title-filter](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-bracket-title-filter.toon))
- Run the Bun gate of CI Deep at quick depth ([pm-todos-quick-bun-gate](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-quick-bun-gate.toon))
- Reading an exported list back adds the item type to the title ([pm-todos-own-item-types](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-own-item-types.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#308](https://github.com/unbraind/pm-todos/pull/308))

## 2026.12.29 - 2026-12-29

### Fixed

- Moving a backlog to another project loses its hierarchy, blockers, texts and comments ([pm-todos-two-projects](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-two-projects.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#304](https://github.com/unbraind/pm-todos/pull/304))

## 2026.12.28 - 2026-12-28

### Fixed

- A sync of a TODO file resets statuses and deletes tags ([pm-todos-sync-keeps-state](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-sync-keeps-state.toon))

### Other

- Describe the declarations that the docstring check did not see ([pm-todos-docstrings-after-interfaces](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-docstrings-after-interfaces.toon))

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#299](https://github.com/unbraind/pm-todos/pull/299))

## 2026.12.27 - 2026-12-27

### Other

- Raise the coverage floor to what the tests reach ([pm-todos-raise-coverage-floor](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-raise-coverage-floor.toon))

## 2026.12.26 - 2026-12-26

### Added

- Preview and materialize stable recurring todo occurrences ([pm-todos-oqrt](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-oqrt.toon)) (recorded late, declared release v2026.10.27)

### Other

- Two-agent source test fails on a loaded machine ([pm-todos-two-agent-wait](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-two-agent-wait.toon))
- Close delivered pm items and reserve in progress for active work (2026-10-24) ([pm-todos-rbm5](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-rbm5.toon)) (recorded late, declared release v2026.11.24)
- Read transaction journals through the SDK in the recovery tests ([pm-todos-journal-reader](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-journal-reader.toon))

## 2026.12.25 - 2026-12-25

### Fixed

- Adopt the canonical fleet ESLint and duplication gates ([pm-todos-64e5](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-64e5.toon)) (recorded late, declared release v2026.12.09)
- Diagnose packed npm-global install failures in CI Deep ([pm-todos-ci-packed-npm-global](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ci-packed-npm-global.toon)) (recorded late, declared release v2026.12.05)
- Packed acceptance reports a bare timeout without scenario or subprocess diagnostics ([pm-todos-tnou](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-tnou.toon)) (recorded late, declared release v2026.11.11)

### Other

- Adopt pm-cli 2026.11.24 host-aligned SDK behaviour ([pm-todos-sdk-1122](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-sdk-1122.toon)) (recorded late, declared release v2026.11.24)
- Adopt the released reusable Daily Release caller ([pm-todos-release-caller-rollout](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-release-caller-rollout.toon)) (recorded late, declared release v2026.11.15)
- Preserve published dependencies in item-covered changelog windows ([pm-todos-ey2b](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-ey2b.toon)) (recorded late, declared release v2026.11.24)

## 2026.12.24 - 2026-12-24

### Fixed

- Authenticate CI release lookups and continue merged releases from their tag ([pm-todos-ci-token-continuation](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ci-token-continuation.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#288](https://github.com/unbraind/pm-todos/pull/288))

## 2026.12.23 - 2026-12-23

### Dependencies

- Bump the dependencies group across 1 directory with 2 updates ([#282](https://github.com/unbraind/pm-todos/pull/282))

## 2026.12.22 - 2026-12-22

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#284](https://github.com/unbraind/pm-todos/pull/284))

## 2026.12.21 - 2026-12-21

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#281](https://github.com/unbraind/pm-todos/pull/281))

## 2026.12.20 - 2026-12-20

### Dependencies

- Bump the pm-github-workflows group with 2 updates ([#278](https://github.com/unbraind/pm-todos/pull/278))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#279](https://github.com/unbraind/pm-todos/pull/279))
- Bump the codeql-action group with 2 updates ([#277](https://github.com/unbraind/pm-todos/pull/277))

## 2026.12.19 - 2026-12-19

### Dependencies

- Bump @babel/eslint-parser ([#275](https://github.com/unbraind/pm-todos/pull/275))
- Bump pm-ops ([#274](https://github.com/unbraind/pm-todos/pull/274))

## 2026.12.18 - 2026-12-18

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#272](https://github.com/unbraind/pm-todos/pull/272))

## 2026.12.17 - 2026-12-17

### Other

- Restore pm-todos published release changelog sections ([pm-todos-dxyl](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-dxyl.toon))

### Dependencies

- Bump pm-ops ([#270](https://github.com/unbraind/pm-todos/pull/270))

## 2026.12.16 - 2026-12-16

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#267](https://github.com/unbraind/pm-todos/pull/267))

## 2026.12.15 - 2026-12-15

No changes.

## 2026.12.14 - 2026-12-14

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#261](https://github.com/unbraind/pm-todos/pull/261))
- Bump the dependencies group with 3 updates ([#262](https://github.com/unbraind/pm-todos/pull/262))

## 2026.12.13 - 2026-12-13

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#259](https://github.com/unbraind/pm-todos/pull/259))
- Bump the pm-github-workflows group with 2 updates ([#258](https://github.com/unbraind/pm-todos/pull/258))
- Bump the codeql-action group with 2 updates ([#257](https://github.com/unbraind/pm-todos/pull/257))

## 2026.12.11 - 2026-12-12

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#254](https://github.com/unbraind/pm-todos/pull/254))

## 2026.12.10 - 2026-12-10

### Other

- Use pm-ops' shared changelog date verifier export ([pm-todos-shared-changelog-date](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-shared-changelog-date.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 2 updates ([#251](https://github.com/unbraind/pm-todos/pull/251))

## 2026.12.9 - 2026-12-09

No changes.

## 2026.12.8 - 2026-12-08

### Dependencies

- Bump the pm-github-workflows group across 1 directory with 2 updates ([#227](https://github.com/unbraind/pm-todos/pull/227))
- Bump the codeql-action group across 1 directory with 2 updates ([#221](https://github.com/unbraind/pm-todos/pull/221))

## 2026.12.7 - 2026-12-07

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#243](https://github.com/unbraind/pm-todos/pull/243))

## 2026.12.5 - 2026-12-05

### Fixed

- Packed diagnostics parse partial lines at stderr sampling boundaries ([pm-todos-packed-sampling-238](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-packed-sampling-238.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#240](https://github.com/unbraind/pm-todos/pull/240))

## 2026.12.4 - 2026-12-04

### Dependencies

- Bump @unbrained/pm-cli ([#234](https://github.com/unbraind/pm-todos/pull/234))
- Bump the pm-toolchain group with 3 updates ([#233](https://github.com/unbraind/pm-todos/pull/233))

## 2026.11.30 - 2026-11-30

### Dependencies

- Bump @types/node from 26.6.7 to 26.6.11 in the dependencies group ([#231](https://github.com/unbraind/pm-todos/pull/231))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.22 to 2026.11.24 ([#228](https://github.com/unbraind/pm-todos/pull/228))

## 2026.11.28 - 2026-11-28

### Dependencies

- Bump @types/node from 26.6.6 to 26.6.7 in the dependencies group ([#225](https://github.com/unbraind/pm-todos/pull/225))

## 2026.11.26 - 2026-11-26

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.19 to 2026.11.22 ([#222](https://github.com/unbraind/pm-todos/pull/222))

## 2026.11.24 - 2026-11-24

### Dependencies

- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#215](https://github.com/unbraind/pm-todos/pull/215))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#214](https://github.com/unbraind/pm-todos/pull/214))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#213](https://github.com/unbraind/pm-todos/pull/213))

## 2026.11.18 - 2026-11-18

### Dependencies

- Bump @unbrained/pm-cli from 2026.11.13 to 2026.11.14 in the pm-toolchain group ([#209](https://github.com/unbraind/pm-todos/pull/209))

## 2026.11.15 - 2026-11-15

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#207](https://github.com/unbraind/pm-todos/pull/207))

## 2026.11.14 - 2026-11-14

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#198](https://github.com/unbraind/pm-todos/pull/198))

## 2026.11.13 - 2026-11-13

### Dependencies

- Bump @unbrained/pm-cli from 2026.11.8 to 2026.11.9 in the pm-toolchain group across 1 directory ([#196](https://github.com/unbraind/pm-todos/pull/196))

## 2026.11.12 - 2026-11-12

### Fixed

- Daily release fails its own release:check: the release regenerates CHANGELOG.md without --include-empty ([pm-todos-oyf7](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-oyf7.toon))

### Dependencies

- Bump @unbrained/pm-cli from 2026.11.7 to 2026.11.8 in the pm-toolchain group ([#194](https://github.com/unbraind/pm-todos/pull/194))

## 2026.11.11 - 2026-11-11

### Other

- Migrate PR183 to the November 4 pm toolchain ([pm-todos-toolchain-1104](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-toolchain-1104.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#191](https://github.com/unbraind/pm-todos/pull/191))
- Bump the pm-toolchain group with 3 updates ([#189](https://github.com/unbraind/pm-todos/pull/189))
- Bump the codeql-action group across 1 directory with 2 updates ([#186](https://github.com/unbraind/pm-todos/pull/186))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#187](https://github.com/unbraind/pm-todos/pull/187))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#188](https://github.com/unbraind/pm-todos/pull/188))
- Bump the pm-toolchain group across 1 directory with 3 updates ([#183](https://github.com/unbraind/pm-todos/pull/183))

## 2026.11.3 - 2026-11-03

### Dependencies

- Bump @types/node ([#181](https://github.com/unbraind/pm-todos/pull/181))
- Bump the pm-toolchain group with 3 updates ([#180](https://github.com/unbraind/pm-todos/pull/180))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#176](https://github.com/unbraind/pm-todos/pull/176))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#177](https://github.com/unbraind/pm-todos/pull/177))

## 2026.10.31 - 2026-10-31

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#173](https://github.com/unbraind/pm-todos/pull/173))

## 2026.10.30 - 2026-10-30

### Fixed

- Restore generated notes for prepared 2026.10.29 ([pm-todos-release-notes-1029](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-release-notes-1029.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#171](https://github.com/unbraind/pm-todos/pull/171))

## 2026.10.29 - 2026-10-29

### Added

- Preview marked checklist hierarchy repairs before applying relations ([pm-todos-checklist-hierarchy](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-checklist-hierarchy.toon))
- Coordinate row ownership across selected TODO files ([pm-todos-cross-file](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-cross-file.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#167](https://github.com/unbraind/pm-todos/pull/167))

## 2026.10.28 - 2026-10-28

### Fixed

- Release checks fail after the release version bump ([pm-todos-pack-name](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-pack-name.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#163](https://github.com/unbraind/pm-todos/pull/163))
- Bump the pm-toolchain group with 3 updates ([#158](https://github.com/unbraind/pm-todos/pull/158))

## 2026.10.27 - 2026-10-27

### Other

- Point the npm homepage at the package catalog and link the author ([pm-todos-oet6](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-oet6.toon))

### Dependencies

- Bump the codeql-action group across 1 directory with 2 updates ([#152](https://github.com/unbraind/pm-todos/pull/152))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#154](https://github.com/unbraind/pm-todos/pull/154))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#153](https://github.com/unbraind/pm-todos/pull/153))

## 2026.10.25 - 2026-10-25

### Added

- Propose stable todo source changes without applying them ([pm-todos-watcher](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-watcher.toon))
- Reconcile todo.txt editing sessions without overwriting concurrent edits ([pm-todos-sessions](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-sessions.toon))

### Other

- Retry watcher stability sampling when a timer returns early ([pm-todos-watcher-stability-timer](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-watcher-stability-timer.toon))
- Respect workspace terminal roles and use host-bound TODO operations ([pm-todos-sdk-status-host](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-sdk-status-host.toon))
- Correct tracker comments from PR 140 review ([pm-todos-review140](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-review140.toon))

## 2026.10.24 - 2026-10-24

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#139](https://github.com/unbraind/pm-todos/pull/139))

## 2026.10.23 - 2026-10-23

### Changed

- Adopt pm-github 2026.10.16: default-branch-safe gated sync and daily gated closeout PRs ([pm-todos-gvzm](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-gvzm.toon))
- Enable the gated GitHub issue sync ([pm-todos-maint1014](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-maint1014.toon))

### Fixed

- The changelog gate stamps an untagged version with the current date, so its verdict flips every midnight with no commit ([pm-todos-14uh](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-14uh.toon))
- Isolate ambiguity snapshots across CLI and SDK read contexts ([pm-todos-cache-context](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-cache-context.toon))
- Make legacy TODO importer share native input and preview contract ([pm-todos-ztuk](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ztuk.toon))
- The release job authenticated with a stored npm token that expired, so publishing stopped while every other gate stayed green ([pm-todos-xxd3](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-xxd3.toon))
- A release run bumped and committed a new version every night while publishing was impossible, because the only externally-failable step runs last ([pm-todos-6cod](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-6cod.toon))

### Deprecated

- Replace deprecated list-all readers with SDK-certified canonical complete reads ([pm-todos-x5my](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-x5my.toon))

### Other

- Enable GitHub CodeQL code scanning ([pm-todos-6g2c](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-6g2c.toon))
- Certify pm-todos on PM CLI/SDK 2026.10.4 and consolidate pending dependency updates ([pm-todos-zpyc](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-zpyc.toon))

## 2026.10.22 - 2026-10-22

No changes.

## 2026.10.20 - 2026-10-20

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#134](https://github.com/unbraind/pm-todos/pull/134))

## 2026.10.19 - 2026-10-19

### Dependencies

- Bump the codeql-action group with 2 updates ([#132](https://github.com/unbraind/pm-todos/pull/132))

## 2026.10.17 - 2026-10-17

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#128](https://github.com/unbraind/pm-todos/pull/128))

## 2026.10.16 - 2026-10-16

No changes.

## 2026.10.15 - 2026-10-15

### Dependencies

- Bump @unbrained/pm-cli ([#126](https://github.com/unbraind/pm-todos/pull/126))

## 2026.10.14 - 2026-10-14

### Dependencies

- Bump @unbrained/pm-cli ([#122](https://github.com/unbraind/pm-todos/pull/122))
- Bump @types/node ([#123](https://github.com/unbraind/pm-todos/pull/123))

## 2026.10.12 - 2026-10-12

### Fixed

- Isolate concurrent packed fixtures from repository merge-driver configuration ([pm-todos-il19](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-il19.toon))

### Dependencies

- Bump the codeql-action group with 2 updates ([#119](https://github.com/unbraind/pm-todos/pull/119))

## 2026.10.11 - 2026-10-11

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#115](https://github.com/unbraind/pm-todos/pull/115))

## 2026.10.9 - 2026-10-09

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#113](https://github.com/unbraind/pm-todos/pull/113))

## 2026.10.8 - 2026-10-08

### Added

- Preserve todo.txt project and context fidelity ([pm-todos-3nss](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-3nss.toon))

## 2026.10.5 - 2026-10-05

### Other

- Auto-merge green Dependabot updates and group the pm toolchain into one daily PR ([pm-todos-jvp5](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-jvp5.toon))

## 2026.10.3 - 2026-10-03

No changes.

## 2026.9.26 - 2026-09-26

### Other

- Certify pm CLI 2026.9.23 and adopt the guarded pm-ops merge-driver launcher ([pm-todos-b671](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-b671.toon))

## 2026.9.22 - 2026-09-22

### Fixed

- A publish that npm accepts late is reported as failed and the GitHub Release is skipped on bun mirror lag ([pm-todos-nxi4](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-nxi4.toon))

### Other

- Certify pm CLI 2026.9.21 and install merge drivers through the canonical pm-ops launcher ([pm-todos-cmx2](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-cmx2.toon))

### Dependencies

- Bump @types/node from 26.5.1 to 26.6.2 ([#98](https://github.com/unbraind/pm-todos/pull/98))

## 2026.9.19 - 2026-09-19

No changes.

## 2026.9.18 - 2026-09-18

### Other

- Certify pm CLI 2026.9.17 ([pm-todos-zrxn](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-zrxn.toon))

### Dependencies

- Bump pm-changelog from 2026.9.6 to 2026.9.13 ([#91](https://github.com/unbraind/pm-todos/pull/91))
- Bump @types/node from 26.4.1 to 26.5.1 ([#92](https://github.com/unbraind/pm-todos/pull/92))
- Bump the codeql-action group with 2 updates ([#93](https://github.com/unbraind/pm-todos/pull/93))

## 2026.9.13 - 2026-09-13

### Fixed

- parseMarkdownTodos is linear; strengthen linearity test to use growth exponent instead of single N-to-4N ratio ([pm-todos-om8n](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-om8n.toon))

### Other

- Certify pm CLI 2026.9.12 and the pm-ops 2026.9.11 auditor ([pm-todos-wboc](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-wboc.toon))

## 2026.9.11 - 2026-09-11

### Changed

- Certify pm CLI 2026.9.10 and record the truthful update-coverage warning it introduces ([pm-todos-ctue](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-ctue.toon))

### Fixed

- Seven publish-attestation bypasses stayed open because the caret range floated and the lockfile did not ([pm-todos-zgwg](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-zgwg.toon))

## 2026.9.9 - 2026-09-09

No changes.

## 2026.9.8 - 2026-09-08

### Security

- Consume the canonical attestation gate instead of carrying a copy of it ([pm-todos-sgex](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-sgex.toon))

### Dependencies

- Bump @types/node from 26.4.0 to 26.4.1 ([#79](https://github.com/unbraind/pm-todos/pull/79))

## 2026.9.7 - 2026-09-07

### Other

- Pin pm toolchain to 2026.9.5 / changelog 2026.9.2 ([pm-todos-neey](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-neey.toon))

## 2026.9.3 - 2026-09-03

### Security

- Resolve polynomial-redos code-scanning alerts by measurement ([pm-todos-5vxe](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-5vxe.toon))

## 2026.9.1 - 2026-09-01

### Fixed

- pm-todos runs CodeQL but received no dependency updates, because it had no Dependabot configuration ([pm-todos-shd9](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-shd9.toon))

### Dependencies

- Bump actions/checkout from 6 to 7 ([#73](https://github.com/unbraind/pm-todos/pull/73))
- Bump actions/setup-node from 6 to 7 ([#72](https://github.com/unbraind/pm-todos/pull/72))
- Bump @types/node from 26.1.1 to 26.4.0 ([#70](https://github.com/unbraind/pm-todos/pull/70))
- Bump the codeql-action group with 2 updates ([#71](https://github.com/unbraind/pm-todos/pull/71))

## 2026.8.29 - 2026-08-29

### Fixed

- A failed provenance publish silently falls back to an unattested one ([pm-todos-oml1](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-oml1.toon))
- Reachable history privacy clearance is required before further release ([pm-todos-oz1n](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-oz1n.toon))

### Other

- Pilot pm-github issue sync for pm-todos ([pm-todos-9hgh](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-9hgh.toon))

## 2026.8.28 - 2026-08-28

### Closed

- Closed: The identity gate deadlocks the one remediation its own failure message prescribes ([pm-todos-3a03](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-3a03.toon))

## 2026.8.16 - 2026-08-16

### Closed

- Closed: A truncated list-all answer is consumed as if it were the whole workspace ([pm-todos-iw4m](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-iw4m.toon))

## 2026.8.14 - 2026-08-14

### Fixed

- todos import silently drops every completed item and exits 0, because it closes without a reason and require_close_reason is on by default ([pm-todos-mq3x](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-mq3x.toon))

## 2026.8.11 - 2026-08-11

### Closed

- Closed: Preflight override declared no static command ownership, so the host ran it on every command ([pm-todos-ldh7](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ldh7.toon))

## 2026.8.10 - 2026-08-10

### Fixed

- Fix release publish ordering before protected main push ([pm-todos-ja6k](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ja6k.toon))
- Propagate the docstring gate entry guard fix ([pm-todos-irjt](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-irjt.toon))

### Other

- Adopt the mandatory docstring gate ([pm-todos-g8m7](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-g8m7.toon))

## 2026.8.7 - 2026-08-07

### Other

- Gate CI on strict tracked pm project health ([pm-todos-qpyp](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-qpyp.toon))

## 2026.8.4 - 2026-08-04

### Other

- Resolve pm-changelog to the release that derives release dates in UTC ([pm-todos-zalo](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-zalo.toon))

## 2026.7.29 - 2026-07-29

### Added

- Enforce a real coverage gate by running tests against TypeScript sources ([pm-todos-zo96](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-zo96.toon))

### Other

- Adopt pm-cli 2026.7.29 ([pm-todos-wrku](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-wrku.toon))

## 2026.7.28 - 2026-07-28

### Other

- Adopt pm-cli 2026.7.28 ([pm-todos-ktww](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-ktww.toon))

## 2026.7.27 - 2026-07-27

### Removed

- Adopt pm-cli 2026.7.26 typed authoring contracts and remove the any-cast defineExtension shim ([pm-todos-sxrp](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-sxrp.toon))

### Other

- Type every importer, exporter, and preflight context without any ([pm-todos-l5xl](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-l5xl.toon))

### Closed

- Closed: todos validate and todos sync fail to register on pm-cli 2026.7.27 because they redeclare the host-owned --json global ([pm-todos-cq41](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-cq41.toon))

## 2026.7.26 - 2026-07-26

### Other

- Enable governance duplicate-detection advisory mode and adopt pm-cli 2026.7.25 ([pm-todos-wvxn](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-wvxn.toon))

### Closed

- Closed: Documented install command fails: pm install github.com/unbraind/pm-todos cannot resolve an entry file ([pm-todos-zffc](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-zffc.toon))

## 2026.7.25 - 2026-07-25

### Other

- Adopt --respect-item-release in changelog scripts and bump pm-changelog to 2026.7.24 ([pm-todos-sn6h](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-sn6h.toon))

### Closed

- Closed: pm item reads are capped at Node's 1 MiB spawnSync default, so a mature tracker fails with no diagnosis ([pm-todos-9b5z](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-9b5z.toon))

## 2026.7.23 - 2026-07-23

### Other

- Adopt pm field-aware merge driver for multi-agent branch-merge safety ([pm-todos-qa0y](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-qa0y.toon))

### Closed

- Closed: Recommend pm merge reconcile (2026.7.22) over raw history-repair in Multi-agent merge safety docs ([pm-todos-11hd](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-11hd.toon))

## 2026.7.22 - 2026-07-22

No changes.

## 2026.7.11 - 2026-07-11

### Added

- Full pm ecosystem production pass for pm-todos ([pm-todos-gev1](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-gev1.toon))

### Fixed

- Fix todo status resolution, jsonl parse, and remove letter priority map ([pm-todos-p88p](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-p88p.toon))
- Preserve rich JSONL fields across installed pm-todos import/export ([pm-todos-ejm7](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-ejm7.toon))
- todos import/export unusable via CLI: importer/exporter registrations omit arguments+flags ([pm-todos-chgi](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-chgi.toon))
- Adversarial review pass 2026-07-10 ([pm-todos-98ht](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-98ht.toon))

### Other

- Ecosystem release readiness pass 2026-07-06 ([pm-todos-gcjm](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-gcjm.toon))
- Production-readiness audit 2026-05-28 ([pm-todos-kgjf](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-kgjf.toon))
- Full-cycle hardening wave: pm-todos ([pm-todos-v3lk](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-v3lk.toon))
- Harden release bun-verify so registry-mirror lag cannot block the GitHub release ([pm-todos-sl3m](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-sl3m.toon))

## 2026.7.10 - 2026-07-10

### Other

- Enhance pm-todos: jsonl, sync, filter, priority-map, checkbox formats ([pm-todos-272z](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-272z.toon))

### Dependencies

- Bump @unbrained/pm-cli + pm-changelog to 2026.7.6, set version 2026.7.6-1

## 2026.7.6 - 2026-07-06

### Fixed

- Fix release CI ordering (publish-before-tag) ([pm-todos-8gik](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-8gik.toon))

### Other

- Align Node engine with pm CLI runtime ([pm-todos-i0e1](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-i0e1.toon))
- Regenerate CHANGELOG after pm close item ([pm-todos-7dm6](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-7dm6.toon))

## 2026.6.14 - 2026-06-14

No changes.

## 2026.6.13 - 2026-06-13

No changes.

## 2026.6.10-1 - 2026-06-10

No changes.

## 2026.6.10 - 2026-06-09

No changes.

## 2026.6.9 - 2026-06-09

### Added

- Add native todo-state import/export support ([pm-todos-auvq](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-auvq.toon))
- Idempotent --upsert import (no duplicates on re-import) ([pm-todos-7l60](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-7l60.toon))

## 2026.6.8 - 2026-06-08

No changes.

## 2026.6.7 - 2026-06-07

### Added

- Round-trip markdown TODO priority and due metadata ([pm-todos-68cf](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-68cf.toon))

### Other

- Harden release readiness checks ([pm-todos-200x](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-200x.toon))
- Align package dependencies to pm CLI/SDK 2026.6.6 ([pm-todos-edol](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/chores/pm-todos-edol.toon))

## 2026.6.5-1 - 2026-06-05

### Fixed

- Round-trip import corrupts title + drops type (\[Type\] tag not parsed back) ([pm-todos-982k](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-982k.toon))

## 2026.6.5 - 2026-06-05

No changes.

## 2026.6.4-1 - 2026-06-04

### Added

- preflight: fail-fast todo.txt/markdown syntax gate before import ([pm-todos-86gr](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-86gr.toon))

## 2026.6.4 - 2026-06-04

### Other

- todo.txt date + key:value round-trip fidelity, --status import, export --sort ([pm-todos-qyv4](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-qyv4.toon))

## 2026.6.3 - 2026-06-02

### Added

- Deepen pm-todos: todo.txt + GH task-list + validate + grouping + full field round-trip ([pm-todos-vqr8](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-vqr8.toon))

### Other

- Decision: priority-letter<-\>number mapping ([pm-todos-c710](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-c710.toon))
- --group-by status\|sprint\|type sectioning on export ([pm-todos-oqcd](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-oqcd.toon))
- todos validate <file\> command ([pm-todos-q1v5](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-q1v5.toon))
- Full field round-trip in markdown (type/priority/tags/deadline/status/assignee) ([pm-todos-i8qd](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-i8qd.toon))
- GitHub-flavored task-list export (--format tasklist) ([pm-todos-hiry](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-hiry.toon))
- todo.txt format import + export (--format todotxt) ([pm-todos-1q04](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-1q04.toon))

## 2026.6.2 - 2026-06-02

### Added

- Enhance markdown TODO parser + native importer/exporter pipeline ([pm-todos-2e52](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-2e52.toon))

## 2026.6.1 - 2026-06-01

### Fixed

- Command handlers threw plain Error (no exitCode) → runtime double-invocation ([pm-todos-3nch](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-3nch.toon))

## 2026.5.31 - 2026-05-31

No changes.

## 2026.5.30 - 2026-05-30

No changes.

## 2026.5.29 - 2026-05-29

### Added

- Hands-on functional test pass 2026-05-29 (real data) ([pm-todos-nhiu](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/features/pm-todos-nhiu.toon))

### Fixed

- todos import --dry-run silently ignored (still writes) ([pm-todos-mn0f](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-mn0f.toon))

### Closed

- Closed: todos import/export return error object instead of throwing (exit 0 on failure) ([pm-todos-2wy2](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/issues/pm-todos-2wy2.toon))

## 2026.5.28 - 2026-05-28

### Added

- Add publish retry + provenance fallback to release workflow ([pm-todos-kxlz](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-kxlz.toon))

## 2026.5.27 - 2026-05-27

### Added

- Add bun-install verification to release workflow ([pm-todos-y5jp](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-y5jp.toon))

## 2026.5.26 - 2026-05-26

### Fixed

- Fix .gitignore + release workflow conflict for dist/ ([pm-todos-rx7k](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-rx7k.toon))
- ci: fix release workflow step ordering ([pm-todos-rh95](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-rh95.toon))

### Other

- Release readiness hardening for pm-todos ([pm-todos-8a8c](https://github.com/unbraind/pm-todos/blob/main/.agents/pm/tasks/pm-todos-8a8c.toon))
