import { ruleTester } from '@noctcore/eslint-test-utils';

import { createAfterFindNeedsUniqueMappingRule } from '../../src/rules/create-after-find-needs-unique-mapping';

ruleTester.run('create-after-find-needs-unique-mapping', createAfterFindNeedsUniqueMappingRule, {
  valid: [
    // The create sits in a try whose catch maps the unique violation.
    `
      async function invite(email: string) {
        const existing = await prisma.user.findUnique({ where: { email } });
        if (existing) throw new ConflictError();
        try {
          return await prisma.user.create({ data: { email } });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new ConflictError();
          }
          throw error;
        }
      }
    `,
    // A configured helper that recognises the violation.
    {
      code: `
        async function invite(email: string) {
          const existing = await prisma.user.findFirst({ where: { email } });
          if (existing) return existing;
          try {
            return await prisma.user.create({ data: { email } });
          } catch (error) {
            if (isUniqueViolation(error)) return prisma.user.findFirstOrThrow({ where: { email } });
            throw error;
          }
        }
      `,
      options: [{ uniqueViolationHelpers: ['isUniqueViolation'] }],
    },
    // A `.catch` on the create promise counts the same.
    `
      async function invite(email: string) {
        const existing = await prisma.user.findUnique({ where: { email } });
        if (existing) return existing;
        return prisma.user.create({ data: { email } }).catch((error) => {
          if (error.code === 'P2002') throw new ConflictError();
          throw error;
        });
      }
    `,
    // The try around the whole transaction, in the method that opens it.
    `
      class InviteService {
        async invite(email: string) {
          try {
            return await this.prisma.$transaction(async (tx) => {
              const existing = await tx.user.findUnique({ where: { email } });
              if (existing) throw new ConflictError();
              return tx.user.create({ data: { email } });
            });
          } catch (error) {
            if (error.code === 'P2002') throw new ConflictError();
            throw error;
          }
        }
      }
    `,
    // Find and create on different models.
    `
      async function login(userId: string) {
        const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
        return prisma.session.create({ data: { userId: user.id } });
      }
    `,
    // An upsert is the atomic form of find-then-create.
    `
      async function invite(email: string) {
        const existing = await prisma.user.findUnique({ where: { email } });
        return prisma.user.upsert({ where: { email }, create: { email }, update: {} });
      }
    `,
    // The create comes first.
    `
      async function invite(email: string) {
        const created = await prisma.user.create({ data: { email } });
        return prisma.user.findUnique({ where: { id: created.id } });
      }
    `,
    // Find and create in different functions.
    `
      class UserService {
        async exists(email: string) { return prisma.user.findUnique({ where: { email } }); }
        async create(email: string) { return prisma.user.create({ data: { email } }); }
      }
    `,
    // A named helper declared inside is its own function.
    `
      async function outer(email: string) {
        const existing = await prisma.user.findUnique({ where: { email } });
        async function make() { return prisma.user.create({ data: { email } }); }
        return existing ?? make;
      }
    `,
    // `createMany` with `skipDuplicates` never raises the violation.
    `
      async function seed(emails: string[]) {
        const existing = await prisma.user.findFirst({ where: { email: { in: emails } } });
        await prisma.user.createMany({ data: emails.map((email) => ({ email })), skipDuplicates: true });
      }
    `,
    // An ignored model.
    {
      code: `
        async function log(message: string) {
          const last = await prisma.event.findFirst({ orderBy: { createdAt: 'desc' } });
          return prisma.event.create({ data: { message, after: last?.id } });
        }
      `,
      options: [{ ignoreModels: ['event'] }],
    },
    // A catch that does not mention the violation does not count, but a catch
    // around ONLY the find is not around the create either: covered below. Here,
    // a non-Prisma `.create` is not a delegate call.
    `
      async function build(name: string) {
        const found = await prisma.template.findUnique({ where: { name } });
        return document.create({ name });
      }
    `,
    // An `OrThrow` find is a lookup of a row that must exist, not an existence check.
    `
      async function duplicate(id: string) {
        const template = await prisma.document.findUniqueOrThrow({ where: { id } });
        return prisma.document.create({ data: { title: template.title } });
      }
    `,
    // Find and create in the two arms of one `if`.
    `
      async function lookupOrCreate(email: string, input: Input) {
        if (input.lookup) {
          return prisma.user.findUnique({ where: { email } });
        } else {
          return prisma.user.create({ data: { email } });
        }
      }
    `,
    // ...of one `?:`.
    `
      async function lookupOrCreate(email: string, lookup: boolean) {
        return lookup ? prisma.user.findUnique({ where: { email } }) : prisma.user.create({ data: { email } });
      }
    `,
    // ...in different `switch` cases that do not fall through.
    `
      async function run(email: string, mode: string) {
        switch (mode) {
          case 'find':
            await prisma.user.findUnique({ where: { email } });
            break;
          case 'create':
            await prisma.user.create({ data: { email } });
            break;
        }
      }
    `,
    // The find sits in an early branch that returns.
    `
      async function run(email: string, input: Input) {
        if (input.lookup) {
          const found = await prisma.user.findUnique({ where: { email } });
          return found;
        }
        return prisma.user.create({ data: { email } });
      }
    `,
    // The find sits in a block-wrapped case that returns; the create after the switch cannot follow it.
    `
      async function run(email: string, mode: string) {
        switch (mode) {
          case 'a': {
            await prisma.user.findUnique({ where: { email } });
            return;
          }
        }
        await prisma.user.create({ data: { email } });
      }
    `,
    // A create in the test of the find's own `if` does not change how a later create pairs.
    `
      async function run(email: string) {
        if (await prisma.user.create({ data: { email } })) {
          const existing = await prisma.user.findUnique({ where: { email } });
          return existing;
        }
        await prisma.user.create({ data: { email } });
      }
    `,
    // A Json column object is not a relation write: it pairs by its key, and `meta` was not looked up.
    `
      async function record(input: Input) {
        const seen = await prisma.event.findFirst({ where: { orgId: input.orgId } });
        return prisma.event.create({ data: { title: input.title, meta: { source: 'import' } } });
      }
    `,
    // Nor is a scalar list `set`.
    `
      async function record(input: Input) {
        const seen = await prisma.event.findFirst({ where: { orgId: input.orgId } });
        return prisma.event.create({ data: { title: input.title, tags: { set: ['a'] } } });
      }
    `,
    // A parent read by id, then a child created under it: the data cannot collide with the lookup.
    `
      async function addChild(parentId: string) {
        const parent = await prisma.node.findUnique({ where: { id: parentId } });
        if (!parent) throw new NotFoundError();
        return prisma.node.create({ data: { parentId: parent.id, name: 'child' } });
      }
    `,
    // `skipDuplicates` through a local args object.
    `
      async function seed(email: string) {
        await prisma.user.findFirst({ where: { email } });
        const args = { data: [{ email }], skipDuplicates: true };
        await prisma.user.createMany(args);
      }
    `,
  ],
  invalid: [
    // The find-then-create race: both callers find nothing, both create, the
    // loser dies on the unique index as a raw error.
    {
      code: `
        async function invite(email: string) {
          const existing = await prisma.user.findUnique({ where: { email } });
          if (existing) throw new ConflictError();
          return prisma.user.create({ data: { email } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '3' } }],
    },
    // Inside one transaction the race is the same: nothing is locked by a read.
    {
      code: `
        class TagService {
          async add(name: string) {
            return this.prisma.$transaction(async (tx) => {
              const existing = await tx.tag.findFirst({ where: { name } });
              if (existing) return existing;
              return tx.tag.create({ data: { name } });
            });
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'tag', method: 'create', line: '5' } }],
    },
    // A catch that does not check the violation.
    {
      code: `
        async function invite(email: string) {
          const existing = await prisma.user.findUnique({ where: { email } });
          if (existing) return existing;
          try {
            return await prisma.user.create({ data: { email } });
          } catch (error) {
            logger.error(error);
            throw error;
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind' }],
    },
    // A try around the find only.
    {
      code: `
        async function invite(email: string) {
          try {
            const existing = await prisma.user.findUnique({ where: { email } });
            if (existing) return existing;
          } catch (error) {
            if (error.code === 'P2002') throw new ConflictError();
          }
          return prisma.user.create({ data: { email } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind' }],
    },
    // The P2002 check in the finally block is not a catch.
    {
      code: `
        async function invite(email: string) {
          const existing = await prisma.user.findUnique({ where: { email } });
          try {
            return await prisma.user.create({ data: { email } });
          } finally {
            const code = 'P2002';
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind' }],
    },
    // A helper only counts once configured.
    {
      code: `
        async function invite(email: string) {
          const existing = await prisma.user.findFirst({ where: { email } });
          try {
            return await prisma.user.create({ data: { email } });
          } catch (error) {
            if (isUniqueViolation(error)) throw new ConflictError();
            throw error;
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind' }],
    },
    // `createMany` without `skipDuplicates`, and `createManyAndReturn`.
    {
      code: `
        async function seed(emails: string[]) {
          const existing = await prisma.user.findFirst({ where: { email: { in: emails } } });
          await prisma.user.createMany({ data: emails.map((email) => ({ email })) });
          await prisma.user.createManyAndReturn({ data: [{ email: emails[0] }] });
        }
      `,
      errors: [
        { messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'createMany', line: '3' } },
        { messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'createManyAndReturn', line: '3' } },
      ],
    },
    // A compound unique selector looks up the fields inside it.
    {
      code: `
        async function join(teamId: string, userId: string) {
          const member = await prisma.membership.findUnique({ where: { teamId_userId: { teamId, userId } } });
          if (member) return member;
          return prisma.membership.create({ data: { teamId, userId } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'membership', method: 'create', line: '3' } }],
    },
    // A where the rule cannot read pairs with any create.
    {
      code: `
        async function invite(where: object, email: string) {
          const existing = await prisma.user.findFirst({ where });
          if (existing) return existing;
          return prisma.user.create({ data: { email } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '3' } }],
    },
    // So does data spread from elsewhere.
    {
      code: `
        async function invite(email: string, input: Input) {
          const existing = await prisma.user.findUnique({ where: { email } });
          if (existing) return existing;
          return prisma.user.create({ data: { ...input } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '3' } }],
    },
    // A create in relation form sets the looked-up key through the nested write, so it pairs.
    {
      code: `
        async function ensureProfile(userId: string, input: Input) {
          const profile = await prisma.profile.findUnique({ where: { userId } });
          if (profile) return profile;
          return prisma.profile.create({ data: { user: { connect: { id: userId } }, bio: input.bio } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'profile', method: 'create', line: '3' } }],
    },
    // Each case pairs with its own find, not with a find in another case.
    {
      code: `
        async function run(email: string, mode: string) {
          switch (mode) {
            case 'a': {
              const found = await prisma.user.findUnique({ where: { email } });
              if (!found) await prisma.user.create({ data: { email } });
              break;
            }
            case 'b': {
              const found = await prisma.user.findUnique({ where: { email } });
              if (!found) await prisma.user.create({ data: { email } });
              break;
            }
          }
        }
      `,
      errors: [
        { messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '5' } },
        { messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '10' } },
      ],
    },
    // Two creates in one arm: only the one after the find pairs.
    {
      code: `
        async function run(email: string, input: Input) {
          if (input.fresh) {
            await prisma.user.create({ data: { email: input.other } });
            const found = await prisma.user.findUnique({ where: { email } });
            if (!found) await prisma.user.create({ data: { email } });
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '5' } }],
    },
    // An `if` whose arm does not return does not separate them.
    {
      code: `
        async function run(email: string, input: Input) {
          let found = null;
          if (input.lookup) {
            found = await prisma.user.findUnique({ where: { email } });
          }
          return found ?? prisma.user.create({ data: { email } });
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'user', method: 'create', line: '5' } }],
    },
    // A class method on a repository-style client.
    {
      code: `
        class TagRepository {
          async ensure(name: string) {
            const found = await this.prisma.tag.findUnique({ where: { name } });
            return found ?? this.prisma.tag.create({ data: { name } });
          }
        }
      `,
      errors: [{ messageId: 'unmappedCreateAfterFind', data: { model: 'tag', method: 'create', line: '4' } }],
    },
  ],
});
