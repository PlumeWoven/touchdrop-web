// The iPhone's half of touch-to-share's key exchange, sealing and framing, for the browser.
// It has to agree byte for byte with TouchCore.kt and TouchCore.swift in PlumeWoven/touchdrop;
// test/core.test.js checks it against the same vector.

export const SERVICE = '7d0c5a10-3b1e-4c55-9b0e-5f1a6e2d7c01'
export const TO_ANDROID = '7d0c5a10-3b1e-4c55-9b0e-5f1a6e2d7c02'
export const TO_IOS = '7d0c5a10-3b1e-4c55-9b0e-5f1a6e2d7c03'
export const PAIR = '7d0c5a10-3b1e-4c55-9b0e-5f1a6e2d7c04' // reading it makes the phones pair, once
export const HELLO = 1, KEY = 2, REVEAL = 3, SEALED = 0x10
const MAX = 64 * 1024
const utf8 = new TextEncoder(), text = new TextDecoder()

export const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
export const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data))

/** One leading byte per piece: 1 on the last piece of a message, else 0. */
export function split(message, size) {
  const pieces = []
  let start = 0
  do {
    const end = Math.min(start + size - 1, message.length)
    pieces.push(join([end === message.length ? 1 : 0], message.subarray(start, end)))
    start = end
  } while (start < message.length)
  return pieces
}

export class Assembler {
  #parts = []
  #size = 0
  add(piece) {
    if (!piece.length || piece[0] > 1) throw new Error('Bad piece')
    this.#parts.push(piece.slice(1))
    this.#size += piece.length - 1
    if (this.#size > MAX) throw new Error('Message too long')
    if (piece[0] !== 1) return null
    const whole = join(...this.#parts)
    this.#parts = []; this.#size = 0
    return whole
  }
}

/** Counters are implicit, so callers must seal and open strictly in order. */
class Cipher {
  #out; #in; #sent = 0; #got = 0
  constructor(sendKey, receiveKey, code) { this.#out = sendKey; this.#in = receiveKey; this.code = code }
  static #with(counter) {
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setBigUint64(4, BigInt(counter))
    return { name: 'AES-GCM', iv }
  }
  async seal(message) {
    return new Uint8Array(await crypto.subtle.encrypt(Cipher.#with(this.#sent++), this.#out, typeof message === 'string' ? utf8.encode(message) : message))
  }
  async open(data) { return text.decode(await this.openBytes(data)) }
  async openBytes(data) {
    const plain = await crypto.subtle.decrypt(Cipher.#with(this.#got), this.#in, data)
    this.#got++
    return new Uint8Array(plain)
  }
}

export class Handshake {
  /** [pair] is only for the test's fixed key. */
  static async start(pair) {
    const me = new Handshake()
    me.pair = pair ?? await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])
    me.key = new Uint8Array(await crypto.subtle.exportKey('raw', me.pair.publicKey))
    me.promise = await sha256(me.key)
    return me
  }
  get hello() { return join([HELLO, 1], this.promise) }
  get reveal() { return join([REVEAL], this.key) }
  async finish(androidKey) {
    if (androidKey.length !== 32) throw new Error('Bad key')
    const theirs = await crypto.subtle.importKey('raw', androidKey, { name: 'X25519' }, false, [])
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: theirs }, this.pair.privateKey, 256))
    if (shared.every(b => b === 0)) throw new Error('Bad key')
    const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
    const out = new Uint8Array(await crypto.subtle.deriveBits({
      name: 'HKDF', hash: 'SHA-256', salt: await sha256(utf8.encode('TouchDrop v1')),
      info: join(this.promise, androidKey, this.key),
    }, base, 68 * 8))
    const aes = (from, use) => crypto.subtle.importKey('raw', out.slice(from, from + 32), 'AES-GCM', false, [use])
    const number = new DataView(out.buffer).getUint32(64)
    return new Cipher(await aes(0, 'encrypt'), await aes(32, 'decrypt'), String(number % 10000).padStart(4, '0'))
  }
}
