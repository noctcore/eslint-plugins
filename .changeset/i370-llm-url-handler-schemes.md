---
'@noctcore/eslint-plugin-llm': patch
---

`no-llm-output-to-sink` knows more protocol handlers for the URL of `fetch`: application handlers such as `steam`, `zoommtg`, `jnlp`, `microsoft-edge`, `slack`, `mailto`, `tel`, `ssh` and `vnc`, and every scheme that starts with `ms-`. Relative text the model output can finish into one of them (`` fetch(`steam${text}`) ``) is now reported. The list is the one `@noctcore/eslint-plugin-security` uses.
