# `compose-service-hardening`

> Every service in the configured compose files sets `no-new-privileges` and drops every
> capability, adding back only an explicit `cap_add` list.

<!-- begin generated rule header -->
Runs under `@noctcore/harness`, not ESLint · Factory `createComposeServiceHardeningRule` from `@noctcore/lint-meta-rules` · Category `config` · Fails CI by default: yes
<!-- end generated rule header -->

## Why

A container keeps a default set of Linux capabilities (`CHOWN`, `NET_RAW`, `SETUID` and more) and may
gain privileges through a setuid binary in its image. Neither is needed by most services, and both
are what an attacker inside the container reaches for first. Two keys close them:

```yaml
# bad: the defaults
services:
  api:
    image: ghcr.io/example/api:1.4.0
```

```yaml
# good
services:
  api:
    image: ghcr.io/example/api:1.4.0
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
```

A service that needs a capability names it back with `cap_add`, so the one it needs is a line a
reviewer reads instead of a default nobody chose.

### Opt-in

The rule is in `RULE_FACTORIES` and in `OPT_IN_RULE_IDS`, so a bare `createAllRules()` skips it and
adding it gives no existing caller a new violation. Code that iterates `RULE_FACTORIES` or `RULE_IDS`
itself does build it, at `ciCritical: true`: filter out `OPT_IN_RULE_IDS` there if you do not want it.
Enable it by naming it in `optIn`, or by calling its factory:

```ts prose
import { createAllRules, createComposeServiceHardeningRule } from '@noctcore/lint-meta-rules';

const everything = createAllRules({ optIn: ['compose-service-hardening'] });
const justThisOne = createComposeServiceHardeningRule({
  composeGlobs: ['docker-compose.prod.yml', 'docker-compose.staging.yml'],
});
```

## What it flags

One message per service and problem, naming the file, the service and the line of its key:

- no `security_opt` entry `no-new-privileges` (also written `no-new-privileges:true` or `=true`);
- no `cap_drop` entry `ALL` (any case);
- with `allowedCapabilities` set, a `cap_add` entry it does not list (a `CAP_` prefix and case are
  ignored);
- with `requireReadOnly`, no `read_only: true`;
- with `forbidPrivileged`, `privileged: true`;
- with `forbidHostNamespaces`, any of `network_mode`, `pid`, `ipc`, `uts`, `userns_mode` or `cgroup`
  set to `host`;
- an exemption with an empty reason, one that is no longer needed (the service meets the check, or
  is gone), and exemptions for a file the rule does not check.

It **fails closed**: a compose file that does not parse is reported, and so is a service that is not
a mapping. A service that uses `extends` and does not itself meet a check is reported once, since the
keys it would inherit are not followed.

## What it does not flag

- An explicit `cap_add` list, when `allowedCapabilities` is not set.
- A read-only root, privileged mode and host namespaces, until their switch is on.
- Anchors and merge keys: the file is parsed as YAML, so a service built from `<<: *hardening` is
  judged by the keys it ends up with. Keys in a comment are not keys.
- Files outside `composeGlobs`, and paths with a `skipDirs` segment. By default that is every compose
  file `service-image-digest-pin` finds, a local development stack included: narrow `composeGlobs` to
  the files you deploy.
- Other ways out of a container (the Docker socket in `volumes`, an unconfined seccomp or AppArmor
  profile, ports published on every interface), and override files that merge into a listed one.

## Options

```ts
createComposeServiceHardeningRule(options?: ComposeServiceHardeningOptions): IMetaRule
```

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `composeGlobs` | `string[]` | `compose` / `docker-compose` with optional `.x` / `-x` infix, `.yml` / `.yaml`, at any depth including dot-directories | Compose files to check. |
| `skipDirs` | `string[]` | `['node_modules', '.git', 'dist', '.turbo', 'coverage']` | A compose path with any of these segments is skipped. |
| `allowedCapabilities` | `string[]` | none (any `cap_add` allowed) | The capabilities a `cap_add` list may name. |
| `requireReadOnly` | `boolean` | `false` | Also require `read_only: true`. |
| `forbidPrivileged` | `boolean` | `false` | Also refuse `privileged: true`. |
| `forbidHostNamespaces` | `boolean` | `false` | Also refuse a namespace key set to `host`. |
| `exemptions` | `Record<file, Record<service, Partial<Record<check, string>>>>` | `{}` | The reason a service may skip a check: `noNewPrivileges`, `capDropAll`, `readOnly`, `privileged` or `hostNamespaces`. |
| `ciCritical` | `boolean` | `true` | Whether a violation fails CI. |

### Worked example: the deployed files, held to the strict set

```ts
createComposeServiceHardeningRule({
  composeGlobs: ['docker-compose.prod.yml', 'docker-compose.beta.yml'],
  allowedCapabilities: ['NET_BIND_SERVICE'],
  requireReadOnly: true,
  forbidPrivileged: true,
  forbidHostNamespaces: true,
  exemptions: {
    'docker-compose.prod.yml': {
      db: { readOnly: 'the database image writes its socket and pid file under /var/run at start' },
    },
  },
});
```

## When not to use it

A repository whose compose files only describe a local development stack, and never what is
deployed, gains little: point `composeGlobs` at the deployed files or leave the rule off.

## Related

- [`service-image-digest-pin`](./service-image-digest-pin.md) reads the same compose files and pins
  their images by digest.
