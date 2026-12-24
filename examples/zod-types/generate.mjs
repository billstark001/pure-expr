import { compileSchema } from '@pure-expr/zod'
import { generate } from 'astring'

// In a build script, this expression could come from a saved schema.
const user = compileSchema(
  `Profile.extend({
    role: z.enum(ROLES).default("viewer")
  })`,
  {
    scope: {
      schemas: {
        Profile: `z.strictObject({
          name: z.string().min(1, { error: issue => "Minimum length " + issue.minimum }),
          nickname: z.string().optional()
        })`,
      },
      values: { ROLES: ['editor', 'viewer'] },
    },
  },
)

// Print only the normalized expression. The module and identifiers belong to the host.
const expression = generate(user.toESTree())
process.stdout.write(`import { z } from 'zod'

export const UserSchema = ${expression}
export type UserInput = z.input<typeof UserSchema>
export type User = z.output<typeof UserSchema>
`)
