import mongoose, { Query, Schema } from "mongoose";
import { z } from "zod";
import { zodToMongoose } from "./zod_to_mongoose";
import { Db, ObjectId } from "mongodb";
export type ExtractName<T> =
  T extends `${infer U}Definition` ? U :
  T extends `${infer U}Schema` ? U :
  T;
export type ExtractModels<T> = {
  [prop in keyof T as ExtractName<prop>]: T[prop] extends z.ZodTypeAny ? z.infer<T[prop]> : any;
};



// 判断是否为普通对象（排除函数）
type IsObject<T> = T extends object
  ? T extends Function ? false : true
  : false

// 深度合并两个对象 (Qoder 去掉可选)
type MergeTwo<A, B> = {
  [K in keyof A | keyof B]-?:    // <-- -? 去掉 optional
  K extends keyof A
  ? K extends keyof B
  ? IsObject<A[K]> extends true
  ? IsObject<B[K]> extends true
  ? MergeTwo<NonNullable<A[K]>, NonNullable<B[K]>> // 🚀 去掉 undefined 再递归
  : NonNullable<A[K]> & NonNullable<B[K]>
  : NonNullable<A[K]> & NonNullable<B[K]>
  : NonNullable<A[K]>
  : K extends keyof B
  ? NonNullable<B[K]>
  : never
}

// 处理多个对象 (递归合并)
type MergeMany<T extends any[]> =
  T extends [infer Only] ? Only :
  T extends [infer First, ...infer Rest extends any[]]
  ? MergeTwo<First, MergeMany<Rest>>
  : {};



type DeepMerge<A, B> = {
  [K in keyof A | keyof B]:
  K extends keyof B
  ? K extends keyof A
  ? A[K] extends object
  ? B[K] extends object
  ? DeepMerge<A[K], B[K]>
  : B[K]
  : B[K]
  : B[K]
  : K extends keyof A
  ? A[K]
  : never;
};

type DecoratorArg<A, B> = {
  [K in keyof B]: K extends keyof A
  ? A[K] extends object
  ? B[K] extends object
  ? Partial<A[K]> & B[K] & ThisType<DeepMerge<A[K], B[K]>>
  : B[K]
  : B[K]
  : B[K]
}


export type KeyMap<T> = {
  [K in keyof T as ExtractName<K>]: K;
};

export type ReverseLookup<T, N extends keyof KeyMap<T>> = KeyMap<T>[N] & keyof T;

function lowerFirst(str: string) {
  if (!str) return str; // 空字符串安全处理
  return str.charAt(0).toLowerCase() + str.slice(1);
}

export type PageRequest = {
  pageIndex: number,
  pageSize: number
}

export type PageResult<T> = {
  total: number
  pages: number
  pageIndex: number
  result: T[]
}

async function queryPage<T>(
  query: Query<T[], T>,
  pageReq: PageRequest
): Promise<PageResult<T>> {
  const total = await query.clone().countDocuments()
  const result = await query.clone()
    .skip(pageReq.pageIndex * pageReq.pageSize)
    .limit(pageReq.pageSize)

  return {
    total,
    pages: Math.ceil(total / pageReq.pageSize),
    pageIndex: pageReq.pageIndex,
    result: result,
  }
}

export type DbContext<T, M = {}, G = {}> = ExtractMongoose<T, M, G> & {
  _mongooseConnection: mongoose.Connection;
  _definitions: Record<string, Record<string, any>>;
  _methods: M;
  _statics: G;
  objInstance<N extends keyof KeyMap<T>, U extends object>(
    collectionName: N, ctx: U & ThisType<any>
  ): { [K in N]: U };
  objStatic<N extends keyof KeyMap<T>, U extends object>(
    collectionName: N, ctx: U
  ): { [K in N]: U };
  combineMethods<U extends object[]>(...args: U): DbContext<T, MergeMany<U>, G>;
  combineStatics<U extends object[]>(...args: U): DbContext<T, M, MergeMany<U>>;
  tools: {
    // 旧版：按约定字段名（fromCollection -> xxxId, toCollection -> yyyId）
    idToMany<
      N extends keyof KeyMap<T>,
      N1 extends keyof KeyMap<T>,
      N2 extends keyof KeyMap<T>
    >(
      jointCollection: N2,
      fromCollection: N1,
      toCollection: N,
      fromId: string,
    ): Promise<{ query: Query<any[], any> }>; 
    // 新版：显式传连接表字段名
    idToMany<
      N extends keyof KeyMap<T>,
      N1 extends keyof KeyMap<T>,
      N2 extends keyof KeyMap<T>
    >(
      jointCollection: N2,
      fromCollection: N1,
      fromIdField: string,
      toCollection: N,
      toIdField: string,
      fromId: string,
    ): Promise<{ query: Query<any[], any> }>;

    // 旧版：按约定字段名
    idToIds<
      N extends keyof KeyMap<T>,
      N1 extends keyof KeyMap<T>,
      N2 extends keyof KeyMap<T>
    >(
      jointCollection: N2,
      fromCollection: N1,
      toCollection: N,
      fromId: string,
    ): Promise<string[]>;
    // 新版：显式传连接表字段名
    idToIds<
      N extends keyof KeyMap<T>,
      N1 extends keyof KeyMap<T>,
      N2 extends keyof KeyMap<T>
    >(
      jointCollection: N2,
      fromCollection: N1,
      fromIdField: string,
      toCollection: N,
      toIdField: string,
      fromId: string,
    ): Promise<string[]>;
    queryPage<B>(query: Query<B[], B>, pageReq: PageRequest): Promise<PageResult<B>>;
  }
};

export function dbInstance<T extends Record<string, any>, M = {}, G = {}>(
  mongodbUrl: string,
  module: T,
  methods: DecoratorArg<any, M> = ({} as any),
  statics: G = ({} as any)
): DbContext<T, M, G> {
  const con = mongoose.createConnection(mongodbUrl);
  const postfix = "Schema";
  const db: any = {
    _definitions: {},
    _methods: methods,
    _statics: statics,
    tools: {
      async idToMany(
        ...args: any[]
      ) {
        if (args.length === 4) {
          const [jointCollection, fromCollection, toCollection, fromId] = args
          const ids = await (dbProxy as any).tools.idToIds(jointCollection, fromCollection, toCollection, fromId)
          const collection = dbProxy[toCollection] as any
          const query = { _id: { $in: ids } }
          return { query: collection.find(query) }
        } else {
          const [jointCollection, fromCollection, fromIdField, toCollection, toIdField, fromId] = args
          const ids = await (dbProxy as any).tools.idToIds(jointCollection, fromCollection, fromIdField, toCollection, toIdField, fromId)
          const collection = dbProxy[toCollection] as any
          const query = { _id: { $in: ids } }
          return { query: collection.find(query) }
        }
      },
      async idToIds(
        ...args: any[]
      ): Promise<string[]> {
        let jointCollection: any, fromCollection: any, toCollection: any, fromId: string
        let fromIdField: any | undefined, toIdField: any | undefined
        if (args.length === 4) {
          [jointCollection, fromCollection, toCollection, fromId] = args
        } else {
          [jointCollection, fromCollection, fromIdField, toCollection, toIdField, fromId] = args
        }
        const fromKey = (fromIdField as any)?.toString?.() ?? (lowerFirst(fromCollection.toString())+"Id")
        const toKey = (toIdField as any)?.toString?.() ?? (lowerFirst(toCollection.toString())+"Id")
        const collection1 = dbProxy[jointCollection] as any
        const query1 = { [fromKey]: fromId }
        const r: any[] = await collection1.find(query1)
        const ids = r.map(x => x[toKey])
        return ids
      },
      queryPage
    }
  };
  const models: Array<{ name: string; schema: any; zod: z.ZodTypeAny }> = [];
  for (let definitionName in module) {
    if (definitionName.endsWith(postfix)) {
      const modelName = definitionName.substring(
        0,
        definitionName.length - postfix.length,
      );
      const zodSchema = module[definitionName] as z.ZodTypeAny;
      const shape = (zodSchema as any)._def?.shape?.() || {};
      const defMap: Record<string, any> = {};
      for (const k of Object.keys(shape)) defMap[k] = true;
      db._definitions[modelName] = defMap;
      models.push({ name: modelName, schema: zodSchema, zod: zodSchema });
    }
  }
  for (let model of models) {
    db[model.name] = con.model(
      model.name,
      new Schema(zodToMongoose(model.schema), {
        toJSON: { virtuals: false },
        toObject: { virtuals: true }
      }),
    );
  }

  // Apply initial instance methods
  for (let model of models) {
    if (db._methods[model.name]) {
      for (const key in db._methods[model.name]) {
        const value = db._methods[model.name][key]
        db[model.name].schema.methods[key] = value
      }
      // Recreate model to ensure methods are available
      try {
        con.deleteModel(model.name);
      } catch (e) {
        // Ignore if model doesn't exist
      }
      db[model.name] = con.model(model.name, db[model.name].schema);
    }
  }

  // Apply initial static methods
  for (let model of models) {
    if (db._statics[model.name]) {
      for (const key in db._statics[model.name]) {
        const value = db._statics[model.name][key]
        db[model.name].schema.statics[key] = value
      }
      // Recreate model to ensure statics are available
      try {
        con.deleteModel(model.name);
      } catch (e) {
        // Ignore if model doesn't exist
      }
      db[model.name] = con.model(model.name, db[model.name].schema);
    }
  }

  // Rebuild models with methods and statics (removed - redundant)

  // objInstance method - adds instance methods to specific model
  db.objInstance = function <N extends keyof KeyMap<T>, U extends object>(
    collectionName: N,
    ctx: U & ThisType<any>
  ) {
    const modelName = collectionName as string;

    // Add to _methods registry
    if (!db._methods[modelName]) {
      db._methods[modelName] = {};
    }
    Object.assign(db._methods[modelName], ctx);

    // Apply methods to schema
    if (db[modelName]) {
      for (const key in ctx) {
        const value = (ctx as any)[key];
        db[modelName].schema.methods[key] = value;
      }

      // Delete and recreate model to ensure methods are available
      try {
        con.deleteModel(modelName);
      } catch (e) {
        // Model might not exist yet, ignore error
      }
      db[modelName] = con.model(modelName, db[modelName].schema);
    }

    return { [collectionName]: ctx } as { [K in N]: U };
  };

  // objStatic method - adds static methods to specific model  
  db.objStatic = function <N extends keyof KeyMap<T>, U extends object>(
    collectionName: N,
    ctx: U
  ) {
    const modelName = collectionName as string;

    // Add to _statics registry
    if (!db._statics[modelName]) {
      db._statics[modelName] = {};
    }
    Object.assign(db._statics[modelName], ctx);

    // Apply statics to schema
    if (db[modelName]) {
      for (const key in ctx) {
        const value = (ctx as any)[key];
        db[modelName].schema.statics[key] = value;
      }

      // Delete and recreate model to ensure statics are available
      try {
        con.deleteModel(modelName);
      } catch (e) {
        // Model might not exist yet, ignore error
      }
      db[modelName] = con.model(modelName, db[modelName].schema);
    }

    return { [collectionName]: ctx } as { [K in N]: U };
  };

  // combineMethods - merges multiple method objects and returns new DbContext
  db.combineMethods = function <U extends object[]>(...args: U) {
    const mergedMethods = {} as any;

    // Deep merge all method objects
    for (const methodObj of args) {
      for (const modelName in methodObj) {
        if (!mergedMethods[modelName]) {
          mergedMethods[modelName] = {};
        }
        Object.assign(mergedMethods[modelName], (methodObj as any)[modelName]);
      }
    }

    // Merge with existing methods
    const newMethods = { ...db._methods };
    for (const modelName in mergedMethods) {
      if (!newMethods[modelName]) {
        newMethods[modelName] = {};
      }
      Object.assign(newMethods[modelName], mergedMethods[modelName]);
    }

    // Create new db instance with merged methods
    return dbInstance(mongodbUrl, module, newMethods, db._statics) as DbContext<T, MergeMany<U>, G>;
  };

  // combineStatics - merges multiple static objects and returns new DbContext
  db.combineStatics = function <U extends object[]>(...args: U) {
    const mergedStatics = {} as any;

    // Deep merge all static objects
    for (const staticObj of args) {
      Object.assign(mergedStatics, staticObj as any);
    }

    // Merge with existing statics
    const newStatics = { ...db._statics, ...mergedStatics };

    // Create new db instance with merged statics
    return dbInstance(mongodbUrl, module, db._methods, newStatics) as DbContext<T, M, MergeMany<U>>;
  };

  db._mongooseConnection = con;

  // Create proxy to handle static method calls
  const dbProxy = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);

      // If it's a model, wrap it in a proxy to handle static method calls
      if (value && typeof value === 'object' && (value as any).schema) {
        return new Proxy(value, {
          get(modelTarget, methodName, modelReceiver) {
            const modelValue = Reflect.get(modelTarget, methodName, modelReceiver);

            // If method exists on the model, return it
            if (modelValue !== undefined) {
              return modelValue;
            }

            // Check if it's a static method in our registry
            const modelName = (modelTarget as any).modelName;
            if (target._statics[modelName] && target._statics[modelName][methodName]) {
              const staticMethod = target._statics[modelName][methodName];
              // Bind the method to the model context
              return staticMethod.bind(modelTarget);
            }

            return modelValue;
          }
        });
      }

      return value;
    }
  });
  return dbProxy as unknown as DbContext<T, M, G>;
}
type ExtractType<T> = T extends z.ZodTypeAny ? z.infer<T> : any;
type WithId<T> = T & { _id: string };
type MongooseModel<Doc> = mongoose.Model<Doc>;
type ExtractMongoose<T, M, G> = {
  [N in keyof KeyMap<T>]:
    MongooseModel<WithId<ExtractType<T[ReverseLookup<T, N>]>>> &
    (G extends Record<string, any> ? (G[N] extends object ? G[N] : {}) : {})
};