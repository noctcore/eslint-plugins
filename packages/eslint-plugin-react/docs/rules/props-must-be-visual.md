# `noctcore-react/props-must-be-visual`

> Component props describe what to render — not who is acting or what secret to use.

<!-- begin generated rule header -->
✅ In `recommended` at `error` · 💭 Type information: not needed
<!-- end generated rule header -->

## Why

Component props should describe visual concerns. Names that look like auth/business identity
(`userId`, `currentUser`, `sessionId`) or secrets at rest (`token`, `jwt`, `secret`, `apiKey`) leak
identity and credentials into the presentation layer. Pass a derived/display value instead, and read
identity or secrets in the hook. A live `password` typed into a form is a legitimate visual input (a
strength meter must receive it), so it is intentionally **not** on the denylist.

## What it flags

Members of any `*Props` interface or object type-literal alias whose name matches a `denyPropNames`
entry. Entries are matched as **case-insensitive regular expressions**, so the defaults mix anchored
names (`^userId$`) and end-anchored suffixes (`token$` matches `resetToken`, not a design `tokens`
list or a `tokenCount`; `secret$` matches `clientSecret`, not `showSecretField`). The rule keys off the `*Props`
naming convention and is layout-independent, apart from the plain modules below.

A default name has to end where a word of the member name ends, or its plural: `currentUser` matches
`currentUserEmail` and `currentUsers`, not `currentUsername`, and `credential` matches
`credentialsJson`, not `credentialed`. A pattern of your own is matched as written.

Word ends are read from capitals, digits and underscores. A name written all in lowercase, such as
`apikeyvalue` or `currentuserid`, is therefore quiet where the default stops inside it: add a pattern
of your own for such names.

A name alone says little, so the declared type is read too:

- A **secret** name (`token`, `jwt`, `secret`, `apiKey`, `credential`) reports only when the member is
  typed `string`, `number`, `unknown` or `any`, or has no type. `null` and `undefined` in a union do
  not change that. A secret name that ends in `Id`, `Ids`, `ID` or `_id` (`credentialId`,
  `apiKeyIds`) is the id of a record, not the secret, so it stays quiet.
- An **identity** name (`userId`, `userIds`, `currentUser...`, `sessionId`), and any pattern of your
  own, reports on every type that can carry the value, a named type or an object included
  (`currentUser: User`). A pattern of your own that matches a secret name, such as `^credentials$`,
  brings back the reports on its named and object types. A pattern spelled exactly like a default one
  (`credential`, `secret$`) keeps the built-in reading, so write yours differently.

```tsx bad reports=2
// identity / credential props
interface LoginFormProps {
  userId: string;
  resetToken: string;
}
```

```tsx good
// visual props (and a live password input is allowed)
interface LoginFormProps {
  label: string;
  password: string;
}
```

## What it does not flag

```tsx good
// none of these types is the value the name suggests
interface SettingsProps {
  useCredentialStore: boolean;
  onCredentialChange: (credential: string) => void;
  currentUserMenu?: React.ReactNode;
  credentialNotice: CredentialNoticeProps;
  // the id of a record, not the secret in it
  credentialId: number;
}
```

- A `.ts`, `.mts` or `.cts` file that takes nothing from a React package and names no `React.` or
  `JSX.` type. A React package is one with the word `react` or `preact` in its name, taken through
  `import`, `export ... from`, `import()` or `require`. Such a file cannot hold JSX and nothing ties
  it to React, so a `...Props` type there is the arguments of something else, such as a server query
  or a factory. A types file for components that imports nothing of React goes quiet too: name it
  `.tsx` to keep it checked. Some ways of taking React are not seen, and leave the whole `.ts` file
  quiet: an `npm:` specifier (`npm:react`), a URL with a version (`https://esm.sh/react@18`),
  `/// <reference types="react" />`, and `import()` with a comment before the name.
- A captcha result: `captchaToken`, `recaptchaToken`, `turnstileToken` and `hcaptchaToken`, in any
  case. The browser makes it to send it once, so it is not a stored credential. Any other `...Token`
  still reports.
- A member typed as a `boolean`, a function, a React node, element or component type (matched by
  name, such as `React.ReactNode`, `JSX.Element` or `ComponentType`), another `*Props` type, or an
  indexed access such as `LayoutProps['menu']`. A callback stays quiet even when it passes the value
  on (`onCredentialChange: (credential: string) => void`).
- A secret name ending in `Id`, `Ids`, `ID` or `_id`. Identity names (`userId`, `sessionId`) still
  report, and so does a record id that a `denyPropNames` pattern of your own matches.
- A secret name with any other type, such as `secret: ScanHit` or `credentials: Credential[]`. The
  rule reads one file, so it cannot see what a named type holds: a branded `AccessToken` type is
  missed too.
- A method signature, `onToken(value: string): void`.
- Members of interfaces and type aliases not named `*Props`.
- A live `password` prop: it is not on the default denylist.
- Names that match no `denyPropNames` pattern (`label`, `variant`).

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `denyPropNames` | `string[]` | `['^userId$', '^userIds$', '^currentUser', '^sessionId$', 'token$', 'jwt', 'secret$', 'apiKey', 'credential']` | Case-insensitive regex patterns for disallowed prop names. |

Your list replaces the default one, so repeat the defaults you want to keep. This keeps all of them
and adds two, which also reports `currentUsername` and `captchaToken`:

```js
'noctcore-react/props-must-be-visual': [
  'error',
  {
    denyPropNames: [
      '^userId$', '^userIds$', '^currentUser', '^sessionId$',
      'token$', 'jwt', 'secret$', 'apiKey', 'credential',
      '^currentUsern', '^captchaToken$',
    ],
  },
]
```

No pattern brings back a `.ts` file that takes nothing from React: it is not checked at all.

A malformed pattern raises an actionable config error naming the bad entry, rather than an opaque
`SyntaxError` that aborts the whole lint run.

```js
'noctcore-react/props-must-be-visual': ['error', { denyPropNames: ['^userId$', 'token', '^ssn$'] }]
```

## When not to use it

If your components legitimately accept identity props (e.g. a low-level primitive that genuinely
needs a `userId`), narrow `denyPropNames` or disable the rule for those files.
