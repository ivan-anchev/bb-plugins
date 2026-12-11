# PR Reviews

A **PR Reviews** app on bb's left rail that opens in the main pane, keeping
bb's thread sidebar visible. It lists your pull requests across
every GitHub project, and your merge requests across every GitLab project on
a host `glab` is signed in to, in sections with stacks as trees, and opens each
one as a guided review. See `PLUGIN_OVERVIEW.md` for
the user-facing description and `skills/pr-reviews/SKILL.md` for what the app
shows.

## Requirements

On the machine that runs bb:

- For GitHub, the GitHub CLI, installed and signed in (`gh auth login`).
- For GitLab, the GitLab CLI, installed and signed in to each host
  (`glab auth login --hostname <host>`). That sign-in is what makes a host
  trusted: a project on a host `glab` isn't signed in to isn't read.

On GitLab, merging stays on GitLab's page. Images uploaded to a private
project don't render, a project whose remote is https with a port isn't read,
and `glab` follows a redirect the signed-in instance sends.

## Install

```sh
bb marketplace add git:github.com/ivan-anchev/bb-plugins@main
bb plugin install pr-reviews@ivan-anchev
```

## Credits

The file tree and its icons are [`@pierre/trees`](https://www.npmjs.com/package/@pierre/trees)
(Apache-2.0). The path filter matches with [`picomatch`](https://www.npmjs.com/package/picomatch)
(MIT). The change kind rules in `src/guide/change-kind.ts` are ported from
[T3 Code](https://github.com/pingdotgg/t3code)'s
`packages/shared/src/changedFileKind.ts` (MIT, © 2026 T3 Tools Inc.).

## Develop

```sh
bb plugin install ./plugins/pr-reviews
bb plugin dev plugins/pr-reviews
```
