// Stands in for codemirror-json-schema's `parsers/index.js` (vite.config.ts swaps it
// in). The original picks a default parser per mode and so pulls in the JSON and
// JSON5 parsers (json5, best-effort-json-parser) as well. The editor is YAML only,
// and yamlSchemaLinter passes its own parser, so only the YAML one is kept.

import { parseYAMLDocumentState } from 'codemirror-json-schema/yaml'

export function getDefaultParser(mode: string) {
  if (mode === 'yaml') return parseYAMLDocumentState
  throw new Error(`codemirror-json-schema: the panel bundles the YAML parser only, not ${mode}`)
}
