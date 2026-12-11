// The board: a track from each listener to each exit, drawn between the two
// lists as they are laid out, and the chosen route lit on it. Without this
// script the page still reads; the lists just don't light anything.
const board = document.querySelector('.board')
const svg = board.querySelector('.track')
const state = board.querySelector('.state')
const still = matchMedia('(prefers-reduced-motion: reduce)')
const $ = (selector) => board.querySelector(selector)
const picked = (name) => $(`input[name=${name}]:checked`)
let timer

/** The middle of each way's plate, in the track's own coordinates. */
const rows = (side) => {
  const top = svg.getBoundingClientRect().top
  return [...board.querySelectorAll(`.ways.${side} label`)].map((el) => {
    const box = el.getBoundingClientRect()
    return { value: el.querySelector('input').value, y: box.top + box.height / 2 - top }
  })
}

function layout() {
  const { width, height } = svg.getBoundingClientRect()
  const ins = rows('in')
  const outs = rows('out')
  const main = ins[Math.floor(ins.length / 2)].y // the middle listener runs straight on
  const farIn = Math.max(...ins.map((r) => Math.abs(r.y - main)))
  const farOut = Math.max(...outs.map((r) => Math.abs(r.y - main)))
  const run = Math.max(width * 0.06, 8)
  // 45 degrees where there's room, steeper where there isn't; the signal gets the rest.
  const slope = Math.min(1, (width * (width < 200 ? 0.8 : 0.62) - 2 * run) / (farIn + farOut))
  const throatIn = run + farIn * slope
  const throatOut = width - run - farOut * slope
  return {
    width, height, main, middle: (throatIn + throatOut) / 2,
    way: (from, to) => {
      const a = ins.find((r) => r.value === from)?.y
      const b = outs.find((r) => r.value === to)?.y
      const left = a === undefined ? '' : `M0 ${a}H${run}L${run + Math.abs(a - main) * slope} ${main}`
      const right = b === undefined ? '' : `H${width - run - Math.abs(b - main) * slope}L${width - run} ${b}H${width}`
      return left ? left + (right || `H${throatOut}`) : `M${throatIn} ${main}${right}`
    },
    ins, outs,
  }
}

function draw(animate) {
  const yard = layout()
  const { main, middle } = yard
  svg.setAttribute('viewBox', `0 0 ${yard.width} ${yard.height}`)
  const idle = [...yard.ins.map((r) => yard.way(r.value)), ...yard.outs.map((r) => yard.way(undefined, r.value))]
  const lit = yard.way(picked('in').value, picked('out').value)
  const head = main - 84
  svg.innerHTML = `
    <mask id="reveal" maskUnits="userSpaceOnUse" x="-10" y="-10" width="${yard.width + 20}" height="${yard.height + 20}">
      <path d="${lit}" stroke="#fff" pathLength="1" stroke-dasharray="1" style="stroke-width:20"/>
    </mask>
    ${idle.map((d) => `<path class="idle" d="${d}"/>`).join('')}
    <g mask="url(#reveal)"><path class="under" d="${lit}"/><path class="lit" d="${lit}"/></g>
    <g class="signal" stroke="currentColor" stroke-linecap="round">
      <path d="M${middle} ${main - 12}V${head - 8}" style="stroke-width:5"/>
      <path class="arm" d="M${middle} ${head}h46" style="stroke-width:13;transform-origin:${middle}px ${head}px"/>
    </g>`
  // Whole track sections from end to end, with a 5 px gap between them.
  for (const path of svg.querySelectorAll('.idle, .lit')) {
    const length = path.getTotalLength() + 5
    path.setAttribute('stroke-dasharray', `${length / Math.max(1, Math.round(length / 39)) - 5} 5`)
  }
  const signal = svg.querySelector('.signal')
  const say = (clear) => {
    signal.classList.toggle('stop', !clear)
    state.classList.toggle('stop', !clear)
    const text = clear ? board.dataset.clear : board.dataset.setting
    if ($('[data-state]').textContent !== text) $('[data-state]').textContent = text
  }
  clearTimeout(timer)
  if (!animate || still.matches) return say(true)
  say(false)
  const time = 750
  svg.querySelector('mask path').animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: time, easing: 'cubic-bezier(.5, 0, .2, 1)' })
  timer = setTimeout(say, time, true)
}

function read() {
  const [from, to] = [picked('in'), picked('out')]
  $('[data-route]').textContent = `${from.value} → ${to.value}`
  $('[data-in]').textContent = from.dataset.note
  $('[data-out]').textContent = to.dataset.note
}

board.addEventListener('change', () => { read(); draw(true) })
new ResizeObserver(() => draw(false)).observe(svg)
read() // a reload can keep another choice
document.fonts.ready.then(() => {
  draw(true)
  // Read out what the visitor picks, and not the first route lighting up.
  setTimeout(() => $('.readout').setAttribute('aria-live', 'polite'), 1000)
})

for (const button of document.querySelectorAll('.copy')) {
  if (!navigator.clipboard) break
  const label = button.textContent
  button.hidden = false
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(button.parentElement.querySelector('code').textContent)
    button.textContent = button.dataset.copied
    setTimeout(() => { button.textContent = label }, 2000)
  })
}
