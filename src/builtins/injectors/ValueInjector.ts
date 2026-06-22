import { ExecutionContext, Injector } from "../../core/fluxus_services";

export class ValueInjector<T> extends Injector<T> {
  constructor(private value: T) {
    super();
  }

  evaluate(_context: ExecutionContext): T {
    return this.value;
  }
}