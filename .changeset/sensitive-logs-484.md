---
'@noctcore/eslint-plugin-observability': minor
---

`no-sensitive-fields-in-logs` leaves `recommended`, and skips fixed values, metadata reads and token ids.

The rule judges by names, and on open-source projects too many of its reports were on names that held a record id and not a credential.

These no longer report: `{ password: 'x' }`, `secret.length`, `accessToken.expires_at`, `tokenId` and `apiKeyId`. `secretId`, `cookieId` and `tokenKey` still report, and so do a method call such as `token.charAt(0)` and a mask that a later spread writes over (`{ password: '***', ...user }`).

Behaviour change: `recommended` no longer checks log calls for sensitive names. With the rule on, a credential typed into the log call, the length of a secret and a token id used as the credential are no longer reported, and no option brings those three back, `denyNames` included.

Action needed: to keep the check, add `'noctcore-observability/no-sensitive-fields-in-logs': 'error'` to your config.

Docs: /rules/observability/no-sensitive-fields-in-logs/
