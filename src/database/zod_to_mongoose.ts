import { ZodTypeAny } from "zod";
import { getZodTypeName, unwrapZodEffects } from "../utils/zod_type_utils";

type MongooseSchema = any;

function unwrap(schema: ZodTypeAny): ZodTypeAny {
  return unwrapZodEffects(schema);
}

function applyDefaultValue(definition: any, schema: any) {
  if (definition == null) {
    return definition;
  }

  const defaultFactory = schema?._def?.defaultValue;
  if (typeof defaultFactory !== "function") {
    return definition;
  }

  if (typeof definition !== "object") {
    return definition;
  }

  if (!("type" in definition)) {
    return definition;
  }

  return {
    ...definition,
    default: () => defaultFactory(),
  };
}

export function zodToMongoose(schema: ZodTypeAny): MongooseSchema {
  const s = unwrap(schema);
  const typeName = getZodTypeName(s);

  if (typeName === "ZodDefault") {
    const inner: ZodTypeAny = (s as any)._def.innerType;
    return applyDefaultValue(zodToMongoose(inner), s);
  }

  if (typeName === "ZodObject") {
    const shapeDef = (s as any)._def.shape;
    const shape: Record<string, ZodTypeAny> = typeof shapeDef === "function"
      ? shapeDef()
      : shapeDef || {};

    const result: any = {};
    for (const key of Object.keys(shape)) {
      result[key] = zodToMongoose(shape[key]);
    }
    return result;
  }

  if (typeName === "ZodArray") {
    const inner = (s as any).element;
    return [zodToMongoose(inner)];
  }

  if (typeName === "ZodString") {
    const def: any = { type: String };
    const checks = (s as any)._def.checks || [];
    for (const c of checks) {
      if (c.kind === "min") def.minlength = c.value;
      if (c.kind === "max") def.maxlength = c.value;
      if (c.kind === "regex") def.match = c.regex;
    }
    return def;
  }

  if (typeName === "ZodNumber") {
    const def: any = { type: Number };
    const checks = (s as any)._def.checks || [];
    for (const c of checks) {
      if (c.kind === "min") def.min = c.value;
      if (c.kind === "max") def.max = c.value;
    }
    return def;
  }

  if (typeName === "ZodBoolean") {
    return { type: Boolean };
  }

  if (typeName === "ZodDate") {
    return { type: Date };
  }

  if (typeName === "ZodEnum") {
    return { type: String, enum: (s as any).options };
  }

  if (typeName === "ZodOptional") {
    const inner: ZodTypeAny = (s as any)._def.innerType;
    return zodToMongoose(inner);
  }

  if (typeName === "ZodNullable") {
    const inner: ZodTypeAny = (s as any)._def.innerType;
    return zodToMongoose(inner);
  }

  if (typeName === "ZodLiteral") {
    const value = (s as any)._def.value;
    if (typeof value === "string") {
      return { type: String, enum: [value] };
    }
    if (typeof value === "number") {
      return { type: Number, enum: [value] };
    }
    if (typeof value === "boolean") {
      return { type: Boolean };
    }
    return {};
  }

  if (typeName === "ZodUnion") {
    const firstType = (s as any)._def.options[0];
    return zodToMongoose(firstType);
  }

  if (typeName === "ZodIntersection") {
    const left = zodToMongoose((s as any)._def.left);
    const right = zodToMongoose((s as any)._def.right);
    return { ...left, ...right };
  }

  if (typeName === "ZodRecord") {
    return {};
  }

  if (typeName === "ZodMap") {
    return {};
  }

  if (typeName === "ZodSet") {
    const inner = (s as any)._def.type;
    return [zodToMongoose(inner)];
  }

  if (typeName === "ZodTuple") {
    const items = (s as any)._def.items;
    return items.map((item: ZodTypeAny) => zodToMongoose(item));
  }

  if (typeName === "ZodAny" || typeName === "ZodUnknown") {
    return {};
  }

  if (typeName === "ZodVoid" || typeName === "ZodUndefined") {
    return {};
  }

  return {};
}
