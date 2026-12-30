// What TouchView.swift draws: this phone's own light along the top edge as the other comes close,
// the other phone's colour pouring in on touch, and motes running to or from the edge while files move.
const MINE = '255,179,87', THEIRS = '53,224,194', WHITE = '255,255,255', BURST = 1.5
const clamp = v => Math.min(1, Math.max(0, v))
const scatter = (i, salt) => { const v = Math.sin((i + 1) * salt) * 437.58; return v - Math.floor(v) }

export class Light {
  level = 0; target = 0; moving = false; sending = false
  #touched = -1e9
  constructor(canvas, eachFrame) {
    this.canvas = canvas; this.eachFrame = eachFrame; this.still = matchMedia('(prefers-reduced-motion: reduce)')
    let last = 0
    const frame = ms => {
      const time = ms / 1000
      this.level += (this.target - this.level) * (1 - Math.exp(-Math.min(.1, time - last) * 9))
      last = time
      this.#draw(time)
      this.eachFrame(this.still.matches ? 0 : this.level, time)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }
  touch() { this.#touched = performance.now() / 1000 }

  #draw(time) {
    const { canvas, level } = this, still = this.still.matches
    const w = canvas.clientWidth, h = canvas.clientHeight, scale = Math.min(2, devicePixelRatio || 1)
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale) }
    const c = canvas.getContext('2d')
    c.setTransform(scale, 0, 0, scale, 0, 0)
    c.clearRect(0, 0, w, h)
    const glow = (radius, stops, sx = 1, sy = 1) => {
      c.save(); c.translate(w / 2, 0); c.scale(sx, sy)
      const g = c.createRadialGradient(0, 0, 0, 0, 0, radius)
      for (const [at, colour, alpha] of stops) g.addColorStop(at, `rgba(${colour},${clamp(alpha)})`)
      c.fillStyle = g; c.beginPath(); c.arc(0, 0, radius, 0, 7); c.fill(); c.restore()
    }
    const breath = still ? .5 : .5 + .5 * Math.sin(time * 1.6), strength = .2 + .05 * breath + .6 * level
    glow(w * (.42 + .03 * breath + .7 * level), [[0, MINE, strength], [.45, MINE, strength * .35], [1, MINE, 0]], 1, .55 + .35 * level)
    const lip = w * (.16 + .34 * level)
    glow(lip, [[0, WHITE, .35 + .6 * level], [1, WHITE, 0]], 1, 7 * (1 + level) / lip)

    const since = time - this.#touched
    if (since < BURST) {
      const reach = h * 1.15, t = clamp(since / BURST), fade = (1 - t) ** 1.4
      glow(still ? reach : reach * (.12 + .88 * (1 - (1 - t) ** 3)), [[0, THEIRS, .85 * fade], [.5, THEIRS, .38 * fade], [1, THEIRS, 0]])
      for (let i = 0; i < 3 && !still; i++) {
        const own = (since - i * .13) / (BURST - .3)
        if (own < 0 || own > 1) continue
        c.strokeStyle = `rgba(${i === 1 ? MINE : THEIRS},${.9 * (1 - own) ** 1.6})`
        c.lineWidth = (16 - i * 3) * (1 - own) + .5
        c.beginPath(); c.arc(w / 2, 0, reach * .95 * (1 - (1 - own) ** 2.4), 0, 7); c.stroke()
      }
    }
    if (this.moving && !still) for (let i = 0; i < 26; i++) {
      const seed = scatter(i, 12.99)
      let along = (time * (.45 + .35 * scatter(i, 39.35)) + scatter(i, 78.23)) % 1
      if (!this.sending) along = 1 - along
      const arc = Math.max(0, Math.sin(along * Math.PI)), heart = (h - 230) / 2 - 78
      c.fillStyle = `rgba(${i % 3 === 0 ? WHITE : this.sending ? MINE : THEIRS},${.85 * arc ** .6})`
      c.beginPath(); c.arc(w / 2 + arc * (seed - .5) * w * .62, heart * (1 - along), 1.4 + 2.2 * seed, 0, 7); c.fill()
    }
  }
}
