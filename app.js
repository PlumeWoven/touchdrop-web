// Where a touch leads. The same steps run in TouchModel.kt on Android, which decides when the phones
// touch: a web page can't measure distance.
import { glide } from './glass.js'
import { Link } from './link.js'
import { Liquid } from './liquid.js'
import { Transfer } from './transfer.js'

const $ = id => document.getElementById(id)
const still = matchMedia('(prefers-reduced-motion: reduce)')
const s = {
  phase: 'ready', link: 'off', peer: null, code: '', mine: null, theirs: null, latest: null,
  kind: 1, sending: false, hint: null, problem: null, progress: 0, file: 0, arrived: [],
}
let transfer = null, slow = 0, level = 0, since = 0
const BY_BLUETOOTH = 20e6 // more than this would take many minutes

const count = p => p?.files === 1 ? '1 file' : `${p?.files ?? 0} files`
const size = n => {
  let i = 0
  while (n >= 1000 && i < 4) { n /= 1000; i++ }
  return `${i > 1 && n < 100 ? n.toFixed(1) : Math.round(n)} ${['bytes', 'KB', 'MB', 'GB', 'TB'][i]}`
}

// ---- link ----

const link = new Link({
  linked(code) { s.link = 'on'; s.tired = false; stayAwake(); s.code = code; s.problem = null; tellFeel(); tellAboutMe(); show() },
  unlinked() {
    s.link = 'lost'; level = 0; s.latest = null
    if (transfer?.bluetooth) { stop(); fail('The phones lost each other. Keep them close, then send it again') }
    if (s.phase === 'asking' || s.phase === 'offered') fail('The phones lost each other. Touch them again')
    if (s.phase === 'ready') s.theirs = null
    show()
  },
  tired() { s.tired = true; show() },
  message: heard,
  bytes: data => transfer?.hear(data.slice().buffer),
})
const tellAboutMe = () => {
  const mine = s.phase === 'done' && s.sending ? null : s.mine // what's been sent isn't on offer any more
  link.send('info', { web: true, recalls: link.recalls, name: /iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone', files: mine?.files ?? 0, bytes: mine?.bytes ?? 0, label: mine?.label })
}
const tellFeel = () => link.send('feel', { value: Number($('feel').value) })
const say = e => {
  const why = String(e?.message ?? '')
  if (why === '2' || /cancel|chosen|NotFound/i.test(`${e?.name} ${why}`)) return 'No phone was chosen. Keep it close with Bluetooth on, then try again' // Bluefy says just "2"
  return `The phones couldn't connect${why.length > 3 ? ` (${why})` : ''}. Try again`
}

const stayAwake = () => { if (!document.hidden && link.linked) navigator.wakeLock?.request('screen').catch(() => {}) }
document.addEventListener('visibilitychange', stayAwake)

async function connect() {
  feelKnocks()
  s.link = 'finding'; s.problem = null; s.tired = false; show()
  try { await link.choose() } catch (e) {
    console.warn(e)
    if (!link.linked) { s.link = 'off'; s.problem = say(e); show() }
  }
}

function heard(m) {
  switch (m.t) {
    case 'info':
      s.peer = String(m.name ?? 'The Android phone').slice(0, 60)
      s.ble = !!m.ble; s.peerWifi = m.wifi !== false
      if (m.piece >= 20) link.piece = Math.min(512, m.piece)
      s.latest = m.files > 0 ? { files: m.files, bytes: m.bytes ?? 0, label: String(m.label ?? count(m)).slice(0, 200) } : null
      if (s.phase === 'ready') s.theirs = s.latest
      break
    case 'level': if (s.phase === 'ready') level = Math.min(1, Math.max(0, m.level / 100)); break
    case 'touch': if (s.phase === 'ready' && m.from !== 'none') touched(m.from, m.press); break
    case 'thumb': if (s.phase === 'offered' && s.theirs) picture(m.image); break
    case 'accept': if (s.phase === 'asking') move(); break
    case 'answer': transfer?.answer(m.sdp).catch(e => fail(`The transfer stopped: ${e.message}`)); break
    case 'f': transfer?.hear(m.d); break
    case 'decline': if (s.phase === 'asking') fail(`${s.peer} declined`); break
    case 'cancel':
      if (s.phase === 'offered' || s.phase === 'asking') reset()
      else if (s.phase === 'moving') { stop(); fail(`${s.peer} stopped the transfer`) }
      break
  }
  show()
}

/** It came from the other phone: only ever a small JPEG. */
async function picture(image) {
  const url = `data:image/jpeg;base64,${image}`, probe = new Image()
  probe.src = url
  try { await probe.decode() } catch { return }
  if (probe.width <= 512 && probe.height <= 512 && s.phase === 'offered') { s.theirs = { ...s.theirs, picture: url }; show() }
}

function touched(from, press) {
  s.hint = null
  if (!press) { level = 1; liquid.touch() }
  if (from === 'ios' && s.mine) {
    s.sending = true; s.phase = 'asking'
    const thumb = s.mine.items[0].thumb
    if (thumb) link.send('thumb', { image: thumb })
    toFirst()
    fly([{ translate: '0 0', scale: '.95 1.1', opacity: 1 }, { opacity: 1, offset: .75 }, { translate: '0 -85vh', scale: '.5 1.65', opacity: 0 }], 420, 'cubic-bezier(.55,-.15,.85,.4)')
  } else if (from === 'android' && s.theirs) {
    s.sending = false; s.phase = 'offered'
    fly([{ translate: '0 -85vh', scale: '.5 1.65' }, { translate: '0 14px', scale: '1.03 .97', offset: .72 }, { translate: '0 0', scale: '1 1' }], 560, 'cubic-bezier(.2,.8,.3,1)')
  } else s.hint = {
    both: 'Both phones have something ready. Press Send on one of them',
    nowifi: 'Both phones need to be on the same Wi-Fi',
  }[from] ?? 'Pick something to share on either phone first'
}
let gone = false // the card has left through the top
let flight = null // kept, as a browser may not list the animations of something hidden
const land = () => { flight?.cancel(); flight = null }
function fly(frames, duration, easing) {
  gone = s.phase === 'asking'
  land()
  if (!still.matches) flight = $('deck').animate(frames, { duration, easing, fill: 'forwards' })
}

// ---- choosing ----

function choose(input) {
  const files = [...input.files]
  input.value = ''
  if (!files.length || s.phase === 'moving') return
  s.kind = input.id === 'photos' ? 1 : 2
  clear()
  take(files.map(file => ({ file, label: file.name, bytes: file.size })))
  if (s.phase !== 'ready') reset(); else changed()
}
const take = items => { s.mine = { items, files: items.length, bytes: items.reduce((n, i) => n + i.bytes, 0), label: items.length === 1 ? items[0].label : `${items.length} files` } }
const changed = () => { s.hint = null; tellAboutMe(); show() }
const forget = item => { item.gone = true; if (item.picture) URL.revokeObjectURL(item.picture) }
function clear() { s.mine?.items.forEach(forget); s.mine = null }

async function remove(item) {
  if (s.phase !== 'ready' || !s.mine?.items.includes(item)) return
  const rest = s.mine.items.filter(i => i !== item), card = cards.get(item)
  if (rest.length) take(rest); else s.mine = null
  if (rest.length && card && !still.matches) {
    card.inert = true; card.dataset.leaving = 1
    card.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: .8, offset: .5 }, { opacity: 0, scale: .8, width: 0, marginLeft: 0 }], { duration: 300, easing: 'ease-out', fill: 'forwards' })
      .finished.catch(() => {}).then(() => { card.remove(); forget(item) })
  } else { card?.remove(); forget(item) }
  cards.delete(item)
  changed()
}

// Previews are made small, one at a time and only for cards about to be seen: a hundred full photos wouldn't fit in memory.
let drawing = Promise.resolve()
const seen = new IntersectionObserver(found => {
  for (const f of found) if (f.isIntersecting) { seen.unobserve(f.target); const item = f.target.item; drawing = drawing.then(() => preview(item)).catch(() => {}) }
}, { rootMargin: '0px 400px' })
const patience = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error('slow')), ms))])

async function preview(item) {
  if (item.gone || item.picture) return
  const { file } = item, video = file.type.startsWith('video/')
  if (!video && !/^image\/|^application\/pdf$/.test(file.type)) return // Safari draws a PDF's first page as a picture
  const url = URL.createObjectURL(file), source = document.createElement(video ? 'video' : 'img')
  try {
    if (video) {
      Object.assign(source, { muted: true, playsInline: true, preload: 'auto' })
      const there = new Promise((ok, no) => { source.onseeked = ok; source.onerror = no; source.onloadedmetadata = () => { source.currentTime = Math.min(.1, source.duration / 2 || 0) } })
      source.src = url; source.load()
      await patience(there, 5000)
    } else { source.src = url; await patience(source.decode(), 15000) }
    const wide = source.videoWidth || source.naturalWidth || 612, high = source.videoHeight || source.naturalHeight || 792
    const draw = side => {
      const scale = side / Math.max(wide, high), canvas = document.createElement('canvas'), c = canvas.getContext('2d')
      canvas.width = Math.max(1, wide * scale); canvas.height = Math.max(1, high * scale)
      c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(source, 0, 0, canvas.width, canvas.height)
      return canvas
    }
    item.thumb = draw(120).toDataURL('image/jpeg', .55).split(',')[1]
    const small = await new Promise(done => draw(900).toBlob(done, 'image/jpeg', .85))
    if (small && !item.gone) { item.picture = URL.createObjectURL(small); show() }
  } finally { URL.revokeObjectURL(url); source.removeAttribute('src') }
}

// ---- moving ----

function accept() { link.send('accept'); move(); show() }

async function move() {
  s.phase = 'moving'; s.progress = 0; s.file = 0; s.arrived = []
  const all = Math.max(1, (s.sending ? s.mine : s.theirs)?.bytes ?? 1)
  const mine = transfer = new Transfer(s.sending ? s.mine.items.map(i => i.file) : null, {
    progress(file, bytes) { if (transfer === mine) { s.file = file; s.progress = Math.max(s.progress, Math.min(1, bytes / all)); showProgress() } },
    end(error, files) {
      if (transfer !== mine) return
      transfer = null
      if (error) { link.send('cancel'); fail(error.message) } else { clearTimeout(slow); s.progress = 1; s.arrived = files ?? []; s.phase = 'done'; if (s.sending) tellAboutMe() }
      show()
    },
    stuck: () => around(mine),
  })
  try {
    const sdp = await mine.offer()
    if (transfer !== mine) return
    link.send('offer', { sdp })
    slow = setTimeout(around, all < 2e6 ? 5000 : 8000, mine) // for something small Bluetooth is quick anyway
  } catch (e) { console.warn('no direct link', e); around(mine) }
}

/** There's no way from phone to phone through a network. Bluetooth is slow but always there. */
function around(mine) {
  if (transfer !== mine || mine.open || mine.bluetooth) return
  clearTimeout(slow)
  const bytes = (s.sending ? s.mine : s.theirs)?.bytes ?? 0
  if (s.ble && bytes <= BY_BLUETOOTH) {
    link.send('byble')
    since = Date.now()
    mine.useBluetooth({
      get bufferedAmount() { return link.waiting },
      send: data => typeof data === 'string' ? link.send('f', { d: data }) : link.sendBytes(new Uint8Array(data)),
    })
    return show()
  }
  stop(); link.send('cancel', { why: 'network' })
  fail(`${s.peerWifi ? "The phones aren't on the same network" : `${s.peer} isn't on Wi-Fi`}, and this is too big for Bluetooth. Put both on one Wi-Fi, or join one to the other's hotspot`)
  show()
}
/** Only over Bluetooth, where it matters. Rounded, so it doesn't flicker. */
function pace() {
  if (!transfer?.bluetooth) return ''
  const gone = (Date.now() - since) / 1000, left = gone / s.progress * (1 - s.progress)
  if (gone < 2 || s.progress < .01) return 'Over Bluetooth'
  return `Over Bluetooth, about ${left > 60 ? `${Math.ceil(left / 60)} min` : `${Math.max(10, Math.ceil(left / 10) * 10)} s`} left`
}
function stop() { const old = transfer; transfer = null; old?.cancel() }
function fail(why) { clearTimeout(slow); s.problem = why; s.phase = 'failed' }
function cancel() { link.send('cancel'); stop(); reset() }

function reset() {
  clearTimeout(slow)
  if (s.phase === 'done' && s.sending) clear()
  Object.assign(s, { phase: 'ready', progress: 0, hint: null, problem: null, theirs: s.latest, sending: false, arrived: [] })
  level = 0; gone = false
  land()
  tellAboutMe(); show()
}

/** The share sheet has Save Image and Save to Files. A browser without one gets plain downloads. */
async function save() {
  const files = s.arrived
  if (navigator.canShare?.({ files })) {
    try { return await navigator.share({ files }) } catch (e) { if (e.name === 'AbortError') return; console.warn(e) }
  }
  for (const file of files) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file); a.download = file.name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
    await new Promise(r => setTimeout(r, 400))
  }
}

// A knock against the other phone: a sharp change from one reading to the next.
let feeling = false
async function feelKnocks() {
  if (feeling) return
  feeling = true
  try { if (await window.DeviceMotionEvent?.requestPermission?.() === 'denied') return } catch { feeling = false; return }
  let last = 0, told = 0
  addEventListener('devicemotion', e => {
    const a = e.accelerationIncludingGravity
    if (a?.x == null) return
    const now = Math.hypot(a.x, a.y, a.z), jump = Math.abs(now - last), first = !last
    last = now
    if (!first && jump > 2.5 && Date.now() - told > 400 && s.phase === 'ready' && !s.mine !== !s.theirs) { told = Date.now(); link.send('bump') }
  })
}

// ---- screen ----

function words() {
  const peer = s.peer ?? 'the Android phone', p = s.sending ? s.mine : s.theirs
  switch (s.phase) {
    case 'asking': return [`Waiting for ${peer}`, `It should show the code ${s.code}`]
    case 'offered': return [`${peer} wants to share`, `${count(p)}, ${size(p.bytes)}. It should show the code ${s.code}`]
    case 'moving': return [s.sending ? `Sending to ${peer}` : `Receiving from ${peer}`, [p?.files > 1 ? `File ${Math.min(p.files, s.file + 1)} of ${p.files}` : p?.label, pace()].filter(Boolean).join('. ')]
    case 'done': return s.sending ? ['Sent', `${count(p)} on ${peer} now`] : ['Received', `Save ${p?.files === 1 ? 'it' : 'them'} before you go. This page doesn't keep files`]
    case 'failed': return ["That didn't work", s.problem]
  }
  if (!navigator.bluetooth) return ['Open this page in Bluefy', "Safari doesn't give web pages Bluetooth. Bluefy is a free browser that does"]
  if (s.link === 'finding') return ['Connecting', 'Choose the Android phone if a list appears. It may have no name']
  if (s.problem) return ['Not connected', s.problem]
  // a link that drops comes back by itself, so that's only mentioned, never announced
  if (s.link === 'lost') return [s.mine ? 'Ready to send' : 'Ready to receive', s.tired ? `Can't find ${peer} yet. Still looking. If it's right here, connect again` : `Reconnecting to ${peer}`]
  if (s.link === 'off') return ['Find the Android phone', 'Keep it close with Bluetooth on, then connect here']
  if (s.hint) return ['Not yet', s.hint]
  if (level > .6) return ['Almost there', 'Touch the tops of the phones together']
  return s.mine ? ['Ready to send', `${s.mine.files > 1 ? `${count(s.mine)}, ${size(s.mine.bytes)}. ` : ''}Press Send, or touch the tops of the phones together`]
    : s.theirs ? [`${peer} has ${count(s.theirs)}`, 'Press Send there, or touch the tops of the phones together']
    : ['Ready to receive', `Pick something here to send, or send from ${peer}`]
}

function buttons() {
  switch (s.phase) {
    case 'asking': case 'moving': return [['Cancel', cancel]]
    case 'offered': return [['Decline', () => { link.send('decline'); reset() }], ['Accept', accept, true]]
    case 'done': return s.arrived.length ? [['Done', reset], ['Save', save, true]] : [['Done', reset, true]]
    case 'failed': return [['OK', reset, true]]
  }
  if (!navigator.bluetooth) return [['Get Bluefy', () => { location.href = 'https://apps.apple.com/app/id1492822055' }, true]]
  return s.link === 'off' || s.link === 'lost' && s.tired ? [['Connect', connect, true]] : s.link === 'on' && s.mine ? [['Send', () => link.send('tap'), true]] : []
}

function fill(row, list) {
  const key = JSON.stringify(list.map(b => [b[0], !!b[2]]))
  if (row.dataset.key !== key) { // rebuilding under a finger would swallow the tap
    row.dataset.key = key
    row.replaceChildren(...list.map(([label, , main]) => Object.assign(document.createElement('button'), { textContent: label, className: main ? 'solid' : 'solid soft glass' })))
  }
  list.forEach((b, i) => { row.children[i].onclick = b[1] })
}
const put = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text }

function showProgress() {
  const percent = Math.floor(s.progress * 100)
  $('arc').style.strokeDashoffset = 100 - s.progress * 100
  put('percent', `${percent}%`); $('ring').ariaValueNow = percent
  if (s.phase === 'moving') put('more', words()[1])
}

const ONE = '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/></svg>'
const MANY = '<svg viewBox="0 0 24 24"><path d="M8 3h7l4 4v11H8zM15 3v4h4M8 6H5v15h11v-3"/></svg>'

const CROSS = '<i class="glass"><svg viewBox="0 0 16 16"><path d="m3.500 3.500 9 9M12.500 3.500l-9 9"/></svg></i>'
const cards = new Map() // what's shown, by item
const toFirst = () => { $('deck').scrollLeft = 0 }

/** One card for each of our own files, or a single one for what the other phone has. */
function deal(parcel) {
  const items = parcel.items ?? [parcel], ready = s.phase === 'ready' && !!parcel.items
  // a parcel from the other phone is replaced as its picture comes; its card can stay
  if (!parcel.items && cards.size === 1) { const [[old, card]] = cards; if (!old.file && old !== parcel) { cards.clear(); cards.set(parcel, card) } }
  const fresh = !items.some(i => cards.has(i))
  for (const [item, card] of cards) if (!items.includes(item)) { card.remove(); cards.delete(item) }
  if (fresh) $('deck').replaceChildren()
  for (const item of items) {
    let card = cards.get(item)
    if (!card) {
      card = Object.assign(document.createElement('div'), { className: 'card', item })
      card.innerHTML = '<div class="picture"></div><div class="label"></div><div class="size"></div>'
      if (item.file) {
        const drop = Object.assign(document.createElement('button'), { className: 'drop', innerHTML: CROSS, ariaLabel: `Remove ${item.label}`, onclick: () => remove(item) })
        card.append(drop); seen.observe(card)
      }
      cards.set(item, card); $('deck').append(card)
    }
    const [picture, label, bytes, drop] = card.children
    if (label.textContent !== item.label) label.textContent = item.label
    if (bytes.textContent !== size(item.bytes)) bytes.textContent = size(item.bytes)
    if (drop) drop.hidden = !ready
    const look = item.picture ?? (item.files > 1 ? MANY : ONE)
    if (picture.dataset.look !== look) {
      picture.dataset.look = look
      picture.style.backgroundImage = item.picture ? `url("${item.picture}")` : ''
      picture.innerHTML = item.picture ? '' : look
    }
  }
  $('deck').classList.toggle('many', ready && items.length > 1)
  if (fresh) toFirst()
}

function show() {
  const [title, more] = words(), ready = s.phase === 'ready'
  put('title', title); put('more', more ?? '')
  fill($('buttons'), buttons())
  $('gear').hidden = !ready; $('tabs').hidden = !ready || !navigator.bluetooth
  const at = s.mine ? s.kind : 0
  ;[...$('tabs').querySelectorAll(':scope > button')].forEach((b, i) => { b.classList.toggle('on', i === at); b.ariaPressed = String(i === at) })
  settle()
  const ring = s.phase === 'moving' || s.phase === 'done'
  const parcel = ring || s.phase === 'failed' && !s.mine ? null : s.phase === 'offered' ? s.theirs : s.mine
  $('ring').hidden = !ring; $('ring').classList.toggle('done', s.phase === 'done')
  $('deck').hidden = !parcel || (s.phase === 'asking' && still.matches)
  $('phones').hidden = !!parcel || s.phase !== 'ready'
  if (s.phase !== 'asking' && gone) { gone = false; land() }
  if (parcel) deal(parcel)
  liquid.target = s.phase === 'ready' ? level : .35
  liquid.moving = s.phase === 'moving'; liquid.sending = s.sending
  showProgress()
}

const liquid = new Liquid($('liquid'), (near, time) => {
  const pull = s.phase === 'ready' ? near : 0
  $('deck').style.transform = `translateY(${-pull * 56}px) scale(${1 - .05 * pull},${1 + .1 * pull})`
  $('phones').style.gap = `${Math.max(2, 26 * (1 - .75 * (still.matches ? .5 : .5 + .5 * Math.sin(time * 1.6))) * (1 - near))}px`
})

const settle = glide($('tabs'))
$('tabs').querySelectorAll(':scope > button').forEach((b, i) => {
  b.onclick = () => { if (i) $(i === 1 ? 'photos' : 'files').click(); else if (s.mine) { clear(); changed() } }
})
$('gear').onclick = () => $('settings').showModal()
$('settings').onclick = e => { if (e.target === e.currentTarget && e.clientY < e.currentTarget.getBoundingClientRect().top) e.currentTarget.close() }
$('photos').onchange = e => choose(e.target)
$('files').onchange = e => choose(e.target)
try { $('feel').value = localStorage.getItem('feel') ?? 0 } catch { $('feel').value = 0 }
$('feel').oninput = () => { try { localStorage.setItem('feel', $('feel').value) } catch {} tellFeel() }
addEventListener('click', () => { if (link.linked) feelKnocks() }) // iOS only asks about motion after a tap
addEventListener('beforeunload', e => { if (s.phase === 'moving' || s.arrived.length) e.preventDefault() })
show()
link.recall().then(found => { if (found && s.link === 'off') { s.link = 'lost'; show() } }).catch(e => console.warn('recall', e))
