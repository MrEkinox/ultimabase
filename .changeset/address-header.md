---
'@ultimabase/http': minor
'@ultimabase/password': patch
---

`httpPlugin({ addressHeader })` reads the client's address in the header its platform sets, as
`do-connecting-ip` on DigitalOcean App Platform, where `X-Forwarded-For` holds the platform's own
address (D-405). password's limit of 100 failed sign-ins per address no longer counts a local or
private address, which every client shares behind a proxy the server does not read.

http reads a link-local IPv4 address (169.254.0.0/16) as nearby, as it did an IPv6 one: its rate limit
does not count it, and a request through a proxy from it logs the warning.
