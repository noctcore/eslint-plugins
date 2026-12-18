export function Mutation(_options?: unknown): MethodDecorator {
  return () => undefined;
}

export function Query(_options?: unknown): MethodDecorator {
  return () => undefined;
}

export function Processor(_queue?: string): ClassDecorator {
  return () => undefined;
}
