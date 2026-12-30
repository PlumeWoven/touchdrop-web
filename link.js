import { SERVICE, TO_ANDROID, TO_IOS, PAIR, KEY, SEALED, Assembler, Handshake, join, split } from './core.js'

const wait = ms => new Promise(r => setTimeout(r, ms))
const limit = (promise, ms) => {
  let timer
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error('It took too long')), ms) })])
    .finally(() => clearTimeout(timer))
}

const saved = { get: () => { try { return localStorage.getItem('phone') } catch { return null } }, set: id => { try { localStorage.setItem('phone', id) } catch {} } }

/**
 * The Bluetooth link to the Android phone. Once a phone has been chosen it is looked for, that one only, for
 * as long as the page is open. on: { linked(code), unlinked(), message(json), bytes(data), tired() }
 */
export class Link {
  #on; #device; #to; #cipher; #assembler; #handshake; #ready; #failed = () => {}
  #round = 0                       // which connection we're on; late events from an old one are dropped
  #turn = 0                        // which search we're on
  #wake = () => {}
  #heard = 0; #answers = false; #ticked = 0
  #writes = Promise.resolve()
  #reads = Promise.resolve()
  constructor(on) {
    this.#on = on
    setInterval(() => this.#check(), 8000)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.#back() })
    addEventListener('pageshow', () => this.#back())
  }
  get linked() { return !!this.#cipher }
  /** Whether this browser can find the phone again after a reload without asking. */
  get recalls() { return typeof navigator.bluetooth?.getDevices === 'function' }

  /** Has to be called from a tap: browsers only show their list of devices then. */
  async choose() {
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] })
    this.#turn++
    this.#take(device)
    try { await this.#connect() } catch (e) { this.#seek(); throw e }
    this.#pair()
  }

  /** The phone from last time, if the browser lets a page have it back. */
  async recall() {
    if (!this.recalls || !saved.get()) return false
    const device = (await navigator.bluetooth.getDevices()).find(d => d.id === saved.get())
    if (!device || this.#device) return false
    this.#take(device); this.#seek()
    return true
  }

  #take(device) {
    if (device.id) saved.set(device.id)
    if (this.#device === device) return
    this.#device = device
    device.addEventListener('gattserverdisconnected', () => { if (device === this.#device) this.#lost() })
  }

  /** Asks both phones to pair, the first time only. Without it the link still works, but can't always come back. */
  #pair() {
    const round = this.#round
    this.#writes = this.#writes.then(async () => {
      if (round === this.#round) await limit(this.#service.getCharacteristic(PAIR).then(c => c.readValue()), 40000)
    }).catch(e => console.warn('not paired', e))
  }
  #service

  async #connect() {
    const round = ++this.#round
    this.#assembler = new Assembler()
    this.#writes = this.#reads = Promise.resolve(); this.waiting = 0; this.piece = 182
    this.#handshake = await Handshake.start()
    const server = await limit(this.#device.gatt.connect(), 30000)
    const service = await limit(server.getPrimaryService(SERVICE), 10000)
    const [to, from] = [await limit(service.getCharacteristic(TO_ANDROID), 5000), await limit(service.getCharacteristic(TO_IOS), 5000)]
    if (round !== this.#round) throw new Error('Overtaken')
    this.#to = to; this.#service = service
    from.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value, piece = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
      if (round !== this.#round) return
      this.#reads = this.#reads.then(() => round === this.#round ? this.#piece(piece) : null).catch(e => this.#broken(round, e))
    })
    await limit(from.startNotifications(), 10000)
    const ready = new Promise((done, no) => { this.#ready = done; this.#failed = no })
    ready.catch(() => {})
    this.#write(this.#handshake.hello)
    await limit(ready, 10000)
  }

  async #piece(piece) {
    this.#heard = Date.now()
    const message = this.#assembler.add(piece)
    if (!message) return
    if (message[0] === KEY && !this.#cipher) {
      const cipher = await this.#handshake.finish(message.slice(1))
      this.#write(this.#handshake.reveal)
      this.#cipher = cipher
      this.#ready()
      this.#on.linked(cipher.code)
    } else if (message[0] === SEALED && !this.#cipher) {
      // meant for the page before a reload
    } else if (message[0] === SEALED) {
      const plain = await this.#cipher.openBytes(message.slice(1))
      if (plain[0] === 0) return this.#on.bytes(plain.subarray(1)) // part of a file
      const m = JSON.parse(new TextDecoder().decode(plain))
      if (m.t === 'pong') this.#answers = true; else this.#on.message(m)
    } else throw new Error('Unexpected message')
  }

  send(t, fields = {}) {
    const cipher = this.#cipher
    if (cipher) this.#queue(async () => join([SEALED], await cipher.seal(JSON.stringify({ t, ...fields }))))
  }
  /** Part of a file, when it has to go over Bluetooth. Marked with a leading 0, which no JSON starts with. */
  sendBytes(data) {
    const cipher = this.#cipher
    if (!cipher) return
    this.waiting += data.length
    this.#queue(async () => join([SEALED], await cipher.seal(join([0], data))), data.length)
  }
  /** Bytes of files that haven't left yet, and what fits in one packet, which the Android phone knows. */
  waiting = 0
  piece = 182
  #write(message) { this.#queue(async () => message) }
  #queue(make, size = 0) {
    const round = this.#round
    this.#writes = this.#writes.then(async () => {
      if (round !== this.#round) return
      const to = this.#to, quick = to.properties?.writeWithoutResponse && to.writeValueWithoutResponse, pieces = split(await make(), this.piece)
      for (const [i, piece] of pieces.entries()) {
        // Waiting for an answer to every packet is slow; not waiting at all overruns the iPhone's queue and loses some.
        if (quick && i % 6 !== 5 && i < pieces.length - 1) await to.writeValueWithoutResponse(piece)
        else if (to.writeValueWithResponse) await to.writeValueWithResponse(piece); else await to.writeValue(piece)
      }
      this.waiting = Math.max(0, this.waiting - size)
    }).catch(e => this.#broken(round, e))
  }

  // A lost piece would break every later message, so start over.
  #broken(round, error) {
    if (round !== this.#round) return
    console.warn('link', error)
    this.#failed(error)
    this.#device?.gatt.disconnect()
    this.#lost()
  }

  #lost() {
    const was = !!this.#cipher
    this.#cipher = null
    if (!was) return // whoever is connecting hears of it
    this.#round++
    this.#on.unlinked()
    this.#seek()
  }

  /** Until it's back, however long that takes. */
  async #seek() {
    const turn = ++this.#turn, since = Date.now()
    let pause = 400, tired = false
    while (true) {
      await Promise.race([wait(pause), new Promise(done => { this.#wake = done })])
      if (turn !== this.#turn || this.#cipher) return
      try { return await this.#connect() } catch (e) {
        if (turn !== this.#turn) return
        console.warn('again', e)
        try { this.#device.gatt.disconnect() } catch {}
      }
      pause = Math.min(6000, pause * 2)
      if (!tired && Date.now() - since > 45000) { tired = true; this.#on.tired() }
    }
  }

  /** The page is on screen again: iOS stops it while it isn't, so the link may be gone without a word. */
  #back() {
    this.#wake()
    if (this.#cipher && this.#answers) this.#prove(4000)
  }
  #check() {
    const now = Date.now(), awake = now - this.#ticked < 12000
    this.#ticked = now
    if (!this.#cipher || document.hidden) return
    if (this.#answers && awake && now - this.#heard > 7000) this.#prove(7000); else this.send('ping')
  }
  async #prove(ms) {
    const round = this.#round, asked = Date.now()
    this.send('ping')
    await wait(ms)
    if (round === this.#round && this.#cipher && !document.hidden && this.#heard < asked) this.#broken(round, new Error('No answer'))
  }
}
