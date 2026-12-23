---
'ultimabase': patch
---

A very long decimal string is refused at once. Its check took a time that grew with the square of its length: a request with 80,000 zeros in a `decimal` field held the server for several seconds.
