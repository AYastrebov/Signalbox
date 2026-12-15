import { beforeEach, describe, expect, it } from 'vitest'
import { fileDrifted, forgetHubHealth, noteHubHealth, shoesError, shoesTrouble } from '../hub-health'

beforeEach(forgetHubHealth)

describe('hub health', () => {
  it.each([
    ['running', { state: 'ready', restarts: 0 }, null],
    // The hub was asked for this restart: it counts no failed run.
    ['restarting for an apply', { state: 'exited', restarts: 0 }, null],
    ['starting for the first time', { state: 'starting', restarts: 0 }, null],
    ['waiting to be started again', { state: 'exited', restarts: 1 }, 'down'],
    ['being started again', { state: 'starting', restarts: 3 }, 'down'],
    ['back after an exit', { state: 'ready', restarts: 1 }, 'restarted'],
  ] as const)('%s', (_, shoes, trouble) => {
    noteHubHealth({ shoes })
    expect(shoesTrouble.value).toBe(trouble)
  })

  it("gives shoes' last error only while it is down: a refused reload leaves one too", () => {
    noteHubHealth({ shoes: { state: 'ready', restarts: 0, last_error: 'Reload rejected; current servers retained: x' } })
    expect(shoesError.value).toBeNull()
    noteHubHealth({ shoes: { state: 'exited', restarts: 1, last_error: 'port taken' } })
    expect(shoesError.value).toBe('port taken')
  })

  it('takes a status without shoes or config, as an older hub may send', () => {
    noteHubHealth({ config: { drift: true } })
    expect(fileDrifted.value).toBe(true)
    noteHubHealth({})
    expect([shoesTrouble.value, fileDrifted.value]).toEqual([null, false])
  })
})
