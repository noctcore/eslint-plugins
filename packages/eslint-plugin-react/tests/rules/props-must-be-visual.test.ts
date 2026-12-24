import { describe, expect, it } from 'vitest';

import { ruleTester } from '@noctcore/eslint-test-utils';

import { compileDenyPropNames, propsMustBeVisualRule } from '../../src/rules/props-must-be-visual';

// De-projected: the component-file gate is dropped — the rule keys off the
// `*Props` naming convention and applies wherever such a contract is declared.
const FILE = 'LoginForm.tsx';

/** Denied names whose declared type cannot be the value they are named after. */
const QUIET_MEMBERS: readonly string[] = [
  'useCredentialStore: boolean',
  'onUseCredentialStoreChange: (checked: boolean) => void',
  // A callback is quiet even when it passes the value on.
  'onCredentialChange: (credential: string) => void',
  'currentUserMenu?: React.ReactNode',
  'currentUserBadge?: React.ReactNode | ((user: User) => JSX.Element) | null',
  "currentUserMenu?: LayerProps['menu']",
  'currentUserIcon: ComponentType',
  'onCurrentUser: MouseEventHandler<HTMLElement>',
  'currentUserIsOwner: true | false',
  'credentialNotice: CredentialNoticeProps',
  // A secret name with a named, inline, array or literal type is not taken for the value.
  'secret: ScanHit',
  'credential: { id: string }',
  'apiKey: string | ApiKeyRow',
  "jwt: 'none' | 'hs256'",
  // A captcha result is made in the browser to be sent once.
  'captchaToken: string',
  'recaptchaToken?: string | null',
  'reCaptchaToken: string',
  'turnstileToken: string',
  'hCaptchaToken: string',
  // A default name has to end where a word ends.
  'currentUsername: string',
  'currentUsernameRef: unknown',
  'credentialed: string',
  // A secret name that ends in `Id` is the id of a record, not the secret in it.
  'credentialId: number',
  'delegationCredentialId?: string | null',
  'apiKeyId: string',
  'credentialIds: string[]',
  'apiKeyID',
  'credential_id: string',
];

/** Denied names that stay: the type can carry the value. */
const REPORTED_MEMBERS: readonly string[] = [
  'userId?: number',
  'currentUserEmail?: string',
  'csrfToken?: string | null',
  'resetToken: string | undefined',
  'clientSecret: string',
  'apiKey: any',
  'jwt: unknown',
  'token',
  'currentUser: User',
  'currentUser: User | null',
  'userIds: string[]',
  'sessionId: Id<Session>',
  'currentUser: { id: string }',
  // Identity ids stay, and a lowercase `id` ending is part of a word, not a record id.
  'currentUserId: string',
  'currentUsers: User[]',
  'currentUser_id: string',
  'apiKeys: string',
  'credentialsJson: string',
  'jwtExpiry: number',
  'captchaSecretToken: string',
  'sessionToken: string',
  'sessionId: string',
  'credentialPaid: string',
];

ruleTester.run('props-must-be-visual', propsMustBeVisualRule, {
  valid: [
    ...QUIET_MEMBERS.flatMap((member) => [
      { code: `interface MenuProps { ${member}; }`, filename: FILE },
      { code: `type MenuProps = { ${member}; };`, filename: FILE },
    ]),
    // Visual props.
    {
      code: `interface LoginFormProps { label: string; disabled?: boolean; }`,
      filename: FILE,
    },
    // Non-Props interface is not a props surface.
    {
      code: `interface AuthState { userId: string; token: string; }`,
      filename: FILE,
    },
    // Visual props expressed as a type-alias object literal.
    {
      code: `type LoginFormProps = { label: string; disabled?: boolean; };`,
      filename: FILE,
    },
    // A non-Props type alias is not a props surface.
    {
      code: `type AuthState = { userId: string; token: string; };`,
      filename: FILE,
    },
    // A live `password` input is a legitimate visual concern (not on the denylist).
    {
      code: `interface LoginFormProps { password: string; }`,
      filename: FILE,
    },
    // Layout-independent: a visual `*Props` passes even in a plain `.ts` module.
    {
      code: `interface ThingProps { label: string; }`,
      filename: 'src/lib/types.ts',
    },
    // A `.ts` module with nothing of React describes no component.
    ...['src/server/metrics.ts', 'src/mail/provider.mts', 'src/pay/factory.cts'].map((filename) => ({
      code: `import { db } from '../db';\ninterface QueryProps { userId?: string; apiKey: string; }`,
      filename,
    })),
    // A custom denylist can whitelist by narrowing to a single pattern.
    {
      code: `interface LoginFormProps { token: string; }`,
      filename: FILE,
      options: [{ denyPropNames: ['^ssn$'] }],
    },
    // Design tokens, counts and UI flags are not secrets.
    { code: `interface ThemeSwatchProps { tokens: string[]; tokenCount: number; showSecretField: boolean; }`, filename: FILE },
  ],
  invalid: [
    ...REPORTED_MEMBERS.flatMap((member) =>
      [`interface MenuProps { ${member}; }`, `type MenuProps = { ${member}; };`].map((code) => ({
        code,
        filename: FILE,
        errors: [{ messageId: 'nonVisualProp' as const }],
      })),
    ),
    // A custom pattern is read like an identity name: any type that can carry the value.
    {
      code: `interface FormProps { ssn: Ssn; onSsn: () => void; }`,
      filename: FILE,
      options: [{ denyPropNames: ['ssn'] }],
      errors: [{ messageId: 'nonVisualProp', data: { prop: 'ssn' } }],
    },
    // A custom pattern brings back the named types a built-in secret name leaves alone.
    {
      code: `interface FormProps { credentials: Credentials; clientSecret: { value: string }; apiKeys: string[]; }`,
      filename: FILE,
      options: [{ denyPropNames: ['^credentials$', '^clientSecret$', '^apiKeys$'] }],
      errors: [{ messageId: 'nonVisualProp' }, { messageId: 'nonVisualProp' }, { messageId: 'nonVisualProp' }],
    },
    // A custom pattern that names a record id still reports it.
    {
      code: `interface FormProps { apiKeyId: string; }`,
      filename: FILE,
      options: [{ denyPropNames: ['^apiKeyId$'] }],
      errors: [{ messageId: 'nonVisualProp' }],
    },
    {
      code: `interface OAuthButtonProps { clientSecret: string; }`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    {
      code: `interface LoginFormProps { userId: string; }`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    {
      code: `interface LoginFormProps { resetToken: string; }`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    {
      code: `interface LoginFormProps { currentUser: unknown; }`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    // Type-alias object-literal props are checked just like interfaces.
    {
      code: `type LoginFormProps = { userId: string; };`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    {
      code: `type LoginFormProps = { resetToken: string; };`,
      filename: FILE,
      errors: [{ messageId: 'nonVisualProp' }],
    },
    // Layout-independent: a credential prop in a plain `.ts` `*Props` still reds.
    {
      code: `import type { ReactNode } from 'react';\ninterface ThingProps { token: string; }`,
      filename: 'src/lib/auth-types.ts',
      errors: [{ messageId: 'nonVisualProp' }],
    },
    // Anything of React keeps a `.ts` module checked.
    ...[
      `export type { FC } from 'react';`,
      `import { useQuery } from '@tanstack/react-query';`,
      `import { h } from 'preact';`,
      `type Slot = React.ReactNode;`,
      `type Slot = JSX.Element;`,
      `type Slot = import('react').ReactNode;`,
      `import R = require('react');`,
      `const R = require('react');`,
    ].map((line) => ({
      code: `${line}\ninterface ThingProps { userId: string; }`,
      filename: 'src/lib/types.ts',
      errors: [{ messageId: 'nonVisualProp' as const }],
    })),
    // Types alone in a `.tsx` file are still a component's.
    {
      code: `interface ThingProps { userId: string; }`,
      filename: 'src/components/types.tsx',
      errors: [{ messageId: 'nonVisualProp' }],
    },
    // A pattern of your own is matched as written, inside a word or on a captcha result.
    {
      code: `interface FormProps { currentUsername: string; captchaToken: string; }`,
      filename: FILE,
      options: [{ denyPropNames: ['^currentUsern', '^captchaToken$'] }],
      errors: [{ messageId: 'nonVisualProp' }, { messageId: 'nonVisualProp' }],
    },
    // A custom denylist can flag a project-specific name.
    {
      code: `interface LoginFormProps { ssn: string; }`,
      filename: FILE,
      options: [{ denyPropNames: ['^ssn$'] }],
      errors: [{ messageId: 'nonVisualProp' }],
    },
  ],
});

describe('compileDenyPropNames', () => {
  it('compiles valid patterns', () => {
    const patterns = compileDenyPropNames(['^userId$', 'token']);
    expect(patterns).toHaveLength(2);
    expect(patterns[0]?.test('userId')).toBe(true);
  });

  it('throws an actionable error naming the malformed pattern', () => {
    expect(() => compileDenyPropNames(['^valid$', '(['])).toThrow(/\(\[/);
    expect(() => compileDenyPropNames(['(['])).toThrow(/Invalid `denyPropNames` entry/);
  });
});
