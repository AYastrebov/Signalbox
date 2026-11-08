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

/** ajv's validator for `#/$defs/ruleGroupEntry`, compiled ahead of time. */
export declare const validateRuleGroupEntry: Validator

/** ajv's validator for `#/$defs/dnsGroupEntry`, compiled ahead of time. */
export declare const validateDnsGroupEntry: Validator

/** ajv's validator for `#/$defs/certificateSourceEntry`, compiled ahead of time. */
export declare const validateCertificateSourceEntry: Validator

/** ajv's validator for `#/$defs/pemEntry`, compiled ahead of time. */
export declare const validatePemEntry: Validator

/** ajv's validator for `#/$defs/ruleSourceGroupEntry`, compiled ahead of time. */
export declare const validateRuleSourceGroupEntry: Validator

/** ajv's validator for `#/$defs/globalSettingsEntry` (`global_settings`, alias `global_limits`), compiled ahead of time. */
export declare const validateGlobalSettingsEntry: Validator

/** ajv's validator for `#/$defs/cacheFileEntry`, compiled ahead of time. */
export declare const validateCacheFileEntry: Validator
