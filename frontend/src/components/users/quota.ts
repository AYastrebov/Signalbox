// A quota in bytes, typed as a number of GiB, or of GB where sizes are decimal.

export type ByteUnits = 'binary' | 'decimal'

const gig = (units: ByteUnits) => (units === 'decimal' ? 1e9 : 2 ** 30)

/** For a number input. */
export const toQuotaInput = (bytes: number | undefined, units: ByteUnits): string => (bytes === undefined ? '' : String(Number((bytes / gig(units)).toPrecision(6))))

/** The bytes a number input names; null when it's empty. */
export function fromQuotaInput(value: string, units: ByteUnits): number | null {
  const n = Number(value)
  return value === '' || Number.isNaN(n) ? null : Math.round(n * gig(units))
}
