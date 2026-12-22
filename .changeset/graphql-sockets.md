---
'@ultimabase/graphql': patch
---

A GraphQL client can no longer exhaust the server without asking for a row: `pong` messages stop while it reads none, and an introspection asking for one field twice under other names is refused. A socket the server closed runs nothing its client still sends, during a maintenance above all. A new live list is no longer refused because of lists completed less than 10 seconds before.
