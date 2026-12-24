// WebGL behind the playable home page: the satin ground and Avalisa's film. Both are
// decoration. Without WebGL the satin is a flat colour and the still picture stays.

function program(gl, fragment) {
  const shader = (type, source) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, 'attribute vec2 a;varying vec2 u;void main(){u=a*.5+.5;gl_Position=vec4(a,0.,1.);}'));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(p, 'a');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  return p;
}

const webgl = (canvas, options) => { try { return canvas.getContext('webgl', options); } catch { return null; } };

const SATIN = `precision highp float;varying vec2 u;uniform float t,a;uniform vec2 m;uniform vec4 p;
float h(vec2 q){float f=0.;q+=.35*vec2(sin(q.y*1.3+t*.21),cos(q.x*1.1-t*.17));f+=sin(q.x*1.9+q.y*1.2+t*.25);f+=.6*sin(q.x*3.1-q.y*1.7-t*.19+f);f+=.35*sin(q.y*4.3+q.x*1.5+f*1.6+t*.3);f+=.16*sin(q.x*7.+q.y*5.+f*2.4);return f*.5;}
float H(vec2 q){vec2 e=q-vec2(m.x*a,m.y);float k=h(q)-.55*exp(-dot(e,e)*3.5);float d=distance(q,vec2(p.x*a,p.y));k+=p.z*.16*sin(d*15.-p.w*11.)*exp(-d*1.5)*exp(-p.w*2.2);return k;}
void main(){vec2 q=vec2(u.x*a,u.y);float s=.012;float c=H(q);vec3 n=normalize(vec3(c-H(q+vec2(s,0.)),c-H(q+vec2(0.,s)),s*2.6));vec3 l=normalize(vec3(-.45,.6,.75));float d=max(dot(n,l),0.);float g=pow(max(dot(reflect(-l,n),vec3(0.,0.,1.)),0.),9.);
vec3 k=mix(vec3(.765,.565,.435),vec3(.925,.755,.63),smoothstep(.05,.95,d));k+=vec3(.12,.115,.105)*g;gl_FragColor=vec4(k,1.);}`;

// The cloth dips under the pointer and ripples with each result.
export function createSatin(canvas, area) {
  const gl = webgl(canvas, { antialias: false });
  const p = gl && program(gl, SATIN);
  if (!p) return { draw() {}, pulse() {}, stop() {} };
  const at = (name) => gl.getUniformLocation(p, name);
  const [ut, ua, um, up] = ['t', 'a', 'm', 'p'].map(at);
  const now = { x: 0.6, y: 1.4 };
  const to = { x: 0.6, y: 1.4 };
  let ripple = [0, 0, 0, 0];
  const move = (event) => {
    const box = canvas.getBoundingClientRect();
    to.x = (event.clientX - box.left) / box.width;
    to.y = 1 - (event.clientY - box.top) / box.height;
  };
  area.addEventListener('pointermove', move);
  return {
    draw(time) {
      const box = canvas.getBoundingClientRect();
      if (!box.width) return;
      const k = Math.min(1, 820 / box.width);
      const w = Math.floor(box.width * k);
      const h = Math.floor(box.height * k);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
      now.x += (to.x - now.x) * 0.05;
      now.y += (to.y - now.y) * 0.05;
      gl.uniform1f(ut, time / 1000 + 8);
      gl.uniform1f(ua, w / h);
      gl.uniform2f(um, now.x, now.y);
      gl.uniform4f(up, ripple[0], ripple[1], ripple[2], (time - ripple[3]) / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    pulse(strength, time) { ripple = [0.72, 0.42, strength, time]; },
    stop() { area.removeEventListener('pointermove', move); },
  };
}

// The film holds colour on its left half and her cut-out on the right half. She turns to
// the screen while the bot trades and turns back when the run ends.
const TURNED = 197 / 30;
const END = 392 / 30;

export function createFilm(canvas, src, onLive) {
  const gl = webgl(canvas, { premultipliedAlpha: true, alpha: true });
  const p = gl && program(gl, 'precision mediump float;varying vec2 u;uniform sampler2D t;void main(){float x=clamp(u.x,.003,.997)*.5;vec3 c=texture2D(t,vec2(x,u.y)).rgb;float a=smoothstep(.06,.94,texture2D(t,vec2(x+.5,u.y)).g);gl_FragColor=vec4(c*a,a);}');
  if (!p) return { paint() {}, away() {}, back() {}, stop() {} };
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
    .forEach(([key, value]) => gl.texParameteri(gl.TEXTURE_2D, key, value));
  gl.viewport(0, 0, canvas.width, canvas.height);

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = src;
  let mode = 'hold';
  let shown = -1;
  let live = false;
  let broken = false;
  const play = () => video.play()?.catch?.(() => {});
  const ended = () => { video.currentTime = 0; mode = 'hold'; };
  video.addEventListener('ended', ended);
  return {
    paint() {
      if (broken || video.readyState < 2 || video.currentTime === shown) return;
      shown = video.currentTime;
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (!live) { live = true; onLive(true); }
      } catch { broken = true; onLive(false); }
      if (mode === 'away' && shown >= TURNED - 0.05) video.pause();
    },
    away() {
      if (video.currentTime > TURNED) video.currentTime = Math.max(0, 2 * TURNED - video.currentTime);
      mode = 'away';
      play();
    },
    back() {
      if (video.currentTime < TURNED) video.currentTime = Math.min(END - 0.04, 2 * TURNED - video.currentTime);
      mode = 'back';
      play();
    },
    stop() {
      video.removeEventListener('ended', ended);
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
