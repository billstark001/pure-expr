import { type User, type UserInput, UserSchema } from './user.js'

const input: UserInput = { name: 'Ada' }
const user: User = UserSchema.parse(input)
if (user.role !== 'viewer') throw new Error('Missing default role')

// @ts-expect-error The default makes role required on the output.
const missingRole: User = { name: 'Ada' }
// @ts-expect-error Only the two literal roles are accepted.
const invalidRole: UserInput = { name: 'Ada', role: 'owner' }
if (
  UserSchema.safeParse(invalidRole).success ||
  UserSchema.safeParse({ ...missingRole, extra: true }).success
) {
  throw new Error('Expected a closed enum and a strict object')
}

const empty = UserSchema.safeParse({ name: '' })
if (empty.success || empty.error.issues[0].message !== 'Minimum length 1') {
  throw new Error('Expected a generated minimum length message')
}
