---
"@quartz-community/alias-redirects": patch
---

Redirect pages keep the `#anchor` of the address they redirect from: `old-url#heading` goes to `page#heading`, not to the top of the page. A meta refresh drops the anchor; a small script now redirects first, and the meta refresh stays as the fallback without JavaScript.
