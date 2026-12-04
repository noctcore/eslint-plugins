import { ruleTester } from '@noctcore/eslint-test-utils';

import { prismaContainsRequiresEscapedInputRule } from '../../src/rules/prisma-contains-requires-escaped-input';

const ESC = { escapers: ['escapeLike'] };
const CLIENT_ESC = { ...ESC, clientProperties: ['client'] };

ruleTester.run('prisma-contains-requires-escaped-input', prismaContainsRequiresEscapedInputRule, {
  valid: [
    // The escaper and literals.
    { code: "prisma.user.findMany({ where: { lastName: { contains: escapeLike(search), mode: 'insensitive' } } });", options: [ESC] },
    { code: "prisma.company.findMany({ where: { vatId: { startsWith: 'PL' } } });", options: [ESC] },
    { code: 'prisma.company.findMany({ where: { vatId: { endsWith: `-01` } } });', options: [ESC] },
    // A method escaper on a helper object.
    { code: 'prisma.user.findMany({ where: { name: { contains: this.text.escapeLike(q) } } });', options: [ESC] },
    // A const bound to the escaper (one hop).
    { code: 'const term = escapeLike(q); prisma.user.findMany({ where: { name: { contains: term } } });', options: [ESC] },
    // Literals need no escaper, even with an empty list.
    "prisma.company.findMany({ where: { vatId: { startsWith: 'PL' } } });",
    // Not a Prisma call: a `contains` key on an unrelated object.
    { code: 'const query = { filter: { contains: search } }; elastic.search(query);', options: [ESC] },
    { code: 'chart.render({ where: { label: { contains: term } } });', options: [ESC] },
    // `data` is not a filter: a JSON payload with a `contains` key.
    { code: 'prisma.rule.create({ data: { config: { contains: term } } });', options: [ESC] },
    // A column literally named `contains`, filtered by object.
    { code: 'prisma.rule.findMany({ where: { contains: { equals: true } } });', options: [ESC] },
    // Equality is not a LIKE.
    { code: 'prisma.user.findMany({ where: { lastName: search } });', options: [ESC] },
    // `this.client` is not a Prisma client unless configured.
    { code: 'this.client.user.findMany({ where: { name: { contains: q } } });', options: [ESC] },
    // Guards whose arms are each escaped or nothing, inline and hoisted.
    { code: 'prisma.user.findMany({ where: { name: { contains: q ? escapeLike(q) : undefined } } });', options: [ESC] },
    { code: 'prisma.user.findMany({ where: { name: { contains: q && escapeLike(q) } } });', options: [ESC] },
    { code: 'prisma.user.findMany({ where: { name: { startsWith: escapeLike(q) || undefined } } });', options: [ESC] },
    { code: 'const term = q ? escapeLike(q) : null; prisma.user.findMany({ where: { name: { contains: term } } });', options: [ESC] },
    // A namespace import from a module that is not a where-type module.
    {
      code: "import * as G from './graphql/generated'; const w: G.Prisma.UserWhereInput = { name: { contains: q } };",
      filename: 'src/example.ts',
      options: [ESC],
    },
    // A same-named type that is not Prisma's: GraphQL codegen.
    {
      code: "import type { UserWhereInput } from './graphql/generated'; const where: UserWhereInput = { name: { contains: q } };",
      filename: 'src/example.ts',
      options: [ESC],
    },
    // An unqualified where type from a configured generated client module.
    {
      code: "import type { UserWhereInput } from '../generated/client'; const where: UserWhereInput = { name: { contains: escapeLike(q) } };",
      filename: 'src/example.ts',
      options: [{ ...ESC, whereTypeModules: ['../generated/client'] }],
    },
    // Map-built filters that escape.
    { code: 'prisma.user.findMany({ where: { OR: words.map((w) => ({ name: { contains: escapeLike(w) } })) } });', options: [ESC] },
    // The consumer's escaped search: words pushed onto an `AND` list, typed as a where input.
    {
      code: `
        function userSearchWhere(search: string): Prisma.UserWhereInput {
          const and: Prisma.UserWhereInput[] = [];
          for (const word of search.split(" ")) {
            and.push({ displayName: { contains: escapeLike(word) } });
          }
          const literal = { name: { startsWith: 'Acme' } };
          return { AND: and };
        }
      `,
      filename: 'src/example.ts',
      options: [ESC],
    },
  ],
  invalid: [
    // The issue's shape.
    {
      code: "prisma.user.findMany({ where: { lastName: { contains: search, mode: 'insensitive' } } });",
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch', data: { operator: 'contains', escapers: 'escapeLike()' } }],
    },
    // With no escapers configured, every non-literal value is reported.
    {
      code: 'prisma.user.findMany({ where: { lastName: { startsWith: q } } });',
      errors: [{ messageId: 'unescapedTextMatchNoEscaper', data: { operator: 'startsWith' } }],
    },
    // Shorthand operator: the bare variable is passed straight through.
    {
      code: 'prisma.user.findMany({ where: { lastName: { contains } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch', data: { operator: 'contains', escapers: 'escapeLike()' } }],
    },
    // A pattern built around an escaped value re-adds a live wildcard.
    {
      code: "prisma.user.findMany({ where: { name: { contains: escapeLike(term) + '%' } } });",
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // A template with an expression.
    {
      code: 'prisma.user.findMany({ where: { name: { endsWith: `${q}` } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch', data: { operator: 'endsWith', escapers: 'escapeLike()' } }],
    },
    // The consumer's unescaped employee search, under OR, through a where binding.
    {
      code: `
        const where = {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
          ],
        };
        await prisma.employee.findMany({ where, take: 20 });
      `,
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch', line: 4 }, { messageId: 'unescapedTextMatch', line: 5 }],
    },
    // Relation filters, NOT, spreads and pushes onto a list in the where.
    {
      code: `
        const and = [];
        and.push({ title: { contains: q } });
        const extra = { body: { startsWith: q } };
        tx.post.count({ where: { AND: and, ...extra, NOT: { author: { is: { name: { endsWith: q } } } } } });
      `,
      options: [ESC],
      errors: [
        { messageId: 'unescapedTextMatch', line: 3 },
        { messageId: 'unescapedTextMatch', line: 4 },
        { messageId: 'unescapedTextMatch', line: 5 },
      ],
    },
    // A nested relation `where` under include/select.
    {
      code: 'prisma.user.findUnique({ where: { id }, include: { posts: { where: { title: { contains: q } } } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    {
      code: 'prisma.user.findMany({ take: 5, select: { _count: { select: { posts: { where: { title: { contains: q } } } } } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // A bulk write filters too.
    {
      code: 'prisma.user.deleteMany({ where: { email: { endsWith: domain } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // Configured client property, `(tx ?? this.client)` receiver.
    {
      code: 'class R { list(tx, q) { return (tx ?? this.client).employee.findMany({ where: { displayName: { contains: q } } }); } }',
      options: [CLIENT_ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // A where built in a helper typed as a Prisma where input, with no call in sight.
    {
      code: `
        function userSearchWhere(search: string): Prisma.UserWhereInput {
          const and: Prisma.UserWhereInput[] = [];
          for (const word of search.split(" ")) {
            and.push({ displayName: { contains: word } });
          }
          return { AND: and, lastName: { startsWith: search } };
        }
      `,
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch', line: 5 }, { messageId: 'unescapedTextMatch', line: 7 }],
    },
    {
      code: "const where = { name: { contains: q } } satisfies Prisma.UserWhereInput;",
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    {
      code: "import type { UserWhereInput } from '@prisma/client'; const where: UserWhereInput = { name: { contains: q } };",
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // Guards with an unescaped arm.
    {
      code: 'prisma.user.findMany({ where: { name: { contains: q ? q : undefined } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    {
      code: 'prisma.user.findMany({ where: { name: { contains: q ?? escapeLike(r) } } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // An unqualified where type from a configured module.
    {
      code: "import type { UserWhereInput } from '../generated/client'; const where: UserWhereInput = { name: { contains: q } };",
      filename: 'src/example.ts',
      options: [{ ...ESC, whereTypeModules: ['../generated/client'] }],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // Property assignment on a typed where.
    {
      code: "const where: Prisma.UserWhereInput = {}; if (q) where.name = { contains: q }; prisma.user.findMany({ where, take: 20 });",
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // Property assignment on an untyped where that reaches a delegate call.
    {
      code: "const where = {}; where.AND = [{ name: { startsWith: q } }]; prisma.user.findMany({ where, take: 20 });",
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // Map-built filters.
    {
      code: 'prisma.user.findMany({ where: { OR: words.map((w) => ({ name: { contains: w } })) } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    {
      code: "prisma.user.findMany({ where: { OR: ['firstName', 'lastName'].map((f) => ({ [f]: { contains: q } })) } });",
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    {
      code: 'prisma.user.findMany({ where: { AND: words.flatMap(function (w) { if (!w) { return []; } return [{ name: { endsWith: w } }]; }) } });',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // The replaced lint-meta rule's cases, each reaching a delegate call.
    {
      code: `
        const where = {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
          ],
        };
        const w = { name: { contains: escapeLike(term) + '%' } };
        const short = { lastName: { contains } };
        await prisma.user.findMany({ where: { AND: [where, w, short] }, take: 20 });
      `,
      options: [ESC],
      errors: [
        { messageId: 'unescapedTextMatch', line: 4 },
        { messageId: 'unescapedTextMatch', line: 5 },
        { messageId: 'unescapedTextMatch', line: 8 },
        { messageId: 'unescapedTextMatch', line: 9 },
      ],
    },
    // `Prisma` reached through a namespace import of the client module.
    {
      code: "import * as P from '@prisma/client'; const w: P.Prisma.UserWhereInput = { name: { contains: q } };",
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
    // A where variable typed AND passed to a call reports once, not twice.
    {
      code: "const where: Prisma.UserWhereInput = { name: { contains: q } }; prisma.user.findMany({ where, take: 5 });",
      filename: 'src/example.ts',
      options: [ESC],
      errors: [{ messageId: 'unescapedTextMatch' }],
    },
  ],
});
