import { SERVICE, TO_ANDROID, TO_IOS, KEY, SEALED, Assembler, Handshake, join, split } from './core.js'

const wait = ms => new Promise(r => setTimeout(r, ms))
const limit = (promise, ms) => {
  let timer
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error('It took too long')), ms) })])
    .finally(() => clearTimeout(timer))
}

/** The Bluetooth link to the Android phone. on: { linked(code), unlinked(), message(json), trouble(error) } */
export class Link {
  #on; #device; #to; #cipher; #assembler; #handshake
  #round = 0                       // which connection we're on; late events from an old one are dropped
  #writes = Promise.resolve()
  #reads = Promise.resolve()
  constructor(on) { this.#on = on }
  get linked() { return !!this.#cipher }

  /** Has to be called from a tap: browsers only show their list of devices then. */
  async choose() {
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] })
    if (this.#device !== device) {
      this.#device = device
      device.addEventListener('gattserverdisconnected', () => { if (device === this.#device) this.#lost() })
    }
    await this.#connect()
  }

  async #connect() {
    const round = ++this.#round
    this.#assembler = new Assembler()
    this.#writes = this.#reads = Promise.resolve()
    this.#handshake = await Handshake.start()
    const server = await limit(this.#device.gatt.connect(), 15000)
    const service = await limit(server.getPrimaryService(SERVICE), 10000)
    const [to, from] = [await limit(service.getCharacteristic(TO_ANDROID), 5000), await limit(service.getCharacteristic(TO_IOS), 5000)]
    if (round !== this.#round) return
    this.#to = to
    from.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value, piece = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
      if (round !== this.#round) return
      this.#reads = this.#reads.then(() => round === this.#round ? this.#piece(piece) : null).catch(e => this.#broken(round, e))
    })
    await limit(from.startNotifications(), 10000)
    const ready = new Promise(done => { this.#ready = done })
    this.#write(this.#handshake.hello)
    await limit(ready, 10000)
  }
  #ready

  async #piece(piece) {
    const message = this.#assembler.add(piece)
    if (!message) return
    if (message[0] === KEY && !this.#cipher) {
      const cipher = await this.#handshake.finish(message.slice(1))
      this.#write(this.#handshake.reveal)
      this.#cipher = cipher
      this.#ready()
      this.#on.linked(cipher.code)
    } else if (message[0] === SEALED && this.#cipher) {
      this.#on.message(JSON.parse(await this.#cipher.open(message.slice(1))))
    } else throw new Error('Unexpected message')
  }

  send(t, fields = {}) {
    const cipher = this.#cipher
    if (cipher) this.#queue(async () => join([SEALED], await cipher.seal(JSON.stringify({ t, ...fields }))))
  }
  #write(message) { this.#queue(async () => message) }
  #queue(make) {
    const round = this.#round
    this.#writes = this.#writes.then(async () => {
      if (round !== this.#round) return
      for (const piece of split(await make(), 182)) {
        if (this.#to.writeValueWithResponse) await this.#to.writeValueWithResponse(piece); else await this.#to.writeValue(piece)
      }
    }).catch(e => this.#broken(round, e))
  }

  // A lost piece would break every later message, so start over.
  #broken(round, error) {
    if (round !== this.#round) return
    console.warn('link', error)
    this.#device?.gatt.disconnect()
    this.#lost()
  }

  #lost() {
    const was = !!this.#cipher
    this.#cipher = null
    if (!was) return // the first try reports its own trouble
    this.#round++
    this.#on.unlinked()
    this.#again()
  }

  async #again() {
    for (const pause of [500, 1500, 3000, 5000, 8000, 12000]) {
      await wait(pause)
      if (this.#cipher) return
      try { return await this.#connect() } catch (e) { console.warn('again', e); this.#device.gatt.disconnect() }
    }
    this.#on.trouble(new Error('The Android phone went away'))
  }
}
