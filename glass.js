// The piece of glass that marks what is chosen in a row of buttons, as in Murmur. It can be pressed, pulled along and let go,
// and it gives a little as it moves. The way it follows and stretches comes from Vue Web Liquid Glass by mkj0kjay (MIT, see
// licenses/). Safari can't bend what is behind an element, so the glass carries its own copy of the row and magnifies that.
const still = matchMedia('(prefers-reduced-motion: reduce)')

/** Returns settle(), to call whenever the button with class "on" may have changed. */
export function glide(el) {
  const lens = document.createElement('i'), copy = document.createElement('span')
  lens.className = 'lens'; lens.ariaHidden = 'true'; copy.className = 'copy'; lens.append(copy); el.prepend(lens)
  const all = () => [...el.querySelectorAll(':scope > button')], chosen = () => all().find(b => b.classList.contains('on'))
  let x = null, w = 0, h = 0, y = 0, aim = 0, sx = 1, sy = 1, wide = 0, tall = 0, frame = 0, held = false, down = null, size = 0, swallow = false

  const show = () => {
    lens.style.width = `${w}px`; lens.style.height = `${h}px`; lens.style.top = `${y}px`
    lens.style.transform = `translateX(${x}px) scale(${sx * (1 + wide)},${sy * (1 + tall)})`
    copy.style.transform = `translate(${-x}px,${-y}px)`
    copy.style.transformOrigin = `${x + w / 2}px ${y + h / 2}px`; copy.style.scale = held ? 1.08 : 1
  }
  const step = () => {
    frame = 0
    const was = x
    x += (aim - x) * (held ? .5 : .24)
    const speed = Math.abs(x - was), long = Math.min(speed * .02, .35)
    sx += (1 + long - sx) * .2; sy += (1 / (1 + long) - sy) * .2
    wide += ((held ? .1 : 0) - wide) * .2; tall += ((held ? .16 : 0) - tall) * .2
    if (!held && Math.abs(aim - x) < .2 && Math.abs(sx - 1) < .004 && wide < .004) {
      x = aim; sx = sy = 1; wide = tall = 0; lens.classList.remove('up')
    } else go()
    show()
  }
  const go = () => { frame ||= requestAnimationFrame(step) }
  const settle = () => {
    const on = chosen()
    if (!on || !el.offsetWidth) return
    if (size !== el.offsetWidth) {
      size = el.offsetWidth; x = null
      copy.replaceChildren(...all().map(b => {
        const c = document.createElement('span')
        c.className = 'tab'; c.innerHTML = b.innerHTML
        Object.assign(c.style, { position: 'absolute', left: `${b.offsetLeft}px`, top: `${b.offsetTop}px`, width: `${b.offsetWidth}px`, height: `${b.offsetHeight}px` })
        return c
      }))
    }
    w = on.offsetWidth; h = on.offsetHeight; y = on.offsetTop
    if (!held) aim = on.offsetLeft
    if (x === null || still.matches) { x = aim; show() } else if (Math.abs(aim - x) > .2) { lens.classList.add('up'); go() }
  }
  const at = e => {
    const b = all(), least = b[0].offsetLeft, most = b.at(-1).offsetLeft, to = e.clientX - el.getBoundingClientRect().left - w / 2
    return to < least ? least + (to - least) / 3 : to > most ? most + (to - most) / 3 : to
  }
  el.addEventListener('pointerdown', e => { if (!e.button && chosen()) down = { id: e.pointerId, x: e.clientX, moved: false } })
  el.addEventListener('pointermove', e => {
    if (e.pointerId !== down?.id) return
    if (!down.moved) {
      if (Math.abs(e.clientX - down.x) < 7) return
      down.moved = held = true; el.setPointerCapture(e.pointerId); lens.classList.add('up')
    }
    aim = at(e); go()
  })
  const up = e => {
    if (e.pointerId !== down?.id) return
    const { moved } = down
    down = null
    if (!moved) return
    held = false
    const b = all().reduce((a, b) => Math.abs(b.offsetLeft - x) < Math.abs(a.offsetLeft - x) ? b : a)
    if (e.type === 'pointerup' && b !== chosen()) b.click()
    // Letting go after a pull isn't also a tap on what happens to be underneath.
    swallow = true; setTimeout(() => { swallow = false }, 60)
    settle(); go() // picking can still be called off, so the glass waits where the choice is
  }
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  el.addEventListener('click', e => { if (swallow && e.isTrusted) { e.stopPropagation(); e.preventDefault() } }, true)
  new ResizeObserver(settle).observe(el)
  document.fonts?.ready.then(() => { size = 0; settle() })
  return settle
}
