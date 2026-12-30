// The liquid between the phones: a drop of clear glass hangs from the top edge and swells as the other phone comes close, a touch
// sends rings of it down the screen, and files travel as beads. Liquid.kt on Android draws with the same shader, and bends the
// picture behind it as well; a page can't do that in Safari, so here it is light on glass.
const BODY = `
uniform float2 size; uniform float time; uniform float level; uniform float touch; uniform float moving; uniform float up; uniform float dark; uniform float heart;
float scatter(float i, float salt) { return fract(sin((i + 1.0) * salt) * 437.58); }
float melt(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float age(float i) { return (touch - i * 0.14) / 1.25; }
// a touch: a round tube of glass runs out from the top edge and pinches off into beads, the same as the ones files travel in
float ripple(float2 p, float i) {
    float own = age(i);
    if (own <= 0.0 || own >= 1.0) return 1e4;
    float2 q = p - float2(size.x * 0.5, 0.0);
    float across = length(q) - size.y * 1.12 * (1.0 - pow(1.0 - own, 2.2)), along = atan(q.x, q.y) * (length(q) - across) / 40.0 + i * 0.37;
    float apart = smoothstep(0.08, 0.5, own), left = pow(1.0 - own, 0.35), bead = floor(along), seed = scatter(bead + i * 31.0, 12.99);
    float tube = abs(across) - (11.0 - 1.5 * i) * (1.0 - 1.35 * apart) * left + 18.0 * smoothstep(0.65, 1.0, apart);
    float2 at = float2((along - bead - 0.5) * 40.0, across - (scatter(bead + i * 31.0, 39.35) - 0.5) * 34.0 * apart);
    return melt(tube, length(at) - (5.0 + 8.0 * seed) * apart * left, 12.0);
}
float liquid(float2 p) {
    float breath = sin(time * 1.6), middle = size.x * 0.5;
    float2 drop = float2(size.x * (0.15 + 0.012 * breath + 0.15 * level), 15.0 + 2.5 * breath + 66.0 * level);
    float2 q = (p - float2(middle, 0.0)) / drop;
    float far = length(q);
    float d = far * (far - 1.0) / max(length(q / drop), 0.0001);
    d = melt(d, p.y + 3.0, 34.0);
    if (moving > 0.01) for (int n = 0; n < 9; n++) {
        float i = float(n), seed = scatter(i, 12.99);
        float along = fract(time * (0.26 + 0.2 * scatter(i, 39.35)) + scatter(i, 78.23));
        if (up < 0.5) along = 1.0 - along;
        float arc = sin(along * 3.14159);
        float2 at = float2(middle + arc * (seed - 0.5) * size.x * 0.5, heart * (1.0 - along));
        d = melt(d, length(p - at) - (3.0 + 8.0 * scatter(i, 5.71)) * moving * smoothstep(0.0, 0.25, arc), 20.0);
    }
    for (int n = 0; n < 3; n++) d = melt(d, ripple(p, float(n)), 22.0);
    return d;
}
// xy: which way the surface leans, z: how steeply, w: how much of it is here
float4 surface(float2 p) {
    float d = liquid(p);
    if (d > 1.0) return float4(0.0, 0.0, d, 0.0);
    float2 lean = float2(liquid(p + float2(0.8, 0.0)) - d, liquid(p + float2(0.0, 0.8)) - d);
    return float4(lean / max(length(lean), 0.0001), d, 1.0 - smoothstep(-0.5, 0.7, d));
}
// light from the upper left, bright on that rim and more faintly across from it; premultiplied
float4 shine(float4 s) {
    float steep = 1.0 - clamp(-s.z / 17.0, 0.0, 1.0);
    steep *= steep;
    float facing = dot(s.xy, float2(-0.55, -0.835));
    float rim = smoothstep(-2.4, -0.6, s.z) * (0.22 + 0.78 * facing * facing);
    float spot = pow(max(facing, 0.0), 5.0) * exp(-pow((steep - 0.5) / 0.2, 2.0));
    float foot = pow(max(-facing, 0.0), 3.0) * steep;
    float white = s.w * clamp(mix(0.75 * spot + 0.5 * rim, 0.045 + 0.13 * steep + 0.42 * spot + 0.2 * foot + 0.72 * rim, dark), 0.0, 1.0);
    float shade = s.w * (1.0 - dark) * (0.03 + 0.12 * steep + 0.16 * rim + 0.08 * foot);
    return float4(float3(white + shade * (1.0 - white) * 0.1), white + shade * (1.0 - white));
}
`
const HEAD = `precision highp float;
#define float2 vec2
#define float3 vec3
#define float4 vec4
uniform float scale;`
const MAIN = 'void main() { gl_FragColor = shine(surface(float2(gl_FragCoord.x / scale, size.y - gl_FragCoord.y / scale))); }'
const NAMES = ['size', 'time', 'level', 'touch', 'moving', 'up', 'dark', 'heart', 'scale']

export class Liquid {
  level = 0; target = 0; moving = false; sending = false
  #touched = -1e9; #flow = 0; #gl; #at
  constructor(canvas, eachFrame) {
    this.canvas = canvas
    this.still = matchMedia('(prefers-reduced-motion: reduce)'); this.dark = matchMedia('(prefers-color-scheme: dark)')
    this.#start()
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.#gl = null })
    canvas.addEventListener('webglcontextrestored', () => this.#start())
    let last = 0
    const frame = ms => {
      const time = ms / 1000, ease = 1 - Math.exp(-Math.min(.1, time - last) * 9)
      this.level += (this.target - this.level) * ease
      this.#flow += ((this.moving && !this.still.matches ? 1 : 0) - this.#flow) * ease
      last = time
      this.#draw(time)
      eachFrame(this.still.matches ? 0 : this.level, time)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }
  touch() { this.#touched = performance.now() / 1000 }

  #start() {
    const gl = this.canvas.getContext('webgl', { alpha: true, antialias: false, depth: false })
    if (!gl) return // everything still works, only without the liquid
    const program = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'], [gl.FRAGMENT_SHADER, HEAD + BODY + MAIN]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) return console.error('liquid', gl.getShaderInfoLog(shader))
    }
    gl.linkProgram(program); gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const p = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0)
    this.#at = Object.fromEntries(NAMES.map(n => [n, gl.getUniformLocation(program, n)]))
    this.#gl = gl
  }

  #draw(time) {
    const { canvas } = this, gl = this.#gl, still = this.still.matches
    if (!gl) return
    const w = canvas.clientWidth, h = canvas.clientHeight, scale = Math.min(2, devicePixelRatio || 1), at = this.#at
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale) }
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform2f(at.size, w, h); gl.uniform1f(at.scale, scale)
    gl.uniform1f(at.time, still ? 0 : time % 3600); gl.uniform1f(at.level, this.level)
    gl.uniform1f(at.touch, still ? 99 : Math.min(99, time - this.#touched))
    gl.uniform1f(at.moving, this.#flow); gl.uniform1f(at.up, this.sending ? 1 : 0); gl.uniform1f(at.dark, this.dark.matches ? 1 : 0)
    gl.uniform1f(at.heart, (h - 230) / 2 - 80)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
}
