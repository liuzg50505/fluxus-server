import { ExecutionContext, Injector } from "../../core/fluxus_services"

export abstract class FluxusExecContextInjector extends Injector<any> {
  abstract createContextInjector(context: ExecutionContext): any
}

export function createFluxusExecContextValue(fn: (context: ExecutionContext) => any) {
  return new (class extends FluxusExecContextInjector {
    createContextInjector(context: ExecutionContext) {
      return fn(context)
    }

    evaluate(context: ExecutionContext) {
      return this.createContextInjector(context)
    }
  })()
}

export class ContextInjector extends Injector<any> {
  private importContext: any

  constructor(importContext: any) {
    super()
    this.importContext = importContext
  }

  private deepProcessValue(value: any, context: ExecutionContext, seen = new WeakMap()): any {
    if (value instanceof FluxusExecContextInjector) {
      return value.createContextInjector(context)
    }

    if (value === null || typeof value !== "object") {
      return value
    }

    if (seen.has(value)) {
      return value
    }

    seen.set(value, true)

    if (Array.isArray(value)) {
      return value.map(item => this.deepProcessValue(item, context, seen))
    }

    const result: any = {}
    for (const key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        result[key] = this.deepProcessValue(value[key], context, seen)
      }
    }
    return result
  }

  evaluate(context: ExecutionContext) {
    return this.deepProcessValue(this.importContext, context)
  }
}
