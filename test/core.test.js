import test from 'node:test'
import assert from 'node:assert/strict'
import { Assembler, Handshake, split } from '../core.js'
const hex = b => Buffer.from(b).toString('hex')
// raw X25519 keys wrapped as PKCS#8, as browsers want them
const pair = async first => {
  const raw = Uint8Array.from({ length: 32 }, (_, i) => i + first), der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw])
  const privateKey = await crypto.subtle.importKey('pkcs8', der, 'X25519', true, ['deriveBits'])
  const { x } = await crypto.subtle.exportKey('jwk', privateKey)
  return { privateKey, publicKey: await crypto.subtle.importKey('raw', Buffer.from(x, 'base64url'), 'X25519', true, []) }
}
test('agrees with Android and the iPhone app', async () => {
  const me = await Handshake.start(await pair(1)), android = await Handshake.start(await pair(101))
  const cipher = await me.finish(android.key)
  assert.equal(cipher.code, '8949')
  assert.equal(hex(await cipher.seal('hello')), '5851f6c63635966fd6e80a0e44c1ac72d281323c0e')
  const said = Buffer.from('d7a0ac95f0b4040805b10b2e3f22028eb3eb', 'hex')
  assert.equal(await cipher.open(said), 'hi')
  await assert.rejects(cipher.open(said), 'replay must fail')
})
test('framing', () => {
  for (const n of [0, 1, 18, 19, 20, 500]) {
    const message = Uint8Array.from({ length: n }, (_, i) => i % 251), a = new Assembler()
    let out = null
    for (const p of split(message, 20)) { assert.ok(p.length <= 20); assert.equal(out, null); out = a.add(p) }
    assert.deepEqual(out, message)
  }
})
