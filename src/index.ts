import { FastifyInstance } from "fastify";
import { configFastifyServer } from "./fastify/fluxus_fastify";
import { dbInstance, DbContext } from "./database/fluxus_mongoose";
import { JWTToolkit } from "./utils/jwt";
import { GridFSManager } from "./database/gridfs_manager";
import type { FluxusServerOptions } from "./types/fluxus_init_options";

export interface FluxusInitOptions<T = any> {
  schemas?: T;
  mongodburl?: string;
  jwtToken?: string;
  server?: FluxusServerOptions;
}

// 非泛型的上下文（向后兼容）
export interface FluxusContext {
  db?: any;
  jwt?: JWTToolkit;
  gridfs?: GridFSManager;
  config: FluxusInitOptions<any>;
  registerServices(services: any): void;
  registerService(service: any, visible?: boolean): void;
}

// 泛型的构建器上下文
export interface FluxusBuilderContext<T = any> {
  getDb(): DbContext<T>;
  getJwt(): JWTToolkit | undefined;
  getGridFS(): GridFSManager | undefined;
  config: FluxusInitOptions<T>;
  registerServices(services: any): void;
  registerService(service: any, visible?: boolean): void;
  useFastify(fastifyInstance: FastifyInstance): void;
}

/**
 * 初始化 Fluxus 框架（泛型版本，推荐使用）
 * @param options 配置选项
 * @returns Fluxus 构建器上下文对象
 */
export function initFluxus<T = any>(
  options: FluxusInitOptions<T> = {}
): FluxusBuilderContext<T> {
  const { schemas = {}, mongodburl = "", jwtToken = "" } = options;
  const schemaDefinitions = schemas as Record<string, any>;
  const serverOptions = options.server;
  let isFastifyBound = false;
  const pendingServices: any[] = [];
  let dbInstanceValue: DbContext<T> | undefined;
  let jwtInstanceValue: JWTToolkit | undefined;
  let gridfsInstanceValue: GridFSManager | undefined;

  return {
    config: options,
    getDb() {
      if (!mongodburl || Object.keys(schemaDefinitions).length === 0) {
        throw new Error("Database not initialized. Please provide mongodburl and schemas.");
      }
      if (!dbInstanceValue) {
        dbInstanceValue = dbInstance(mongodburl, schemaDefinitions) as DbContext<T>;
      }
      return dbInstanceValue;
    },
    getJwt() {
      if (!jwtToken) {
        return undefined;
      }
      if (!jwtInstanceValue) {
        jwtInstanceValue = new JWTToolkit(jwtToken);
      }
      return jwtInstanceValue;
    },
    getGridFS() {
      if (!mongodburl) {
        throw new Error("GridFS not initialized. Please provide mongodburl.");
      }
      if (!gridfsInstanceValue) {
        gridfsInstanceValue = new GridFSManager();
        gridfsInstanceValue.connectMongodb(mongodburl);
      }
      return gridfsInstanceValue;
    },
    registerServices(services: any) {
      pendingServices.push(services);
    },
    registerService(service: any, visible: boolean = true) {
      if (service && typeof service === "object" && "_meta" in service) {
        (service as any)._meta = {
          ...(service as any)._meta,
          visible,
        };
      }

      pendingServices.push({
        default: {
          services: service,
        },
      });
    },
    useFastify(instance: FastifyInstance) {
      if (isFastifyBound) {
        throw new Error("Fluxus has already been bound to Fastify. useFastify() can only be called once.");
      }
      isFastifyBound = true;

      configFastifyServer(
        instance,
        pendingServices,
        schemaDefinitions,
        serverOptions
      );
    },
  };
}

// 导出核心类型和函数
export * from "./core/fluxus_services";
export * from "./database/fluxus_mongoose";
export * from "./database/gridfs_manager";
export * from "./utils/jwt";
export * from "./builtins";
export type {
  FluxusCorsOptions,
  FluxusMultipartLimitsOptions,
  FluxusServerOptions,
} from "./types/fluxus_init_options";
