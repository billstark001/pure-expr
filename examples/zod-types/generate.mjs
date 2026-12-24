import { compileSchema } from '@pure-expr/zod'
import { generate } from 'astring'

// In a build script, this expression could come from a saved schema.
const user = compileSchema(`
  z.strictObject({
    name: z.string().min(1),
    nickname: z.string().optional(),
    role: z.enum(["editor", "viewer"]).default("viewer")
  })
`)

// Print only the normalized expression. The module and identifiers belong to the host.
const expression = generate(user.toESTree())
process.stdout.write(`import { z } from 'zod'

export const UserSchema = ${expression}
export type UserInput = z.input<typeof UserSchema>
export type User = z.output<typeof UserSchema>
`)
