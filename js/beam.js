// The light behind the page. It is decoration: without WebGL the CSS background stays.
const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAGMENT = `precision highp float;
uniform vec2 res; uniform float t, horizon, power;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){return noise(p)*.55+noise(p*2.1+7.)*.3+noise(p*4.3+3.)*.15;}
float light(vec2 p,float split){
  float R=2.6, d=length(p+vec2(0.,R))-R;
  float above=smoothstep(-.004,.004,d);
  float x=abs(p.x+split*(.0012+.009*max(p.y,0.)));
  float w=(.005+.008*power)*(1.+max(p.y,0.)*1.4);
  float mist=fbm(vec2(p.x*5.+t*.05,p.y*2.2+t*.22));
  float core=pow(w/(x+w),1.35)*(1.+.5*power);
  float halo=exp(-x*(7.-3.*power))*(.1+.3*power)*(.35+1.1*mist);
  float rim=exp(-abs(d)*(d>0.?34.:130.))*exp(-p.x*p.x*(2.6-1.5*power))*(.6+.6*power);
  float land=exp(-length(p*vec2(1.,2.4))*(9.-3.*power))*(.5+.7*power);
  float sheen=(1.-above)*exp(d*9.)*exp(-p.x*p.x*7.)*(.1+.12*power);
  return (core+halo)*above+rim+land*(.35+.65*above)+sheen;}
void main(){
  vec2 p=(gl_FragCoord.xy-vec2(.5*res.x,horizon))/min(res.y,res.x*1.3);
  vec3 l=vec3(light(p,-1.),light(p,0.),light(p,1.));
  vec3 c=vec3(.0223,.02875,.0485)+l*vec3(.42,.78,1.);
  c+=vec3(.5,.22,.1)*pow(l.r,2.)*.35;
  c=1.-exp(-c*1.25);
  c+=(hash(gl_FragCoord.xy+t)-.5)/160.;
  gl_FragColor=vec4(c,1.);}`;
const SCALE = 0.6; // soft light does not need every pixel
const SLOW_FRAME_MS = 40;

function build(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'a'), 2, gl.FLOAT, false, 0, 0);
  return Object.fromEntries(['res', 't', 'horizon', 'power'].map((n) => [n, gl.getUniformLocation(program, n)]));
}

export function createBeam(canvas) {
  const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
  const at = gl && build(gl);
  if (!at) { canvas.hidden = true; return { landOn() {}, setPower() {} }; }
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let target = null;
  let goal = 0.15;
  let power = 0.15;
  let horizon = null;
  let slow = 0;
  let last = 0;
  let queued = false;
  let frozen = false; // set when the computer cannot keep up

  const goalHorizon = () => (target ? target.getBoundingClientRect().top - canvas.getBoundingClientRect().top - 6 : canvas.clientHeight * 0.4);
  const visible = () => canvas.getBoundingClientRect().bottom > 0 && document.visibilityState === 'visible';
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(frame); } };

  function frame(now) {
    queued = false;
    if (!visible()) return;
    const calm = frozen || still.matches;
    const dt = Math.min(now - last, 100);
    slow = last && now - last > SLOW_FRAME_MS && now - last < 1000 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 30) frozen = true;
    last = now;
    const ease = calm || horizon === null ? 1 : 1 - Math.exp(-dt / 260);
    horizon = (horizon ?? goalHorizon()) + (goalHorizon() - (horizon ?? goalHorizon())) * ease;
    power += (goal - power) * ease;
    const w = Math.round(canvas.clientWidth * SCALE);
    const h = Math.round(canvas.clientHeight * SCALE);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    gl.uniform2f(at.res, w, h);
    gl.uniform1f(at.t, calm ? 8 : (now / 1000) % 1000);
    gl.uniform1f(at.horizon, h - horizon * SCALE);
    gl.uniform1f(at.power, power);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!calm) queue();
  }
  for (const name of ['resize', 'scroll']) addEventListener(name, queue, { passive: true });
  document.addEventListener('visibilitychange', queue);
  new ResizeObserver(queue).observe(document.body);
  queue();
  return {
    landOn(element) { target = element; queue(); },
    setPower(value) { goal = value; queue(); },
  };
}
