---
'ultimabase': patch
---

`semver` is 7.8.6, which fixes a slow regular expression on long version
ranges (GHSA-rfgr-cjwv-66j6). UltimaBase reads only the ranges of plugin
manifests, written in the application's code.
