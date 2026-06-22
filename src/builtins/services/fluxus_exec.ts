/**
 * fluxusExec 服务
 *
 * 服务端执行预注册的函数代码:
 * 1. 启动时加载 fluxus_exec_registry 目录
 * 2. 接受 functionId 调用，从注册表查找并执行
 * 3. 在 VM 沙箱中执行代码
 */

import { z } from "zod"
import { FluxusError, fluxus_service } from "../../core/fluxus_services"
import { ServerToolsInjector } from "../injectors"
import { ContextInjector } from "./context_injector"
import {
  FluxusRegistryManager,
} from "./fluxus_registry_manager"
import { isDevMode } from "../../utils/runtime_mode"

export { createFluxusExecContextValue } from "./context_injector"

function sendFluxusError(req: any, err: FluxusError) {
  return req._toolkit.sendJson(err.respObject, err.statusCode)
}

/**
 * 构建服务
 */
export function buildFluxusExecService(
  importContext: any,
  registryManager: FluxusRegistryManager
) {
  return fluxus_service("/fluxus_exec")
    .injector({ _toolkit: new ServerToolsInjector(), _contextValue: new ContextInjector(importContext) })
    .args({
      functionId: z.string().min(1),
      vars: z.record(z.any()).optional().default({}),
    })
    .returns(z.any())
    .func(async (req) => {
      try {
        let funcDef = registryManager.getExec(req.functionId)
        if (!funcDef && isDevMode()) {
          registryManager.reload()
          funcDef = registryManager.getExec(req.functionId)
        }
        if (!funcDef) {
          return req._toolkit.sendJson({
            error: "FUNCTION_NOT_REGISTERED",
            message: `Function '${req.functionId}' is not registered.`,
          }, 400)
        }

        const executeArgs = Array.isArray((req.vars as any).__args)
          ? (req.vars as any).__args
          : []
        const capturedVars = { ...req.vars }
        delete (capturedVars as any).__args

        const missingVars = funcDef.capturedVars.filter(v => !(v in capturedVars))
        if (missingVars.length > 0) {
          return req._toolkit.sendJson({
            error: "MISSING_CAPTURED_VARS",
            message: `Missing captured variables: ${missingVars.join(", ")}`,
          }, 400)
        }

        try {
          const result = await registryManager.execute(
            req.functionId,
            capturedVars,
            {
              ...req._contextValue,
              __fluxusConstants: registryManager.getConstants(),
            },
            executeArgs
          )

          return result
        } catch (err: any) {
          if (err instanceof FluxusError) {
            return sendFluxusError(req, err)
          }
          console.error(`[fluxusExec] Registry execution error:`, err)
          return req._toolkit.sendJson({
            error: err.message || "Unknown error",
          }, 500)
        }
      } catch (err: any) {
        if (err instanceof FluxusError) {
          return sendFluxusError(req, err)
        }
        console.error(`[fluxusExec] Execution error:`, err)
        return req._toolkit.sendJson({
          error: err.message || "Unknown error",
        }, 500)
      }
    })
}
