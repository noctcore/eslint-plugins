---
'@noctcore/eslint-plugin-security': patch
---

`no-shell-interpolation` reads a NestJS request DTO field that `class-validator` restricts to literals as each literal it can hold, so `` `dig +short ${dto.domain} A` `` with `@IsIn(['a.example.com', 'b.example.com']) domain` under `@Body(new ValidationPipe())` is no longer reported. This removes a report, so every step is read from an allow-list and anything else keeps it:

- the value is `dto.field` or `field` from `const { field } = dto`, where `dto` is a plain parameter that is never written and whose every use reads a field by a fixed name or is destructured by a `const`;
- the parameter's type is a class declared in the file before the controller, with no superclass and no decorator, named nowhere else but in types, that declares the field once with `@IsIn([...])` holding only string literals and no options, next to nothing but `@IsString()`, `@IsNotEmpty()` or `@IsDefined()` without arguments (`@ValidateIf`, `@IsOptional`, `each` and `groups` keep the report);
- its only decorator is `@Body`, `@Query` or `@Param` whose arguments are all `new ValidationPipe(...)`, every `@UsePipes` on the method and the class holds only `ValidationPipe` or `new ValidationPipe(...)`, and at least one pipe is in place;
- each pipe has no options, or only literal `whitelist`, `forbidNonWhitelisted`, `transform`, `disableErrorMessages`, `errorHttpStatusCode`, `stopAtFirstError`, `dismissDefaultMessages` or `enableDebugMessages` (`groups`, `skipMissingProperties`, `expectedType` and any other option keep the report);
- the method has exactly one route decorator and otherwise only `@HttpCode`, `@Header`, `@Version`, `@UseGuards` or `@UsePipes`, in a class declaration with one `@Controller` and otherwise only `@UseGuards` or `@UsePipes` (`@OnEvent`, `@Cron` or any other decorator keeps the report: it may have the method called without the pipes);
- nothing else in the file names the method, reads a member by a runtime name on any object (`c[k]`), uses `this` other than to read a member by a fixed name, or uses the controller class other than in the `controllers: [...]` of a `@Module({...})` decorator from `@nestjs/common` (`new`, `extends`, a type, an alias and any other object with a `controllers` key keep the report), and the handler does not mention `arguments`;
- every other parameter of the handler takes one named value of the request by a key that is not empty (`@Param('id')`, `@Query('page')`, `@Body('note')`, `@Headers('x')`). Without `transform` the pipe returns the request's own object, so `@Req()` or a second `@Body()` would be another name for the checked object;
- every decorator and `ValidationPipe` is bound by an import of `class-validator` or `@nestjs/common`.

The literals are read as text: after `@IsIn(['sudo', 'ls'])` the next value is a program. The rule cannot see a pipe registered with `app.useGlobalPipes` that changes the value after the validation, a caller of the handler in another file, or a build without `emitDecoratorMetadata`.
