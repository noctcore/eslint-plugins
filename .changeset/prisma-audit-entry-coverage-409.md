---
'@noctcore/eslint-plugin-prisma': minor
---

`mutation-entry-must-reach-audit` gains `entryMethods`, `entryClassDecorators` and `reportOpaque`, so queue processors and jobs can be entries and unreadable entries can be reported.

Docs: /rules/prisma/mutation-entry-must-reach-audit/

`entryMethods` names entries with no decorator as the rule names them (`CleanupJob.run`). `entryClassDecorators` makes the listed methods of a decorated class entries, such as `{ decorator: 'Processor', methods: ['process'] }` for a queue processor whose `process()` carries no decorator of its own. `reportOpaque: true` reports an entry whose call graph the walk cannot read to the end (an interface method, a function held in a parameter, a graph deeper than `maxDepth`) with the edge that stopped it, instead of skipping it; with it on, the walk goes on past such an edge, so an entry that reaches an audit through the readable part is still audited; with it off, the walk stops at the edge exactly as before.

All three default off, so an existing configuration reports exactly what it reported before. The rule stays out of `recommended`, so a project that spreads `recommended` as-is sees no new errors.
