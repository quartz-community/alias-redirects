---
"@quartz-community/alias-redirects": patch
---

While serving (`quartz build --serve`), notes your filters don't publish (drafts, notes without `publish: true`, …) no longer get redirects when they change. A full build already skipped them; on a rebuild their aliases and permalink paths redirected to pages that don't exist.
