import { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

export interface ExecutionContext {
  req: FastifyRequest;
  res: FastifyReply;
  route: string;
  method: string;
  args: Record<string, any>;
  metadata: Record<string, any>;
  plugins: Record<string, any>; 
}

export type InjectorArgsType<T extends Record<string, Injector>> = {
  [Property in keyof T]: T[Property];
};

export type InjectorTsType<T extends Record<string, Injector>> = {
  [Property in keyof T]: T[Property] extends Injector<infer U>
    ? U
    : any;
};

function isObject(x: any): boolean { return x !== null && typeof x === 'object' && !Array.isArray(x); }
function isArray(x: any): boolean { return Array.isArray(x); }
function isString(x: any): boolean { return typeof x === 'string'; }

export abstract class Injector<T = any> {
  abstract evaluate(context: ExecutionContext): T|Promise<T>;
  _mustuseT(a: T):T {return null as any}
}

export abstract class FluxusPlugin {
  abstract onBeforeRun(context: ExecutionContext): any;
  abstract onAfterRun(context: ExecutionContext): any;
}

type RequestBaseType= {}

export type FluxusServiceContext<T=RequestBaseType> = {
  _meta?: Record<string, any>,
  meta(name: string, value: any): FluxusServiceContext<T>,
  route(path: string): FluxusServiceContext<T>,
  methods(m: string| string[]): FluxusServiceContext<T>,
  args<G extends Record<string, z.ZodTypeAny>>(a: G): FluxusServiceContext<T & { [K in keyof G]: z.infer<G[K]> }>,
  injector<G extends Record<string, Injector>>(i: G): FluxusServiceContext<T & InjectorTsType<G>>,
  plugin(pluginInstance: FluxusPlugin): FluxusServiceContext<T>,
  returns<G extends z.ZodTypeAny>(r: G): FluxusServiceContext<T>,
  setup<G>(f:()=>G): FluxusServiceContext<T&G>,
  func(f: ((req: T)=>any)): FluxusServiceContext<T>,
  dispose(f: (req: T)=>any): FluxusServiceContext<T>,
}

export class FluxusServiceItem {
  constructor(private fluxusServiceContext: FluxusServiceContext) {

  }

  get meta(): Record<string, any> {
    return (this.fluxusServiceContext as any)._meta
  }

  get args(): Record<string, any> {
    return (this.fluxusServiceContext as any)._args
  }

  get injectors(): Record<string, Injector> {
    return (this.fluxusServiceContext as any)._injectors || {}
  }

  get plugins(): FluxusPlugin[] {
    return (this.fluxusServiceContext as any)._plugins || []
  }

  get returns(): any {
    return (this.fluxusServiceContext as any)._returns
  }

  get context(): FluxusServiceContext {
    return this.fluxusServiceContext
  }

  get setupFunc(): Function|null {
    return (this.fluxusServiceContext as any)._setup
  }

  get func(): Function|null {
    return (this.fluxusServiceContext as any)._func
  }

  get disposeFunc(): Function|null {
    return (this.fluxusServiceContext as any)._dispose
  }
}

export class FluxusError extends Error {
  statusCode: number
  respObject: any

  constructor(statusCode: number, respObject: any) {
    super(typeof respObject === 'string' ? respObject : respObject?.error || 'FluxusError')
    this.statusCode = statusCode
    this.respObject = respObject
  }
}

export class RequestValidationError extends FluxusError {
  constructor(message: string) {
    super(400, {
      success: false,
      error: message,
    })
  }
}

export function extractFluxusServiceContexts(services: any): FluxusServiceContext[] {
  const result: FluxusServiceContext[] = [];

  // 深度遍历函数
  function deepExtract(item: any) {
    // 如果是 fluxus_service，加入结果
    if (item && isObject(item) && (item as any).__flag === 'fluxus_service') {
      result.push(item as any);
      return;
    }

    // 优先处理数组
    if (isArray(item)) {
      for (const subItem of item) {
        deepExtract(subItem);
      }
      return;
    }

    // 处理对象
    if (isObject(item)) {
      for (const subItem of Object.values(item)) {
        deepExtract(subItem);
      }
    }
  }

  // 开始深度遍历
  deepExtract(services);

  return result;
}

export function fluxus_service(route: string, methods: string| string[]=['POST']): FluxusServiceContext{
  const obj = {
    __flag: 'fluxus_service',
    _meta: {
      methods: methods,
      route: route,
      plugIns: [],
      visible: true,
    },
    _args: {},
    _injectors: {},
    _plugins: [],
    _returns: z.object({}),
    _setup: null,
    _func: null,
    _dispose: null,
    meta(name: string ,value: any) {
      this._meta[name] = value
      return this
    },
    route(path: string) {
      this._meta.route = path
      return this
    },
    methods(m: string| string[]) {
      if(isString(m)){
        this._meta.methods = [m]
      }else{
        this._meta.methods = m
      }
      return this
    },
    args(a: any) {
      this._args = a;
      return this
    },
    injector(i: any) {
      this._injectors = {...this._injectors, ...i};
      return this
    },
    plugin(pluginInstance: FluxusPlugin) {
      if (!this._plugins) {
        this._plugins = [];
      }
      this._plugins.push(pluginInstance);
      return this
    },
    returns(r: any) {
      this._returns = r;
      return this
    },
    setup(f: any) {
      this._setup = f;
      return this
    },
    func(f: any) {
      this._func = f;
      return this
    },
    dispose(f: any) {
      this._dispose = f;
      return this
    },
  } as any
  return obj
}
