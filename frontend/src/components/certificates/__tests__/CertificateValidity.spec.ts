import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { setLocale } from '../../../i18n'
import type { Certificate } from '../../../types/hub'
import CertificateValidity from '../CertificateValidity.vue'

const acme: Certificate = {
  kind: 'acme', state: 'ok', names: ['example.com'], issuer: "Let's Encrypt R11", self_signed: false,
  not_before: Date.UTC(2026, 10, 27, 12) / 1000, not_after: Date.UTC(2027, 1, 25, 12) / 1000, renews_at: Date.UTC(2027, 0, 26, 12) / 1000,
  retry_at: null, failure: null,
} as unknown as Certificate

describe('CertificateValidity', () => {
  afterEach(() => setLocale('en'))

  it('puts one full stop between the end date and the renewal, also after a Russian «г.»', async () => {
    const line = () => mount(CertificateValidity, { props: { certificate: acme } }).get('.validity-line').text()
    expect(line()).toMatch(/2027\. shoes renews/)
    await setLocale('ru')
    expect(line()).toMatch(/2027\sг\. shoes продлит/)
  })
})
