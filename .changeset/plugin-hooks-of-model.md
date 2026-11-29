---
'ultimabase': minor
---

A plugin's `hooks` may be a function of the model that returns its hooks, so a
model the plugin gives no update hook updates its rows without reading them
first. A plugin reads which writes a model's `access` rules decide in its
`writeRules`.
