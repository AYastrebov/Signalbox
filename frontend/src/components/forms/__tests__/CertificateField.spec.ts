// A certificate or key: a reference (a PEM name or a path) on one line, or inline PEM in a block.
// Exactly one control carries the field's id in each mode.
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import CertificateField from '../CertificateField.vue'

enableAutoUnmount(afterEach)

function mountField(value: string, pems?: string[]) {
  return mount(CertificateField, { props: { id: 'cert', value, invalid: false, pems } })
}

describe('CertificateField', () => {
  it('renders one input and no textarea in ref mode without PEMs', () => {
    const w = mountField('/etc/signalbox/edge.crt')
    expect(w.findAll('#cert')).toHaveLength(1)
    expect(w.find('input#cert').exists()).toBe(true)
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.find('datalist').exists()).toBe(false)
    expect(w.find('input#cert').attributes('list')).toBeUndefined()
  })

  it('suggests the PEM names in ref mode', () => {
    const w = mountField('', ['edge', 'ca'])
    expect(w.findAll('#cert')).toHaveLength(1)
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.find('input#cert').attributes('list')).toBe('cert-pems')
    const options = w.findAll('datalist#cert-pems option').map((o) => o.attributes('value'))
    expect(options).toEqual(['edge', 'ca'])
  })

  it('renders only a textarea for inline PEM', () => {
    const w = mountField('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----', ['edge'])
    expect(w.findAll('#cert')).toHaveLength(1)
    expect(w.find('textarea#cert').exists()).toBe(true)
    expect(w.find('input').exists()).toBe(false)
    expect(w.find('datalist').exists()).toBe(false)
  })

  it('switches between the modes', async () => {
    const w = mountField('')
    const [ref, pem] = w.findAll('.cert-modes button')
    await pem!.trigger('click')
    expect(w.find('textarea#cert').exists()).toBe(true)
    expect(w.find('input').exists()).toBe(false)
    await ref!.trigger('click')
    expect(w.find('input#cert').exists()).toBe(true)
    expect(w.find('textarea').exists()).toBe(false)
  })
})
