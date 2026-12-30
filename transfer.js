// Files over a direct, encrypted WebRTC link. WebTransfer.kt in PlumeWoven/touchdrop is the other end:
// text {"name","size"} then that file's bytes, for each file, then {"end":true}. The receiver answers
// {"ack":bytes so far} and finally {"done":true}. The offer and answer travel over the sealed Bluetooth
// link and carry the certificates' fingerprints, so nobody on the network can stand in for either phone.
// Where the phones share no network, the same messages go over that Bluetooth link instead, slowly.

const CHUNK = 48 * 1024, MB = 1024 * 1024
const wait = ms => new Promise(r => setTimeout(r, ms))
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
  avif: 'image/avif', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4',
  wav: 'audio/wav', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const typeOf = name => TYPES[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream'

export class Transfer {
  #pc; #channel; #over = false; #acked = 0
  open = false       // the direct link has opened
  bluetooth = false  // it never did, and Bluetooth has taken over
  // receiving
  #parts = []; #loose = []; #looseSize = 0; #left = 0; #name = ''; #total = 0; #told = 0; #files = []

  /** files: null to receive. on: { progress(file, bytes), end(error, received files), stuck() when there's no direct way } */
  constructor(files, on) { this.files = files; this.on = on }

  async offer() {
    const pc = this.#pc = new RTCPeerConnection({ iceServers: [] })
    const channel = this.#channel = pc.createDataChannel('files')
    channel.binaryType = 'arraybuffer'
    channel.onopen = () => { this.open = true; if (this.files) this.#send().catch(e => this.#end(e)) }
    channel.onmessage = e => { try { this.files ? this.#heard(JSON.parse(e.data)) : this.#receive(e.data) } catch (error) { this.#end(error) } }
    channel.onclose = () => this.#end(new Error('The Android phone went away before everything arrived'))
    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== 'failed') return
      if (this.open) this.#end(new Error("The phones lost each other. Check they're still on the same Wi-Fi or hotspot")); else this.on.stuck()
    }
    await pc.setLocalDescription(await pc.createOffer())
    if (pc.iceGatheringState !== 'complete') {
      await Promise.race([wait(3000), new Promise(done => pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done() }))])
    }
    return pc.localDescription.sdp
  }
  async answer(sdp) { if (!this.bluetooth && !this.#over) await this.#pc.setRemoteDescription({ type: 'answer', sdp }) }

  /** From the start again, over the Bluetooth link. */
  useBluetooth(pipe) {
    this.bluetooth = true
    if (this.#channel) this.#channel.onopen = this.#channel.onmessage = this.#channel.onclose = null
    if (this.#pc) { this.#pc.onconnectionstatechange = null; this.#pc.close() }
    this.#channel = pipe
    if (this.files) this.#send().catch(e => this.#end(e))
  }
  hear(data) {
    if (!this.bluetooth || this.#over) return
    try { this.files ? this.#heard(JSON.parse(data)) : this.#receive(data) } catch (error) { this.#end(error) }
  }

  cancel() { this.#over = true; this.#pc?.close() }

  #end(error, files) {
    if (this.#over) return
    this.#over = true
    if (error) this.#pc?.close(); else setTimeout(() => this.#pc?.close(), 1500) // let the last message out
    this.on.end(error, files)
  }

  #heard(said) {
    if (said.ack) this.#acked = said.ack
    if (said.done) this.#end(null)
  }

  async #send() {
    const channel = this.#channel, slow = this.bluetooth, size = slow ? 8 * 1024 : CHUNK, most = slow ? 16 * 1024 : 4 * MB
    let sent = 0
    for (const [i, file] of this.files.entries()) {
      channel.send(JSON.stringify({ name: file.name, size: file.size }))
      for (let at = 0; at < file.size; at += MB) {
        const block = await file.slice(at, at + MB).arrayBuffer()
        for (let from = 0; from < block.byteLength; from += size) {
          while (!this.#over && (channel.bufferedAmount > most || sent - this.#acked > 16 * MB)) await wait(4)
          if (this.#over) return
          const chunk = block.slice(from, from + size)
          channel.send(chunk)
          sent += chunk.byteLength
          this.on.progress(i, slow ? Math.max(0, sent - channel.bufferedAmount) : Math.min(sent, this.#acked + MB))
        }
      }
    }
    channel.send(JSON.stringify({ end: true }))
  }

  #receive(data) {
    if (this.#over) return
    if (typeof data !== 'string') {
      if (data.byteLength > this.#left) throw new Error('More arrived than was promised')
      this.#loose.push(data)
      this.#looseSize += data.byteLength; this.#left -= data.byteLength; this.#total += data.byteLength
      // a Blob can live on disk; loose buffers can't
      if (this.#looseSize >= 8 * MB || !this.#left) { this.#parts.push(new Blob(this.#loose)); this.#loose = []; this.#looseSize = 0 }
      if (!this.#left) this.#keep()
      this.on.progress(this.#files.length - (this.#left ? 0 : 1), this.#total)
      if (this.#total - this.#told >= (this.bluetooth ? 8 * 1024 : MB) || !this.#left) { this.#told = this.#total; this.#channel.send(JSON.stringify({ ack: this.#total })) }
      return
    }
    const said = JSON.parse(data)
    if (this.#left) throw new Error('A file was cut short')
    if (said.end) {
      this.#channel.send(JSON.stringify({ done: true }))
      return this.#end(null, this.#files)
    }
    if (!(Number.isSafeInteger(said.size) && said.size >= 0)) throw new Error('Bad size')
    this.#name = String(said.name).split(/[/\\]/).pop().slice(0, 255) || 'file'
    this.#left = said.size
    if (!said.size) this.#keep()
  }
  #keep() { this.#files.push(new File(this.#parts, this.#name, { type: typeOf(this.#name) })); this.#parts = [] }
}
