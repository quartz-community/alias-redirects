# Changelog

## 1.0.7

### Patch Changes

- 0c4b93a: An alias too long for a file name (over 255 bytes in one folder or file name, e.g. about 83 characters in Japanese) is skipped with a warning. It used to stop the emitter with ENAMETOOLONG, so every redirect after it was missing.

## 1.0.6

### Patch Changes

- 695af53: While serving (`quartz build --serve`), notes your filters don't publish (drafts, notes without `publish: true`, …) no longer get redirects when they change. A full build already skipped them; on a rebuild their aliases and permalink paths redirected to pages that don't exist.

## 1.0.5

### Patch Changes

- 3b331bb: Redirect pages keep the `#anchor` of the address they redirect from: `old-url#heading` goes to `page#heading`, not to the top of the page. A meta refresh drops the anchor; a small script now redirects first, and the meta refresh stays as the fallback without JavaScript.

## 1.0.4

### Patch Changes

- dcc9faf: Aliases that point outside the site (`../x`, `/../x`) are skipped with a warning instead of writing redirects outside the output folder (jackyzha0/quartz#2641).

## 1.0.3

### Patch Changes

- 7c9d6b1: Relative aliases (`./old`, `../x`) redirect to the right page on Windows. Their target was built with the OS path functions, so on Windows `notes/page` with the alias `./old` got the slug `notes\old`, and the redirect pointed one folder too deep (`/notes/notes/page`). Slugs are now joined with `/` on every OS.

## 1.0.2

### Patch Changes

- 4f41d71: Bundles `@quartz-community/utils` 1.1.0: a short wikilink to an Obsidian folder note (`[[Topic]]` for `Topic/Topic.md`) reaches the folder page, and anchors to headings use the same slug as heading ids. `github-slugger` is no longer a dependency of this plugin.

## 1.0.1

### Patch Changes

- d3fade8: Skip aliases and permalinks that point to the page's own path (or to another existing page) instead of overwriting the page with a redirect to itself, which caused an infinite redirect loop. A warning is logged when an alias collides with another page (jackyzha0/quartz#2590).

## 1.0.0

### Major Changes

- Stable 1.0 release. All `@quartz-community/*` dependencies now use `^1.0.0` ranges.

  Pre-1.0 caret ranges pinned the minor version (`^0.2.1` means `>=0.2.1 <0.3.0`), so
  published fixes to shared packages could never be resolved by dependents. Moving the
  ecosystem to 1.0 makes caret ranges behave conventionally.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Initial Quartz community plugin template.
