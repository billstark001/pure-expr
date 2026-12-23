import { z } from 'zod'

export function toJSONSchema(
  schema: z.ZodType,
  options?: z.core.ToJSONSchemaParams,
): z.core.JSONSchema.BaseSchema {
  return z.toJSONSchema(schema, {
    ...options,
    override(context) {
      const { zodSchema, jsonSchema } = context
      // Zod emits an empty schema list for empty tuples. Each target requires a
      // nonempty list, and maxItems: 0 already enforces the tuple's length.
      if (zodSchema instanceof z.ZodTuple && jsonSchema.maxItems === 0) {
        const { items } = jsonSchema
        if (jsonSchema.prefixItems?.length === 0) delete jsonSchema.prefixItems
        if (Array.isArray(items) && items.length === 0) {
          delete jsonSchema.items
          delete jsonSchema.additionalItems
        } else if (typeof items === 'object' && 'anyOf' in items && items.anyOf?.length === 0) {
          // OpenAPI 3.0 requires an items schema, even on an empty array.
          jsonSchema.items = { ...items }
          delete jsonSchema.items.anyOf
        }
      }
      options?.override?.(context)
    },
  })
}
