import { ZodTypeAny } from "zod"

export function getZodTypeName(schema: ZodTypeAny): string {
  const typeName = (schema as any)?._def?.typeName
  if (typeof typeName === "string" && typeName) {
    return typeName
  }

  const constructorName = schema?.constructor?.name
  if (typeof constructorName === "string" && constructorName) {
    return constructorName
  }

  return "unknown"
}

export function unwrapZodEffects(schema: ZodTypeAny): ZodTypeAny {
  let cur: ZodTypeAny = schema

  while (getZodTypeName(cur) === "ZodEffects") {
    const next = (cur as any)?._def?.schema
    if (!next) {
      break
    }
    cur = next
  }

  return cur
}

