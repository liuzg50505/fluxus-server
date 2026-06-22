import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { ExecutionContext, RequestValidationError, FluxusError, FluxusServiceContext, FluxusServiceItem, extractFluxusServiceContexts } from "../core/fluxus_services";
import { z } from "zod";
import fastifyMultipart from "@fastify/multipart";
import { isDevMode } from "../utils/runtime_mode";
import type { FluxusServerOptions } from "../types/fluxus_init_options";

const DEFAULT_MULTIPART_LIMITS = {
  fieldNameSize: 100,
  fieldSize: 100,
  fields: 10,
  fileSize: 15 * 1024 * 1024,
  files: 5,
  headerPairs: 2000,
}

const DEFAULT_CORS_HEADERS = {
  allowOrigin: '*',
  allowMethods: 'GET,POST,PUT,DELETE,OPTIONS',
  allowHeaders: 'Content-Type,Authorization',
  exposeHeaders: 'Content-Disposition',
}

async function fastifyFormDataToRequestMap(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
): Promise<Record<string, any>> {
  const reqMap = {} as any;

  function parseMultipartFieldValue(fieldValue: any) {
    if (typeof fieldValue !== "string") {
      return fieldValue;
    }

    const trimmed = fieldValue.trim();
    if (!trimmed) {
      return fieldValue;
    }

    const firstChar = trimmed[0];
    const isJsonLike =
      firstChar === "{" ||
      firstChar === "[" ||
      trimmed === "true" ||
      trimmed === "false" ||
      trimmed === "null" ||
      trimmed.startsWith('"') ||
      trimmed.startsWith("'");

    if (!isJsonLike) {
      return fieldValue;
    }

    try {
      return JSON.parse(trimmed);
    } catch {
      return fieldValue;
    }
  }


  // Process multipart form data
  const files = await req.saveRequestFiles();
  if (files.length > 0) {
    const file = files[0];

    // Process all fields first
    if (file.fields) {
      for (const [fieldName, fieldObject] of Object.entries(file.fields)) {
        const fieldValue = (fieldObject as any).value || fieldObject;
        reqMap[fieldName] = parseMultipartFieldValue(fieldValue);
      }
    }

    // 文件由上层工具按需读取（如 ServerTools.uploadFile），此处不自动注入 file 对象
  }

  // Try to get fields from body as fallback
  const body = req.body as any;
  if (body && typeof body === 'object') {
    for (const [key, value] of Object.entries(body)) {
      if (key !== 'file' && !(key in reqMap)) {
        reqMap[key] = value;
      }
    }
  }

  // 默认值与类型转换在统一 Zod 校验阶段完成

  return reqMap;
}

function fastifyRequestBodyToRequestMap(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
): Record<string, any> {
  let body: any = req.body as any;
  if (body == null) {
    body = {};
  }
  const reqMap: any = {};

  // 按原样收集 body 字段；具体转换与默认值应用由 Zod 统一处理
  for (const [k, v] of Object.entries(body)) {
    reqMap[k] = v;
  }
  return reqMap;
}

function fastifyRequestParamsToRequestMap(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
): Record<string, any> {
  const reqMap: Record<string, any> = {};
  const params = req.query as any;

  for (const [k, v] of Object.entries(params || {})) {
    reqMap[k] = v;
  }

  return reqMap;
}

function fastifyRequestBodyValidate(
  fluxusServiceContext: FluxusServiceContext,
  reqMap: any,
) {
  const item = new FluxusServiceItem(fluxusServiceContext);
  const schema = z.object(item.args as any);
  const parsed = schema.safeParse(reqMap);
  if (!parsed.success) {
    const err = parsed.error?.errors?.map(e => `${e.path.join('.')}: ${e.message}`).join('; ');
    throw new RequestValidationError(`Args validation error: ${err || 'invalid arguments'}`);
  }
  // 将解析后的值（包含默认值与转换）覆盖到 reqMap
  Object.assign(reqMap, parsed.data);
}

async function buildRequestMap(fluxusServiceContext: FluxusServiceContext, req: FastifyRequest): Promise<Record<string, any>> {
  const ctx = fluxusServiceContext as any
  if (ctx._meta.methods.includes("GET")) {
    return fastifyRequestParamsToRequestMap(fluxusServiceContext, req);
  }

  const contentTypeHeader = req.headers["content-type"];
  const contentType = contentTypeHeader ? contentTypeHeader.toLowerCase() : "";

  if (contentType.startsWith("multipart/form-data")) {
    return await fastifyFormDataToRequestMap(fluxusServiceContext, req);
  }

  return fastifyRequestBodyToRequestMap(fluxusServiceContext, req);
}

async function executePlugins(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
  res: FastifyReply,
  reqMap: Record<string, any>,
  method: 'before' | 'after'
) {
  const item = new FluxusServiceItem(fluxusServiceContext);
  const pluginInstances = item.plugins;

  const context: ExecutionContext = {
    req,
    res,
    route: item.meta.route,
    method: req.method,
    args: reqMap,
    metadata: item.meta,
    plugins: item.plugins
  };

  for (const pluginInstance of pluginInstances) {
    if (pluginInstance) {
      if (method == 'before') {
        await pluginInstance.onBeforeRun(context)
      } else if (method == 'after') {
        await pluginInstance.onAfterRun(context)
      }
    }
  }

}

async function handleInjectors(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
  res: FastifyReply,
  reqMap: Record<string, any>
) {
  const item = new FluxusServiceItem(fluxusServiceContext);
  const injectors = item.injectors;

  const context: ExecutionContext = {
    req,
    res,
    route: item.meta.route,
    method: req.method,
    args: reqMap,
    metadata: item.meta,
    plugins: item.plugins
  };

  for (const [injectorName, injectorInstance] of Object.entries(injectors)) {
    reqMap[injectorName] = await injectorInstance.evaluate(context);
  }
}

async function executefluxusService(
  fluxusServiceContext: FluxusServiceContext,
  req: FastifyRequest,
  res: FastifyReply
): Promise<any> {
  const item = new FluxusServiceItem(fluxusServiceContext);
  let reqMap = {}
  try {
    // 1. 构建请求参数
    reqMap = await buildRequestMap(fluxusServiceContext, req);
    // 2. 验证请求
    fastifyRequestBodyValidate(fluxusServiceContext, reqMap)
    // 3. 执行插件
    await executePlugins(fluxusServiceContext, req, res, reqMap, 'before');
    // 4. 处理注入器
    await handleInjectors(fluxusServiceContext, req, res, reqMap);

    // 5. 执行 setup 函数（如果存在）
    if (item.setupFunc) {
      const setupResult = await item.setupFunc();
      if (setupResult) {
        reqMap = { ...reqMap, ...setupResult };
      }
    }

    // 6. 执行主函数
    if (item.func) {
      const result = await item.func(reqMap);
      return result;
    }

    throw new Error('Function not defined');
  } finally {
    await executePlugins(fluxusServiceContext, req, res, reqMap, 'after');
    // 7. 执行 dispose 函数（如果存在）
    if (item.disposeFunc) {
      await item.disposeFunc();
    }
  }
}

export function configFastifyServer(
  server: FastifyInstance,
  services: any = {},
  schemas: Record<string, any> = {},
  options: FluxusServerOptions = {}
) {
  const fluxusServiceContexts = extractFluxusServiceContexts(services);
  const multipartLimits = {
    ...DEFAULT_MULTIPART_LIMITS,
    ...(options.multipartLimits || {}),
  }
  const corsHeaders = {
    ...DEFAULT_CORS_HEADERS,
    ...(options.cors || {}),
  }
  
  // 输出所有服务的路径
  console.log("📋 Registered Fluxus Services:");
  for (const ctx of fluxusServiceContexts) {
    const route = (ctx as any)._meta?.route || "unknown";
    const methods = (ctx as any)._meta?.methods || [];
    console.log(`   - [${Array.isArray(methods) ? methods.join(", ") : methods}] ${route}`);
  }
  
  server.register(fastifyMultipart, {
    limits: multipartLimits,
  });

  // 手动设置 CORS 响应头
  server.addHook('onRequest', (req, res, done) => {
    res.header('Access-Control-Allow-Origin', corsHeaders.allowOrigin);
    res.header('Access-Control-Allow-Methods', corsHeaders.allowMethods);
    res.header('Access-Control-Allow-Headers', corsHeaders.allowHeaders);
    res.header('Access-Control-Expose-Headers', corsHeaders.exposeHeaders);

    if (req.method === 'OPTIONS') {
      res.send();
      return;
    }
    done();
  });

  server.addContentTypeParser(
    "application/xml",
    {parseAs: "string"},
    function (req, body, done) {
      done(null, body);
    },
  );

  server.addContentTypeParser(
    "text/xml",
    {parseAs: "string"},
    function (req, body, done) {
      done(null, body);
    },
  );

  for (const func of fluxusServiceContexts) {
    const item = new FluxusServiceItem(func);
    server.route({
      method: item.meta.methods,
      url: item.meta.route,
      handler: async (req, res) => {
        return await executefluxusService(func, req, res);
      }
    });
  }

  server.setErrorHandler((error, req, res) => {
    if (res.sent) {
      return;
    }

    if (error instanceof FluxusError) {
      res.status(error.statusCode || 500).send(error.respObject);
    } else {
      const statusCode = typeof (error as any).statusCode === "number"
        ? (error as any).statusCode
        : 500;
      res.status(statusCode).send({
        success: false,
        error: statusCode >= 500 ? error.stack?.toString() : error.message,
      });
    }
  });

  if (isDevMode()) {
    // 添加内置的 /fluxusapi 端点 - 生成 TypeScript 类型和 JSON 元数据
    server.post('/fluxusapi', async (request, reply) => {
      try {
        const body = request.body as { apis?: string[] };
        
        // 获取所有服务或指定的服务
        const allContexts = fluxusServiceContexts;
        const visibleContexts = allContexts.filter((ctx: any) => ctx?._meta?.visible !== false);
        const targetContexts = body.apis 
          ? visibleContexts.filter((ctx: any) => body.apis!.includes(ctx._meta.route))
          : visibleContexts;
        
        // 生成 TypeScript 代码（包含类型定义和 API 列表）
        const stubGeneratorPath = require.resolve("../utils/stub_generator");
        delete require.cache[stubGeneratorPath];
        const { generateFluxusTypes, generateFluxusMetadata, generateFluxusModels } = require(stubGeneratorPath);
        const typescriptContent = generateFluxusTypes(targetContexts);
        const metadata = generateFluxusMetadata(targetContexts);
        
        // 使用初始化时传入的 schemas 生成 models
        const modelsContent = generateFluxusModels(schemas || {});
        
        // 组合完整的 TypeScript 内容
        const fullContent = `// Auto-generated by Fluxus Framework
// Do not modify this file manually

// Models
${modelsContent}

// API Types and Services
${typescriptContent}
`;
        
        return {
          success: true,
          content: fullContent,
          info: {
            apiCount: targetContexts.length,
            modelCount: Object.keys(schemas || {}).length,
            apiList: metadata.apiList,
            models: Object.keys(schemas || {}),
            generatedAt: new Date().toISOString(),
          },
        };
      } catch (error: any) {
        return {
          success: false,
          error: error.message || "Failed to generate API stubs",
        };
      }
    });
  }

}
