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

describe('createLimiter weights', () => {
  it('counts a weighted task as several slots and keeps FIFO order', async () => {
    const l = createLimiter(8)
    const started: string[] = []
    const gate: Record<string, () => void> = {}
    const task = (id: string) => () =>
      new Promise<void>((resolve) => {
        started.push(id)
        gate[id] = resolve
      })
    const heavy = l.run(task('heavy'), 6)
    const a = l.run(task('a'))
    const b = l.run(task('b'))
    const c = l.run(task('c')) // 6 + 1 + 1 = 8; c has to wait
    await Promise.resolve()
    expect(started).toEqual(['heavy', 'a', 'b'])
    expect(l.running).toBe(8)
    gate.a()
    await a
    await Promise.resolve()
    expect(started).toEqual(['heavy', 'a', 'b', 'c'])
    gate.heavy()
    gate.b()
    gate.c()
    await Promise.all([heavy, b, c])
    expect(l.running).toBe(0)
    // Weights above the cap are clamped, so they still run.
    await l.run(async () => {}, 50)
  })
})
