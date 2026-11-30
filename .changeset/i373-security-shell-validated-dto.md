---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` reads a NestJS request DTO field that `class-validator` restricts to literals as each literal it can hold, so `` `dig +short ${dto.domain} A` `` with `@IsIn(['a.example.com', 'b.example.com']) domain` under `@Body(new ValidationPipe())` is no longer reported. This removes a report, so every step is read from an allow-list and anything else keeps it:

- the value is `dto.field` or `field` from `const { field } = dto`, where `dto` is a plain parameter that is never written and whose every use reads a field by a fixed name or is destructured by a `const`;
- the parameter's type is a class declared in the file, with no superclass and never reassigned, that declares the field once with `@IsIn([...])` holding only string literals and no options, next to nothing but `@IsString()`, `@IsNotEmpty()` or `@IsDefined()` without arguments (`@ValidateIf`, `@IsOptional`, `each` and `groups` keep the report);
- its only decorator is `@Body`, `@Query` or `@Param` whose arguments are all `new ValidationPipe(...)`, every `@UsePipes` on the method and the class holds only `ValidationPipe` or `new ValidationPipe(...)`, and at least one pipe is in place;
- each pipe has no options, or only literal `whitelist`, `forbidNonWhitelisted`, `transform`, `disableErrorMessages`, `errorHttpStatusCode`, `stopAtFirstError`, `dismissDefaultMessages` or `enableDebugMessages` (`groups`, `skipMissingProperties`, `expectedType` and any other option keep the report);
- the method has a route decorator in a class with `@Controller`, and nothing else in the file names it or uses `this` other than to read a member by a fixed name;
- every decorator and `ValidationPipe` is bound by an import of `class-validator` or `@nestjs/common`.

The literals are read as text: after `@IsIn(['sudo', 'ls'])` the next value is a program. The rule cannot see a pipe registered with `app.useGlobalPipes` that changes the value after the validation, a caller of the handler in another file, or a build without `emitDecoratorMetadata`.
