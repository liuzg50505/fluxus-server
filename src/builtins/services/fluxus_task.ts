/**
 * fluxusTask 服务
 *
 * 这个服务只负责把 task 请求入队，不负责执行。
 */

import { z } from "zod"
import { fluxus_service } from "../../core/fluxus_services"
import { randomUUID } from "node:crypto"

export interface FluxusTaskQueueItem {
  taskInstanceId: string
  functionId: string
  vars: Record<string, any>
  createdAt: number
  status?: "pending" | "processing" | "completed" | "failed"
}

export function buildFluxusTaskService(
  queue: {
    push(input: FluxusTaskQueueItem): Promise<void>
  }
) {
  return fluxus_service("/fluxus_task")
    .args({
      functionId: z.string().min(1),
      vars: z.record(z.any()).optional().default({}),
    })
    .returns(
      z.object({
        taskInstanceId: z.string(),
      })
    )
    .func(async (req) => {
      const taskInstanceId = randomUUID()
      await queue.push({
        taskInstanceId: taskInstanceId,
        functionId: req.functionId,
        vars: req.vars,
        createdAt: new Date().getTime()
      })
      
      return {
        taskInstanceId: taskInstanceId,
      }
    })
}
