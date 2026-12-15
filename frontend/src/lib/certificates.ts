import { shallowRef } from 'vue'
import type { Certificate, CertificateList } from '../types/hub'
import { hubFetch } from './hub-api'

// What the hub found when it last read the certificates (spec 36, `GET certificates`): shared by
// the Certificates page and the listener form's certificate picker. A hub with the
// `certificate-status` feature has it; callers check that.

export const certificates = shallowRef<Certificate[]>([])
/** The last read failed: the dates aren't shown, rather than old ones. */
export const certificatesFailed = shallowRef(false)

let asked = 0

/** The hub reads every file anew for this. The last call wins. */
export async function loadCertificates(): Promise<void> {
  const mine = ++asked
  let list: Certificate[] | null = null
  try {
    const res = await hubFetch('/certificates')
    if (res.ok) list = ((await res.json()) as CertificateList).certificates
  } catch {
    // Said below.
  }
  if (mine !== asked) return
  certificates.value = list ?? []
  certificatesFailed.value = list === null
}

/** A certificate source's, by name. */
export const ofSource = (name: string): Certificate | undefined =>
  certificates.value.find((c) => (c.kind === 'files' || c.kind === 'acme') && c.entry?.name === name)
