const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

/**
 * Puts the values into the template: `{{key}}` as text, safe inside an attribute too, and
 * `{{{key}}}` as it is, for the few texts with a link or a tag of their own.
 * Throws on a key with no value, and says which were used.
 */
export function fill(template, values) {
  const used = new Set()
  const html = template.replace(/\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}/g, (_, raw, key = raw) => {
    if (!Object.hasOwn(values, key)) throw new Error(`no "${key}"`)
    used.add(key)
    return raw ? values[key] : values[key].replace(/[&<>"]/g, (c) => entities[c])
  })
  return { html, used }
}
