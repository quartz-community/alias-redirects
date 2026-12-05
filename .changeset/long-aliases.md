---
"@quartz-community/alias-redirects": patch
---

An alias too long for a file name (over 255 bytes in one folder or file name, e.g. about 83 characters in Japanese) is skipped with a warning. It used to stop the emitter with ENAMETOOLONG, so every redirect after it was missing.
