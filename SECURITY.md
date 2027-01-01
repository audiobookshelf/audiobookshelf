# Security

Report security issues through GitHub private vulnerability reporting.

## Rate limiting

Failed logins (`POST /login`) share one server-wide limit. Failed password changes (`PATCH /api/me/password`) are limited per user. Neither limit uses the client IP. Set `RATE_LIMIT_AUTH_MAX=0` to disable both.

Rate limiting beyond these two endpoints is the server operator's responsibility. Add a rate limiter in front of the server if you need one. A missing limiter on another route is out of scope unless it exposes a guessable secret or allows a resource to grow without a bound.

## Metadata exposure

Metadata about items (such as books, podcasts, and episodes) or groupings (such as collections, series, playlists, authors, and RSS feeds) exposed to authenticated users through the API or WebSocket is a bug, but not a security issue for the self-hosted server. Access controls are intended primarily to prevent inadvertent media access by authenticated users, such as children in a household. These access controls are not designed for strict metadata access control in commercial deployments or on large servers.

Media files must remain inaccessible when access controls (including tags, library access, or explicit flags) prevent access. An exception is RSS feeds, which are always not authenticated. Metadata exposure that enables privilege escalation, such as allowing a user to delete media files, is a security issue. Inadvertent metadata exposure will be addressed in future updates.
