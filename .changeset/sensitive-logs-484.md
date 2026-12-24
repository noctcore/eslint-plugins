---
'@noctcore/eslint-plugin-observability': patch
---

`no-sensitive-fields-in-logs` skips keys over fixed values, lengths and other metadata reads, and token ids.

These no longer report: `{ password: 'x' }`, `secret.length`, `accessToken.expires_at`, `tokenId` and `apiKeyId`. `secretId`, `cookieId` and `tokenKey` still report.

Behaviour change: a credential typed into the log call, the length of a secret and a token id used as the credential are no longer reported. No option brings these back.

Docs: /rules/observability/no-sensitive-fields-in-logs/
