// The real page in Chrome against a debug build of TouchDrop in an emulator. Bluetooth is replaced by
// a socket (TouchActivity's "wire" extra); everything after it is real: key exchange, WebRTC, files.
// node test/e2e.js <emulator serial> <folder for screenshots>. Needs photo.jpg in that emulator's gallery.
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const [serial, shots] = process.argv.slice(2), root = new URL('..', import.meta.url).pathname
const wait = ms => new Promise(r => setTimeout(r, ms)), sha = b => createHash('sha256').update(b).digest('hex')
const adb = (...a) => execFileSync(homedir() + '/Library/Android/sdk/platform-tools/adb', ['-s', serial, ...a], { maxBuffer: 1 << 28 })
const phoneShot = name => writeFileSync(join(shots, name), adb('exec-out', 'screencap', '-p'))
async function until(what, test, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) { const v = await test(); if (v) return v }
  phoneShot('stuck-phone.png'); await shot('stuck-page.png'); throw new Error('gave up waiting for ' + what)
}
function find(label) {
  let ui = ''
  try { ui = adb('exec-out', 'uiautomator', 'dump', '--windows', '/dev/tty').toString() } catch {}
  for (const n of ui.match(/<node [^>]*>/g) ?? []) if ([/ text="([^"]*)"/, / content-desc="([^"]*)"/].some(m => n.match(m)?.[1].toLowerCase() === label.toLowerCase())) {
    const [a, b, c, d] = n.match(/bounds="([^"]*)"/)[1].match(/\d+/g).map(Number)
    return [(a + c) >> 1, (b + d) >> 1]
  }
}
const tap = async (...labels) => { // whichever is there first
  const [label, at] = await until(labels.join(' or '), () => { for (const l of labels) { const at = find(l); if (at) return [l, at] } })
  adb('shell', 'input', 'tap', ...at.map(String)); return label
}

const types = { js: 'text/javascript', css: 'text/css', html: 'text/html' }
const web = createServer((q, r) => { const f = q.url === '/' ? '/index.html' : q.url; try { r.setHeader('content-type', types[f.split('.').pop()] ?? ''); r.end(readFileSync(root + f)) } catch { r.statusCode = 404; r.end() } }).listen(0)
const profile = join(tmpdir(), 'touchdrop-e2e-' + process.pid); mkdirSync(profile)
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--no-first-run', '--disable-features=WebRtcHideLocalIpsWithMdns', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const port = await new Promise(r => chrome.stderr.on('data', d => { const m = String(d).match(/127\.0\.0\.1:(\d+)/); if (m) r(m[1]) }))
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r })
let id = 0; const pending = new Map(); let wire = null
const call = (method, params = {}) => new Promise((ok, no) => { pending.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })) })
const run = async js => { const r = await call('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value }
const shot = async name => writeFileSync(join(shots, name), Buffer.from((await call('Page.captureScreenshot')).data, 'base64'))
ws.onmessage = e => {
  const m = JSON.parse(e.data)
  if (m.id) { const [ok, no] = pending.get(m.id); pending.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result) }
  else if (m.method === 'Runtime.bindingCalled') {
    if (m.params.payload === 'open' && wire && !wire.destroyed) return // a reloaded page finds the connection still there
    if (m.params.payload === 'open') {
      wire = net.connect(4791, '127.0.0.1'); let rest = ''
      wire.on('data', d => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) run(`__notify("${l}")`) })
      wire.on('close', () => run('__gone()').catch(() => {}))
    } else if (m.params.payload === 'close') wire?.destroy(); else wire.write(m.params.payload + '\n')
  } else if (m.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR', m.params.exceptionDetails.exception?.description)
  else if (m.method === 'Runtime.consoleAPICalled') console.log('page:', ...m.params.args.map(a => a.description ?? a.value))
}
const fake = () => {
  const device = new EventTarget(), from = new EventTarget()
  from.startNotifications = async () => {}
  window.__notify = b64 => { from.value = new DataView(Uint8Array.from(atob(b64), c => c.charCodeAt()).buffer); from.dispatchEvent(new Event('characteristicvaluechanged')) }
  window.__gone = () => device.dispatchEvent(new Event('gattserverdisconnected'))
  const to = { writeValueWithResponse: async v => { if (v.length > 182) throw Error('too long'); __wire(btoa(String.fromCharCode(...v))) } }
  const pair = { readValue: async () => { window.__paired = (window.__paired ?? 0) + 1 } }
  device.id = 'the phone'
  device.gatt = { connect: async () => { if (window.__away) throw new Error('not in range'); __wire('open'); return { getPrimaryService: async () => ({ getCharacteristic: async u => u.endsWith('02') ? to : u.endsWith('04') ? pair : from }) } }, disconnect: () => __wire('close') }
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => device, getDevices: async () => [{ id: 'another phone' }, device] } })
  navigator.canShare = () => true
  navigator.share = async ({ files }) => { window.__shared = await Promise.all(files.map(async f => [f.name, f.type, f.size, [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('')])) }
}
const title = () => run('document.getElementById("title").textContent')
const press = label => run(`(()=>{const b=[...document.querySelectorAll('#bottom button')].find(b=>b.textContent===${JSON.stringify(label)});if(!b)throw Error('no ${label}');b.click()})()`)
const near = async (...levels) => { for (const l of levels) { wire.write(`rssi ${l}\n`); await wait(130) } }

let ok = false
try {
  await call('Runtime.enable'); await call('Page.enable'); await call('DOM.enable'); await call('Runtime.addBinding', { name: '__wire' })
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: process.env.LOOK ?? 'dark' }] })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(${fake})()` })
  adb('forward', 'tcp:4791', 'tcp:4791')
  const app = (...more) => adb('shell', 'am', 'start', '-n', 'app.touchdrop/dev.spiegl.flyingcarpet.TouchActivity', ...more)
  adb('shell', 'cd /sdcard && rm -f Pictures/big*.bin Pictures/empty*.txt Pictures/Not*.txt Pictures/photo\\ *.jpg; rm -rf Pictures/TouchDrop Download/TouchDrop; mkdir Pictures/TouchDrop; cp Pictures/photo.jpg Pictures/TouchDrop/photo.jpg')
  adb('shell', 'content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary')
  adb('shell', 'am', 'force-stop', 'app.touchdrop'); app('--es', 'demo', 'none', '--es', 'wire', '1', '--ez', 'hotspot', process.env.HOTSPOT ? 'true' : 'false'); await wait(2500)
  await call('Page.navigate', { url: `http://localhost:${web.address().port}/` }); await wait(1200)
  await shot('p1-start.png')
  await run("document.getElementById('gear').click()"); await wait(600); await shot('p0-settings.png'); await run("document.getElementById('settings').close()")
  const [x, y, third] = await run("(()=>{const r=document.getElementById('tabs').getBoundingClientRect();return [r.x+r.width/6,r.y+r.height/2,r.width/3]})()")
  const mouse = (type, x) => call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' })
  await mouse('mousePressed', x); for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', x + third * .55 * i / 8); await wait(20) }
  await wait(150); await shot('p0-drag.png'); await mouse('mouseMoved', x + 5); await wait(200); await mouse('mouseReleased', x + 5); await wait(500)
  if (await run("Math.abs(document.querySelector('.lens').getBoundingClientRect().x - document.querySelector('.tab').getBoundingClientRect().x)") > 1) throw new Error('the glass did not settle')
  await press('Connect')
  await until('the link', async () => /Ready to receive/.test(await title())); console.log('linked')

  // with nothing picked, holding the phones together does nothing at all
  const apart = () => near(-70, -80, -85, -85, -85), together = () => near(-31, -29, -27, -26, -26)
  const quiet = async why => { await wait(700); if (!/^Ready|has 1 file/.test(await title()) || !(await run("document.getElementById('ring').hidden"))) throw new Error('reacted ' + why + ': ' + await title()) }
  await apart(); await together(); await quiet('to a touch with nothing picked'); if (find('Not yet')) throw new Error('the phone reacted'); console.log('PASS nothing picked, nothing happens')

  // page to Android, with Send
  const mine = [['Notă ă î.txt', Buffer.from('bună ziua')], ['empty.txt', Buffer.alloc(0)], ['big.bin', randomBytes(60e6)]]
  for (const [n, b] of mine) writeFileSync(join(profile, n), b)
  const picked = [...mine.map(m => join(profile, m[0]))], photo = join(profile, 'photo.jpg')
  adb('pull', '/sdcard/Pictures/photo.jpg', photo); picked.unshift(photo)
  const { root: doc } = await call('DOM.getDocument'), { nodeId } = await call('DOM.querySelector', { nodeId: doc.nodeId, selector: '#files' })
  await call('DOM.setFileInputFiles', { nodeId, files: picked }); await wait(900)
  await apart(); await near(-44, -42, -40, -40, -39, -39, -40, -40); await quiet('to lying side by side'); await shot('p2-near.png'); phoneShot('a2-near.png')
  await press('Send'); await wait(350); await shot('p3-sent.png'); await wait(1500)
  console.log('page says:', await title()); phoneShot('a3-offered.png')
  await tap('Accept')
  let t = Date.now(), seen = false
  await until('the end', async () => { const now = await title(); if (!seen && /^Sending/.test(now)) { seen = true; await shot('p4-sending.png') } if (/work/.test(now)) throw new Error(await run('document.getElementById("more").textContent')); return now === 'Sent' }, 60000)
  console.log(`sent in ${(Date.now() - t) / 1000} s`); await wait(900); await shot('p5-sent.png'); phoneShot('a5-received.png')
  const there = adb('shell', 'cd /sdcard; sha256sum Pictures/TouchDrop/* Download/TouchDrop/*').toString()
  for (const p of picked) if (!there.includes(sha(readFileSync(p)))) throw new Error('missing on Android: ' + p)
  if (!there.includes('photo (1).jpg')) throw new Error('a second copy lost its extension')
  console.log('PASS page to Android,', picked.length, 'files identical')

  // Android to page
  await press('Done'); await tap('Done'); await wait(800)
  await tap('Files'); await wait(1500); await tap('photo (1).jpg'); await wait(1500)
  await until('its files', async () => /has 1 file/.test(await title())); await shot('p6-theirs.png')
  await apart(); await together(); await wait(200); await shot('p3-touch.png')
  await until('the offer', async () => /wants to share/.test(await title())); await wait(900); await shot('p7-offered.png')
  await press('Accept')
  await until('the end', async () => (await title()) === 'Received'); await wait(700); await shot('p8-received.png'); phoneShot('a8-sent.png')
  await press('Save'); const [[name, type, bytes, hash]] = await until('saving', () => run('window.__shared'))
  if (hash !== sha(readFileSync(photo))) throw new Error('the photo changed on the way')
  console.log('PASS Android to page,', name, type, bytes, 'bytes identical')

  // several picked: a card for each, and a button on it to leave it out
  await press('Done'); await wait(300); if (find('Done')) await tap('Done')
  const pick = async files => { const { nodeId } = await call('DOM.querySelector', { nodeId: (await call('DOM.getDocument')).root.nodeId, selector: '#files' }); await call('DOM.setFileInputFiles', { nodeId, files }); await wait(1200) }
  const note = join(profile, 'Notă ă î.txt'), report = join(profile, 'report.bin'); writeFileSync(report, randomBytes(200e3))
  await pick([photo, note, join(profile, 'big.bin'), report])
  const cards = () => run("document.querySelectorAll('.card:not([data-leaving])').length"), words = () => run('document.getElementById("more").textContent')
  if (await cards() !== 4 || !/^4 files/.test(await words())) throw new Error('not a card each: ' + await words())
  if (!await run("document.querySelector('.card .picture').style.backgroundImage")) throw new Error('no preview')
  await shot('e1-cards.png')
  await run("document.getElementById('deck').scrollTo({left:460,behavior:'smooth'})"); await wait(800); await shot('e2-scrolled.png')
  await run("document.querySelectorAll('.drop')[2].click()"); await wait(120); await shot('e3-leaving.png'); await wait(500); await shot('e4-left.png')
  if (await cards() !== 3 || !/^3 files/.test(await words())) throw new Error('did not leave: ' + await words())
  await until('the phone to know', () => find('iPhone has 3 files'))

  // with no network between the phones the rest goes over Bluetooth, both ways
  await run("window.__set = RTCPeerConnection.prototype.setRemoteDescription; RTCPeerConnection.prototype.setRemoteDescription = async () => {}")
  adb('shell', 'rm -rf /sdcard/Pictures/TouchDrop/* /sdcard/Download/TouchDrop/*')
  const size = [photo, note, report].reduce((n, f) => n + readFileSync(f).length, 0)
  await press('Send'); await tap('Accept'); let from2 = Date.now(), slowShot = false
  await until('the end over Bluetooth', async () => { const now = await title(); if (/work/.test(now)) throw new Error(await words()); if (!slowShot && /Bluetooth, about/.test(await words())) { slowShot = true; await shot('e5-bluetooth.png'); phoneShot('e5-phone.png') } return now === 'Sent' }, 90000)
  const got = adb('shell', 'cd /sdcard; sha256sum Pictures/TouchDrop/* Download/TouchDrop/*').toString()
  for (const p of [photo, note, report]) if (!got.includes(sha(readFileSync(p)))) throw new Error('missing after Bluetooth: ' + p)
  if (got.trim().split('\n').length !== 3) throw new Error('sent what was left out: ' + got)
  console.log(`PASS over Bluetooth to Android, ${size} bytes identical in ${(Date.now() - from2) / 1000} s, without the one left out`)
  await press('Done'); await tap('Done'); await wait(500)

  // the same on Android: three picked, two left out, back over Bluetooth
  execFileSync('sips', ['-s', 'format', 'pdf', photo, '--out', join(profile, 'plan.pdf')])
  const hold = async label => { const [x, y] = await until(label, () => find(label)); adb('shell', 'input', 'swipe', String(x), String(y), String(x), String(y), '900') }
  adb('push', join(profile, 'plan.pdf'), '/sdcard/Download/plan.pdf'); adb('shell', 'content', 'call', '--uri', 'content://media', '--method', 'scan_volume', '--arg', 'external_primary')
  await tap('Files'); await wait(1800)
  await hold('photo.jpg'); await wait(600); phoneShot('f0-picker.png')
  await tap('plan.pdf'); await wait(300); await tap('Notă ă î.txt'); await wait(300)
  await tap('Select', 'Open'); await wait(1500); phoneShot('f1-cards.png')
  await until('all three', async () => /has 3 files/.test(await title()))
  const [wide, tall] = adb('shell', 'wm', 'size').toString().match(/\d+/g).map(Number)
  adb('shell', 'input', 'swipe', String(wide * .8 | 0), String(tall * .4 | 0), String(wide * .2 | 0), String(tall * .4 | 0), '600'); await wait(900); phoneShot('f2-scrolled.png')
  await tap('Remove plan.pdf'); await until('two left', async () => /has 2 files/.test(await title())); await wait(600); phoneShot('f3-left.png')
  await tap('Remove Notă ă î.txt'); await wait(700); phoneShot('f4-one.png')
  await until('one left', async () => /has 1 file/.test(await title()))
  await run('delete window.__shared'); await tap('Send'); await until('the offer', async () => /wants to share/.test(await title())); await press('Accept')
  await until('the end over Bluetooth', async () => { const now = await title(); if (/work/.test(now)) throw new Error(await words()); return now === 'Received' }, 90000)
  await press('Save'); const [[backName, , backSize, backHash]] = await until('saving', () => run('window.__shared'))
  if (!adb('shell', 'cd /sdcard; sha256sum Pictures/* Download/* 2>/dev/null').toString().includes(backHash)) throw new Error('changed on the way back')
  console.log('PASS over Bluetooth to the page,', backName, backSize, 'bytes identical, after leaving out two of three')

  // too big for that: it says so on both phones
  await press('Done'); await tap('Done'); await pick([join(profile, 'big.bin')]); await press('Send'); await tap('Accept')
  await until('giving up', async () => /work/.test(await title()), 20000); if (!/too big for Bluetooth/.test(await words())) throw new Error(await words())
  await wait(300); await shot('e6-too-big.png'); if (await run("getComputedStyle(document.getElementById('deck')).opacity") !== '1') throw new Error('the card did not come back')
   await wait(500); phoneShot('e6-phone.png'); await press('OK'); await tap('OK'); await run("document.querySelector('#tabs > button').click()")
  await run('RTCPeerConnection.prototype.setRemoteDescription = window.__set'); console.log('PASS too big for Bluetooth, said so'); await wait(500)

  // the link drops and comes back by itself
  if (await title() !== 'Ready to receive') throw new Error('still offering what was already received')
  const more = () => run('document.getElementById("more").textContent'), back = why => until(why, async () => /^Pick something/.test(await more()), 25000)
  if (await run('window.__paired') !== 1) throw new Error('should have paired once')
  wire.destroy(); await until('noticing', async () => /^Reconnecting/.test(await more())); await shot('r1-reconnecting.png'); await back('coming back'); console.log('PASS reconnects')
  await run('window.__away = true'); wire.destroy(); await wait(52000)
  if (!/Still looking/.test(await more())) throw new Error('gave up: ' + await more()); await shot('r2-away.png')
  await run('window.__away = false'); await back('coming back after a long time away'); console.log('PASS reconnects after 52 s away, by itself')
  if (await run('window.__paired') !== 1) throw new Error('asked to pair again')
  await call('Page.reload'); await wait(500); const from = Date.now(); await back('coming back after a reload'); console.log(`PASS reconnects ${((Date.now() - from) / 1000).toFixed(1)} s after a reload, without a tap`)

  // with TouchDrop closed on the phone: everything happens in a banner over the home screen, and without
  // the permission for that, in a notification. TouchDrop's own screen never opens.
  const { nodeId: again } = await call('DOM.querySelector', { nodeId: (await call('DOM.getDocument')).root.nodeId, selector: '#files' })
  const top = () => adb('shell', 'dumpsys', 'activity', 'activities').toString().match(/topResumedActivity.*/)?.[0] ?? ''
  const notOpened = () => { if (/TouchActivity/.test(top())) throw new Error('TouchDrop opened itself') }
  const leave = async () => { adb('shell', 'input', 'keyevent', 'HOME'); await until('home', () => !/touchdrop/.test(top())); await wait(500) }
  if (find('Done')) await tap('Done')
  for (const allowed of [true, false]) {
    adb('shell', 'appops', 'set', 'app.touchdrop', 'SYSTEM_ALERT_WINDOW', allowed ? 'allow' : 'deny')
    await leave()
    await call('DOM.setFileInputFiles', { nodeId: again, files: [photo] }); await wait(700)
    await apart(); const film = allowed && spawn(homedir() + '/Library/Android/sdk/platform-tools/adb', ['-s', serial, 'shell', 'screenrecord', '--time-limit', '7', '/data/local/tmp/touch.mp4']); if (film) await wait(900)
    if (allowed) { await near(-50, -46, -40, -37, -35); phoneShot('b0-near.png') }
    if (allowed) { await together(); phoneShot('b1-touch.png') } else await press('Send')
    await until('the page to ask', async () => /^Waiting/.test(await title())); await wait(1500); phoneShot(allowed ? 'b2-banner.png' : 'c1-notification.png')
    notOpened()
    // Android puts its own pop-up away after a few seconds, too soon for a slow test, so that one is answered in the shade
    if (!allowed) { adb('shell', 'cmd', 'statusbar', 'expand-notifications'); await wait(1000); phoneShot('c1-shade.png') }
    await tap('Accept')
    await until('the end', async () => (await title()) === 'Sent'); await wait(700); phoneShot(allowed ? 'b3-received.png' : 'c2-received.png'); notOpened()
    if (!allowed) adb('shell', 'cmd', 'statusbar', 'collapse')
    if (allowed) { await tap('Open'); await wait(3500); phoneShot('b4-open.png'); notOpened(); adb('pull', '/data/local/tmp/touch.mp4', join(shots, 'touch.mp4')) }
    await press('Done'); console.log('PASS closed, accepted in the', allowed ? 'banner' : 'notification')
  }

  // sending without our screen: the widget's Files, a touch, and the banner goes by itself
  adb('shell', 'appops', 'set', 'app.touchdrop', 'SYSTEM_ALERT_WINDOW', 'allow'); await leave()
  adb('shell', 'am', 'start', '-n', 'app.touchdrop/dev.spiegl.flyingcarpet.SendActivity', '-a', 'app.touchdrop.FILES')
  await wait(1500); await tap('photo.jpg'); await until('the banner', () => find('Ready to send')); phoneShot('d1-armed.png'); notOpened()
  await run('delete window.__shared'); await tap('Send')
  await until('the offer', async () => /wants to share/.test(await title())); await press('Accept')
  await until('the end', async () => (await title()) === 'Received'); await wait(500); phoneShot('d2-sent.png'); notOpened()
  await press('Save'); const [[, , , hash2]] = await until('saving', () => run('window.__shared'))
  if (hash2 !== hash) throw new Error('the photo sent from the home screen changed on the way')
  await until('the banner to go', () => !find('Sent')); console.log('PASS sent from the home screen')
  ok = true
} catch (e) { console.log('FAIL', e.message) } finally {
  try { console.log(adb('logcat', '-d', '-s', 'WebTransfer', 'TouchLink', 'AndroidRuntime:E').toString().split('\n').slice(-14).join('\n')) } catch {}
  ws.close(); chrome.kill(); web.close(); try { adb('forward', '--remove', 'tcp:4791') } catch {}
  process.exit(ok ? 0 : 1)
}
