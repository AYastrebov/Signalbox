// Types for entry-validator.generated.js (tools/gen-entry-validator.mjs), written by hand.
import type { ErrorObject } from 'ajv'

interface Validator {
  (data: unknown): boolean
  errors?: ErrorObject[] | null
}

/** ajv's validator for `#/$defs/serverEntry`, compiled ahead of time. */
export declare const validateServerEntry: Validator

/** ajv's validator for `#/$defs/tunEntry`, compiled ahead of time. */
export declare const validateTunEntry: Validator

/** ajv's validator for `#/$defs/clientGroupEntry`, compiled ahead of time. */
export declare const validateClientGroupEntry: Validator
