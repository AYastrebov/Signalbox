import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddCertificateDialog from '../AddCertificateDialog.vue'

enableAutoUnmount(afterEach)

type Obj = Record<string, unknown>
const DIRS = { config: '/etc/signalbox', data: '/var/lib/signalbox' }

async function open(sources: string[] = [], pems: string[] = [], dirs: typeof DIRS | null = DIRS) {
  const w = mount(AddCertificateDialog, { props: { open: false, sources, pems, dirs }, attachTo: document.body })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}

type W = Awaited<ReturnType<typeof open>>
const created = (w: W) => (w.emitted('create') as [Obj, string][] | undefined)?.at(-1)
const name = (w: W) => (w.get('[data-test="add-name"]').element as HTMLInputElement).value

describe('AddCertificateDialog', () => {
  it('starts a files source with its two paths to fill in', async () => {
    const w = await open(['certs'])
    expect(name(w)).toBe('certs-2')
    await w.get('[data-test="add-name"]').setValue('edge')
    await w.get('.add-certificate').trigger('submit')
    expect(created(w)).toEqual([{ certificate_source: 'edge', type: 'files', cert: '', key: '' }, 'certificate_source'])
  })

  it("starts an ACME source on Let's Encrypt staging with HTTP-01 and its own state directory", async () => {
    const w = await open(['acme'])
    await w.get('[data-test="start-acme"]').setValue(true)
    expect(name(w)).toBe('acme-2')
    await w.get('[data-test="add-name"]').setValue('le')
    await w.get('.add-certificate').trigger('submit')
    expect(created(w)).toEqual([
      {
        certificate_source: 'le',
        type: 'acme',
        domains: [''],
        directory_url: 'https://acme-staging-v02.api.letsencrypt.org/directory',
        challenge: { type: 'http01', listen: ['0.0.0.0:80'] },
        state_dir: '/var/lib/signalbox/acme/le',
      },
      'certificate_source',
    ])
    // Without the hub's dirs, the state directory is the operator's to give.
    const bare = await open([], [], null)
    await bare.get('[data-test="start-acme"]').setValue(true)
    await bare.get('.add-certificate').trigger('submit')
    expect(created(bare)![0].state_dir).toBe('')
  })

  it('starts a PEM as a path, its name free among PEMs only', async () => {
    const w = await open(['pem'], ['pem'])
    await w.get('[data-test="start-pem"]').setValue(true)
    expect(name(w)).toBe('pem-2')
    await w.get('.add-certificate').trigger('submit')
    expect(created(w)).toEqual([{ pem: 'pem-2', path: '' }, 'pem'])
  })
})
