import { describe, expect, it } from 'vitest'
import { createLimiter } from '../limit'

describe('createLimiter', () => {
  it('runs in FIFO order within the cap and passes results and errors through', async () => {
    const l = createLimiter(2)
    const order: string[] = []
    const gate: Record<string, () => void> = {}
    const task = (id: string) => () =>
      new Promise<string>((resolve) => {
        order.push(id)
        gate[id] = () => resolve(id)
      })
    const p = ['a', 'b', 'c'].map((id) => l.run(task(id)))
    await Promise.resolve()
    expect(order).toEqual(['a', 'b'])
    expect(l.pending).toBe(1)
    gate.a()
    expect(await p[0]).toBe('a')
    await Promise.resolve()
    expect(order).toEqual(['a', 'b', 'c'])
    gate.b()
    gate.c()
    expect(await Promise.all(p)).toEqual(['a', 'b', 'c'])
    await expect(l.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x')
    expect(l.running).toBe(0)
  })
})
