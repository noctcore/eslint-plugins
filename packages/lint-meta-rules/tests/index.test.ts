import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';

import * as pkg from '../src/index';
import { OPT_IN_RULE_IDS, RULE_FACTORIES, RULE_IDS, createAllRules } from '../src/index';

describe('package export surface', () => {
  test('RULE_FACTORIES covers every rule id and each is a factory', () => {
    expect(RULE_IDS.sort()).toEqual(
      [
        'agent-doc-size',
        'agents-doc-presence',
        'claude-md-imports-agents-md',
        'docs-cited-paths-exist',
        'no-em-dash',
        'eslint-override-paths-exist',
        'github-actions-timeout-required',
        'tsconfig-include-paths-exist',
        'pnpm-override-ledger',
        'pnpm-hardening-settings',
        'noctcore-packages-current',
        'node-version-parity',
        'banned-dependencies',
        'canonical-helpers-single-home',
        'compose-service-hardening',
        'dockerfile-base-image-digest-pin',
        'file-size-ratchet',
        'github-actions-concurrency-explicit',
        'github-actions-expression-syntax',
        'github-actions-least-privilege-permissions',
        'github-actions-no-template-injection',
        'github-actions-package-cache',
        'github-actions-paths-filter-permissions',
        'github-actions-pip-install-pinned',
        'github-actions-runner-pinned',
        'github-actions-security-no-cancel',
        'github-actions-self-hosted-fork-guard',
        'github-actions-sha-pinned',
        'layer-rank',
        'no-cloned-component-folders',
        'no-warn-severity',
        'package-shape',
        'rust-command-placement',
        'rust-layer-rank',
        'rust-module-shape',
        'security-scanner-version-parity',
        'service-image-digest-pin',
        'shared-tool-version-parity',
        'test-files-require-source-sibling',
        'test-runner-segregation',
        'test-sibling-enforcement',
        'test-workspace-enrollment',
        'ui-primitive-shape',
        'workspace-graph-parity',
      ].sort(),
    );
    for (const id of RULE_IDS) {
      expect(typeof RULE_FACTORIES[id]).toBe('function');
    }
  });

  test("the README states the main entry's factory count", () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const stated = /The main entry exports (\d+) factories/u.exec(readme)?.[1];

    expect(Number(stated)).toBe(RULE_IDS.length);
  });

  test('OPT_IN_RULE_IDS lists exactly the opt-in catalog rules', () => {
    expect([...OPT_IN_RULE_IDS]).toEqual([
      'agent-doc-size',
      'claude-md-imports-agents-md',
      'compose-service-hardening',
      'docs-cited-paths-exist',
      'github-actions-package-cache',
      'no-em-dash',
      'rust-command-placement',
      'rust-layer-rank',
      'rust-module-shape',
      'shared-tool-version-parity',
      'test-files-require-source-sibling',
    ]);
    for (const id of OPT_IN_RULE_IDS) {
      expect(RULE_IDS).toContain(id);
    }
  });

  test('createAllRules() skips the opt-in rules', () => {
    const ids = createAllRules().map((rule) => rule.id);
    expect(ids.sort()).toEqual(RULE_IDS.filter((id) => !OPT_IN_RULE_IDS.includes(id)).sort());
    expect(ids).not.toContain('test-files-require-source-sibling');
    expect(ids).not.toContain('github-actions-package-cache');
    expect(ids).not.toContain('shared-tool-version-parity');
    expect(ids).not.toContain('rust-module-shape');
    expect(ids).not.toContain('compose-service-hardening');
    expect(ids).not.toContain('agent-doc-size');
    expect(ids).not.toContain('claude-md-imports-agents-md');
    expect(ids).not.toContain('docs-cited-paths-exist');
    expect(ids).not.toContain('no-em-dash');
  });

  test('createAllRules({ optIn }) adds a named opt-in rule', () => {
    const ids = createAllRules({ optIn: ['shared-tool-version-parity', 'rust-module-shape'] }).map((rule) => rule.id);
    expect(ids).toContain('shared-tool-version-parity');
    expect(ids).toContain('rust-module-shape');
    expect(ids).not.toContain('github-actions-package-cache');
    expect(ids).not.toContain('rust-layer-rank');
    expect(createAllRules({ optIn: [...OPT_IN_RULE_IDS] }).map((rule) => rule.id).sort()).toEqual([...RULE_IDS].sort());
  });

  test('createAllRules() instantiates every factory with defaults', () => {
    const rules = createAllRules({ optIn: [...OPT_IN_RULE_IDS] });
    expect(rules).toHaveLength(RULE_IDS.length);
    for (const r of rules) {
      expect(typeof r.id).toBe('string');
      expect(typeof r.run).toBe('function');
      expect(['config', 'source-text', 'supply-chain', 'ci', 'testing']).toContain(r.category);
    }
  });

  test('every create* factory and countLines is exported by name', () => {
    const expected = [
      'createAgentDocSizeRule',
      'createAgentsDocPresenceRule',
      'createClaudeMdImportsAgentsMdRule',
      'createDocsCitedPathsExistRule',
      'createNoEmDashRule',
      'createEslintOverridePathsExistRule',
      'createGithubActionsTimeoutRequiredRule',
      'createTsconfigIncludePathsExistRule',
      'createPnpmOverrideLedgerRule',
      'createPnpmHardeningSettingsRule',
      'createNoctcorePackagesCurrentRule',
      'createNodeVersionParityRule',
      'createBannedDependenciesRule',
      'createCanonicalHelpersSingleHomeRule',
      'createComposeServiceHardeningRule',
      'createDockerfileBaseImageDigestPinRule',
      'createFileSizeRatchetRule',
      'createGithubActionsConcurrencyExplicitRule',
      'createGithubActionsExpressionSyntaxRule',
      'createGithubActionsLeastPrivilegePermissionsRule',
      'createGithubActionsNoTemplateInjectionRule',
      'createGithubActionsPackageCacheRule',
      'createGithubActionsPathsFilterPermissionsRule',
      'createGithubActionsPipInstallPinnedRule',
      'createGithubActionsRunnerPinnedRule',
      'createGithubActionsSecurityNoCancelRule',
      'createGithubActionsSelfHostedForkGuardRule',
      'createGithubActionsShaPinnedRule',
      'createLayerRankRule',
      'createNoClonedComponentFoldersRule',
      'createNoWarnSeverityRule',
      'createPackageShapeRule',
      'createRustCommandPlacementRule',
      'createRustLayerRankRule',
      'createRustModuleShapeRule',
      'createSecurityScannerVersionParityRule',
      'createServiceImageDigestPinRule',
      'createSharedToolVersionParityRule',
      'createTestFilesRequireSourceSiblingRule',
      'createTestRunnerSegregationRule',
      'createTestSiblingEnforcementRule',
      'createTestWorkspaceEnrollmentRule',
      'createUiPrimitiveShapeRule',
      'createWorkspaceGraphParityRule',
      'countLines',
    ];
    for (const name of expected) {
      expect(typeof (pkg as Record<string, unknown>)[name]).toBe('function');
    }
  });
});

describe('sub-path entry points', () => {
  test('resolved-config and prisma export their factories, and the main entry does not', async () => {
    const resolvedConfig = await import('../src/resolved-config');
    const prisma = await import('../src/prisma');
    expect(typeof resolvedConfig.createEslintConfigNoWarnRule).toBe('function');
    expect(typeof resolvedConfig.createEslintRulesNotWeakenedRule).toBe('function');
    expect(typeof resolvedConfig.createCommentRuleIdExistsRule).toBe('function');
    expect((pkg as Record<string, unknown>)['createCommentRuleIdExistsRule']).toBeUndefined();
    expect(typeof prisma.createTenantModelRegistryParityRule).toBe('function');
    expect(typeof prisma.createPrismaMethodSurfaceRule).toBe('function');
    expect(typeof prisma.createRlsPolicyCoverageRule).toBe('function');
    expect(typeof prisma.createTenantRelationCompositeFkRule).toBe('function');
    expect(typeof prisma.createRecipientQueryExcludesRemovedRule).toBe('function');
    for (const name of [
      'createEslintConfigNoWarnRule',
      'createEslintRulesNotWeakenedRule',
      'createTenantModelRegistryParityRule',
      'createPrismaMethodSurfaceRule',
      'createRlsPolicyCoverageRule',
      'createTenantRelationCompositeFkRule',
      'createRecipientQueryExcludesRemovedRule',
    ]) {
      expect((pkg as Record<string, unknown>)[name]).toBeUndefined();
    }
  });

  test('session and trpc export their factories, inert with no options, and the main entry does not', async () => {
    const session = await import('../src/session');
    const trpc = await import('../src/trpc');
    const factories: Record<string, unknown> = {
      createSessionEpochCapturedRule: session.createSessionEpochCapturedRule,
      createSessionKindStampedRule: session.createSessionKindStampedRule,
      createSessionLandingDeclaredRule: session.createSessionLandingDeclaredRule,
      createSessionMintCallersRule: session.createSessionMintCallersRule,
      createIdempotencyKeyParityRule: trpc.createIdempotencyKeyParityRule,
    };
    // A ctx whose every file is a mint, a door and a guarded router: a default
    // rule that read anything would report.
    const ctx = {
      root: '/fake',
      read: () => "@Router({ alias: 'a' }) @UseMiddlewares(IdempotencyMiddleware) async b() {} this.establishSession({}); x.beginOrEstablish({});",
      exists: () => true,
      glob: () => ['apps/api/src/a.router.ts'],
      exec: () => ({ code: 0, stdout: '', stderr: '' }),
    };
    for (const [name, factory] of Object.entries(factories)) {
      expect(typeof factory).toBe('function');
      const rule = (factory as () => { run: (c: typeof ctx) => unknown[] })();
      expect(rule.run(ctx)).toEqual([]);
      expect((pkg as Record<string, unknown>)[name]).toBeUndefined();
    }
  });

  test('env exports its factory, inert with no validator, and the main entry does not', async () => {
    const env = await import('../src/env');
    const ctx = {
      root: '/fake',
      read: () => 'SESSION_SECRET=committed\n',
      exists: () => true,
      glob: () => ['.env.example'],
      exec: () => ({ code: 0, stdout: '', stderr: '' }),
    };
    const rule = env.createEnvExampleSecretsRefusedInProdRule({ sources: { dotenv: ['.env.example'] } });
    expect(await rule.runAsync?.(ctx)).toEqual([]);
    expect((pkg as Record<string, unknown>)['createEnvExampleSecretsRefusedInProdRule']).toBeUndefined();
  });

  test('i18n exports its factories, inert with no catalogs, and the main entry does not', async () => {
    const i18n = await import('../src/i18n');
    for (const name of ['createTranslationCatalogParityRule', 'createTranslationDeadKeysRule']) {
      expect(typeof (i18n as Record<string, unknown>)[name]).toBe('function');
      expect((pkg as Record<string, unknown>)[name]).toBeUndefined();
    }
    const ctx = {
      root: '/fake',
      read: () => '{}',
      exists: () => true,
      glob: () => ['locales/en.json'],
      exec: () => ({ code: 0, stdout: '', stderr: '' }),
    };
    expect(i18n.createTranslationCatalogParityRule().run?.(ctx)).toEqual([]);
  });

  test('typescript exports its factories, and the main entry does not', async () => {
    const typescript = await import('../src/typescript');
    const manifest = (await import('../package.json')).default as {
      peerDependenciesMeta: Record<string, { optional?: boolean }>;
    };
    for (const name of [
      'createNoInlineLintDisableRule',
      'createNoTsIgnoreRule',
      'createTestFileMatchesRunnerIncludeRule',
      'createSpawnCmdShimSafeRule',
      'createTestsWriteOnlyUnderTmpdirRule',
    ]) {
      expect(typeof (typescript as Record<string, unknown>)[name]).toBe('function');
      expect((pkg as Record<string, unknown>)[name]).toBeUndefined();
    }
    // The parser loads only through this entry, so the peer stays optional.
    expect(manifest.peerDependenciesMeta['typescript']?.optional).toBe(true);
  });

  test('package.json exports every entry the build emits', async () => {
    const manifest = (await import('../package.json')).default as {
      exports: Record<string, unknown>;
      scripts: { build: string };
    };
    for (const entry of ['env', 'i18n', 'prisma', 'resolved-config', 'session', 'trpc', 'typescript']) {
      // One `types` per condition: a CommonJS consumer must get the `.d.cts`
      // declarations that describe the `.cjs` file, not the ESM ones.
      expect(manifest.exports[`./${entry}`]).toEqual({
        import: { types: `./dist/${entry}.d.ts`, default: `./dist/${entry}.js` },
        require: { types: `./dist/${entry}.d.cts`, default: `./dist/${entry}.cjs` },
      });
      expect(manifest.scripts.build).toContain(`src/${entry}.ts`);
    }
  });
});
