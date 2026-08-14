import * as THREE from "three";

/**
 * ShaderToy source ports used by the chapter-loading screen.
 *
 * The bodies below intentionally retain the original algorithms and march counts.
 * Only the ShaderToy host uniforms/main() wrapper and two deterministic local
 * initializers were added. See THIRD_PARTY_SHADERS.md for authors and licenses.
 */

const VERTEX = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const PORTAL_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HEADER = /* glsl */ `
  precision highp float;
  uniform vec3 iResolution;
  uniform float iTime;
  uniform vec4 iMouse;
  uniform vec3 uInk;
  uniform vec3 uPaper;
  uniform vec3 uRed;
  uniform vec3 uRedDark;
`;

// Base warp fBM — trinketMage, https://www.shadertoy.com/view/tdG3Rd
const WARP_SOURCE = String.raw`
float colormap_red(float x) {
    if (x < 0.0) {
        return 54.0 / 255.0;
    } else if (x < 20049.0 / 82979.0) {
        return (829.79 * x + 54.51) / 255.0;
    } else {
        return 1.0;
    }
}

float colormap_green(float x) {
    if (x < 20049.0 / 82979.0) {
        return 0.0;
    } else if (x < 327013.0 / 810990.0) {
        return (8546482679670.0 / 10875673217.0 * x - 2064961390770.0 / 10875673217.0) / 255.0;
    } else if (x <= 1.0) {
        return (103806720.0 / 483977.0 * x + 19607415.0 / 483977.0) / 255.0;
    } else {
        return 1.0;
    }
}

float colormap_blue(float x) {
    if (x < 0.0) {
        return 54.0 / 255.0;
    } else if (x < 7249.0 / 82979.0) {
        return (829.79 * x + 54.51) / 255.0;
    } else if (x < 20049.0 / 82979.0) {
        return 127.0 / 255.0;
    } else if (x < 327013.0 / 810990.0) {
        return (792.02249341361393720147485376583 * x - 64.364790735602331034989206222672) / 255.0;
    } else {
        return 1.0;
    }
}

vec4 colormap(float x) {
    return vec4(colormap_red(x), colormap_green(x), colormap_blue(x), 1.0);
}

float rand(vec2 n) {
    return fract(sin(dot(n, vec2(12.9898, 4.1414))) * 43758.5453);
}

float noise(vec2 p){
    vec2 ip = floor(p);
    vec2 u = fract(p);
    u = u*u*(3.0-2.0*u);
    float res = mix(
        mix(rand(ip),rand(ip+vec2(1.0,0.0)),u.x),
        mix(rand(ip+vec2(0.0,1.0)),rand(ip+vec2(1.0,1.0)),u.x),u.y);
    return res*res;
}

const mat2 mtx = mat2( 0.80,  0.60, -0.60,  0.80 );

float fbm( vec2 p )
{
    float f = 0.0;
    f += 0.500000*noise( p + iTime  ); p = mtx*p*2.02;
    f += 0.031250*noise( p ); p = mtx*p*2.01;
    f += 0.250000*noise( p ); p = mtx*p*2.03;
    f += 0.125000*noise( p ); p = mtx*p*2.01;
    f += 0.062500*noise( p ); p = mtx*p*2.04;
    f += 0.015625*noise( p + sin(iTime) );
    return f/0.96875;
}

float pattern( in vec2 p )
{
    return fbm( p + fbm( p + fbm( p ) ) );
}

void mainImage( out vec4 fragColor, in vec2 fragCoord )
{
    vec2 uv = fragCoord/iResolution.x;
    float shade = pattern(uv);
    fragColor = vec4(colormap(shade).rgb, shade);
}
`;

// Blue Red Shiny 2 — diatribes, https://www.shadertoy.com/view/7cjGRR
const SHINY_SOURCE = String.raw`
#define T (sin(iTime*.6)*16.+iTime*1e2)
vec3 P(float z) { return vec3(cos(z*.011)*16.+cos(z*.012)*24., cos(z*.01)*4., z); }
#define R(a) mat2(cos(a+vec4(0,33,11,0)))
#define N normalize

float boxen(vec3 p) {
    p = abs(fract(p/2e1)*2e1 - 1e1) - 1.;
    return min(p.x, min(p.y, p.z));
}

vec4 lights;
float map(vec3 p) {
    vec3 q = P(p.z);
    float m, g = q.y-p.y + 6.;
    m = boxen(p);
    p.xy -= q.xy;
    float red,blue;
    float e = min(red=length(p.xy - sin(p.z / 12. + vec2(0, 1.3))*12.) - 1.,
                  blue=length(p.xy - sin(p.z / 16. + vec2(0, .7))*16.) - 2.);
    lights += vec4(1e1,2,1,0)/(.1+abs(red));
    lights += vec4(1,2,1e1,0)/(.1+abs(blue)/1e1);
    p = abs(p);
    float tex = abs(length(sin(p*cos(p.yzx/3e1)*4.)/(p*4.)));
    float tun = min(32.-p.x - p.y, 24.-p.y);
    float d = max(min(m, g), tun)-tex;
    return min(e, d);
}

void mainImage(out vec4 o, in vec2 u) {
    float i=0.,s=0.,d=0.;
    vec3 r = iResolution;
    u = (u-r.xy/2.)/r.y;
    u.y -=.2;
    o = vec4(0);
    vec3 p = P(T),ro=p,
         Z = N(P(T+2.) - p),
         X = N(vec3(Z.z,0,-Z)),
         D = N(vec3(R(sin(T*.005)*.4)*u, 1) * mat3(-X, cross(X, Z), Z));
    for(; i++ < 1e2;)
        p = ro + D * d,
        d += s = map(p)*.8,
        o += lights + 1./max(s, .01);

    const float h = 0.005;
    const vec2 k = vec2(1,-1);
    vec3 n = N(k.xyy*map(p + k.xyy*h) +
               k.yyx*map(p + k.yyx*h) +
               k.yxy*map(p + k.yxy*h) +
               k.xxx*map(p + k.xxx*h));
    o *= (.1 + max(dot(n, -D), 0.));

    vec4 ref=vec4(0.);
    lights = vec4(0);
    for(p += n*.05, D = reflect(D, n), s=i=0.; i++<5e1; )
        p += D*s,
        s = map(p)*.8,
        ref += lights + 1./max(s, .01);

    o += o*ref;
    o = tanh(o / 1e9 * exp(vec4(1e1,2,1,0)*d/5e2));
}
`;

// Protean clouds — nimitz, https://www.shadertoy.com/view/3l23Rh
const CLOUD_SOURCE = String.raw`
mat2 rot(in float a){float c = cos(a), s = sin(a);return mat2(c,s,-s,c);}
const mat3 m3 = mat3(0.33338, 0.56034, -0.71817, -0.87887, 0.32651, -0.15323, 0.15162, 0.69596, 0.61339)*1.93;
float mag2(vec2 p){return dot(p,p);}
float linstep(in float mn, in float mx, in float x){ return clamp((x - mn)/(mx - mn), 0., 1.); }
float prm1 = 0.;
vec2 bsMo = vec2(0);

vec2 disp(float t){ return vec2(sin(t*0.22)*1., cos(t*0.175)*1.)*2.; }

vec2 map(vec3 p)
{
    vec3 p2 = p;
    p2.xy -= disp(p.z).xy;
    p.xy *= rot(sin(p.z+iTime)*(0.1 + prm1*0.05) + iTime*0.09);
    float cl = mag2(p2.xy);
    float d = 0.;
    p *= .61;
    float z = 1.;
    float trk = 1.;
    float dspAmp = 0.1 + prm1*0.2;
    for(int i = 0; i < 5; i++)
    {
        p += sin(p.zxy*0.75*trk + iTime*trk*.8)*dspAmp;
        d -= abs(dot(cos(p), sin(p.yzx))*z);
        z *= 0.57;
        trk *= 1.4;
        p = p*m3;
    }
    d = abs(d + prm1*3.)+ prm1*.3 - 2.5 + bsMo.y;
    return vec2(d + cl*.2 + 0.25, cl);
}

vec4 render( in vec3 ro, in vec3 rd, float time )
{
    vec4 rez = vec4(0);
    const float ldst = 8.;
    vec3 lpos = vec3(disp(time + ldst)*0.5, time + ldst);
    float t = 1.5;
    float fogT = 0.;
    for(int i=0; i<130; i++)
    {
        if(rez.a > 0.99)break;
        vec3 pos = ro + t*rd;
        vec2 mpv = map(pos);
        float den = clamp(mpv.x-0.3,0.,1.)*1.12;
        float dn = clamp((mpv.x + 2.),0.,3.);
        vec4 col = vec4(0);
        if (mpv.x > 0.6)
        {
            col = vec4(sin(vec3(5.,0.4,0.2) + mpv.y*0.1 +sin(pos.z*0.4)*0.5 + 1.8)*0.5 + 0.5,0.08);
            col *= den*den*den;
            col.rgb *= linstep(4.,-2.5, mpv.x)*2.3;
            float dif = clamp((den - map(pos+.8).x)/9., 0.001, 1. );
            dif += clamp((den - map(pos+.35).x)/2.5, 0.001, 1. );
            col.xyz *= den*(vec3(0.005,.045,.075) + 1.5*vec3(0.033,0.07,0.03)*dif);
        }
        float fogC = exp(t*0.2 - 2.2);
        col.rgba += vec4(0.06,0.11,0.11, 0.1)*clamp(fogC-fogT, 0., 1.);
        fogT = fogC;
        rez = rez + col*(1. - rez.a);
        t += clamp(0.5 - dn*dn*.05, 0.09, 0.3);
    }
    return clamp(rez, 0.0, 1.0);
}

float getsat(vec3 c)
{
    float mi = min(min(c.x, c.y), c.z);
    float ma = max(max(c.x, c.y), c.z);
    return (ma - mi)/(ma+ 1e-7);
}

vec3 iLerp(in vec3 a, in vec3 b, in float x)
{
    vec3 ic = mix(a, b, x) + vec3(1e-6,0.,0.);
    float sd = abs(getsat(ic) - mix(getsat(a), getsat(b), x));
    vec3 dir = normalize(vec3(2.*ic.x - ic.y - ic.z, 2.*ic.y - ic.x - ic.z, 2.*ic.z - ic.y - ic.x));
    float lgt = dot(vec3(1.0), ic);
    float ff = dot(dir, normalize(ic));
    ic += 1.5*dir*sd*ff*lgt;
    return clamp(ic,0.,1.);
}

void mainImage( out vec4 fragColor, in vec2 fragCoord )
{
    vec2 q = fragCoord.xy/iResolution.xy;
    vec2 p = (gl_FragCoord.xy - 0.5*iResolution.xy)/iResolution.y;
    bsMo = (iMouse.xy - 0.5*iResolution.xy)/iResolution.y;
    float time = iTime*3.;
    vec3 ro = vec3(0,0,time);
    ro += vec3(sin(iTime)*0.5,sin(iTime*1.)*0.,0);
    float dspAmp = .85;
    ro.xy += disp(ro.z)*dspAmp;
    float tgtDst = 3.5;
    vec3 target = normalize(ro - vec3(disp(time + tgtDst)*dspAmp, time + tgtDst));
    ro.x -= bsMo.x*2.;
    vec3 rightdir = normalize(cross(target, vec3(0,1,0)));
    vec3 updir = normalize(cross(rightdir, target));
    rightdir = normalize(cross(updir, target));
    vec3 rd=normalize((p.x*rightdir + p.y*updir)*1. - target);
    rd.xy *= rot(-disp(time + 3.5).x*0.2 + bsMo.x);
    prm1 = smoothstep(-0.4, 0.4,sin(iTime*0.3));
    vec4 scn = render(ro, rd, time);
    vec3 col = scn.rgb;
    col = iLerp(col.bgr, col.rgb, clamp(1.-prm1,0.05,1.));
    col = pow(col, vec3(.55,0.65,0.6))*vec3(1.,.97,.9);
    col *= pow(16.0*q.x*q.y*(1.0-q.x)*(1.0-q.y), 0.12)*0.7+0.3;
    fragColor = vec4(col, 1.0);
}
`;

// HellFire — sandefjord, https://www.shadertoy.com/view/fftSzN
const FIRE_SOURCE = String.raw`
float e(vec2 a){
    a=fract(a*vec2(123.34,456.21)),a+=dot(a,a+55.4);
    return fract(a.x*a.y);
}
float j(vec2 a){
    vec2 c=floor(a),f=fract(a),g=f*f*(3.-2.*f);
    float h=e(c),b=e(c+vec2(1.,0.)),i=e(c+vec2(0.,1.)),k=e(c+vec2(1.));
    return mix(mix(h,b,g.x),mix(i,k,g.x),g.y);
}
float d(vec2 a){
    float g=0.,h=.6,i=1.;
    for(int c=0;c<6;c++)g+=h*j(a*i),i*=2.2,h*=.5;
    return g;
}
void mainImage(out vec4 h,in vec2 i){
    vec2 c=(i-.5*iResolution.xy)/min(iResolution.x,iResolution.y);
    c=vec2(abs(c.x),-1.0*c.y);
    c*=4.8;
    float t=iTime*.2;
    vec2 g=vec2(0.);
    g.x=d(c+vec2(0.)),g.y=d(c+vec2(1.));
    vec2 r=vec2(0.);
    r.x=d(c+g+vec2(1.7,9.2)+.15*t),r.y=d(c+g+vec2(26.9,10.4)+t);
    float f=d(c+r);
    vec3 a=vec3(0.);
    a=mix(vec3(.1,0.,0.),vec3(.2,.05,.05),clamp(f*f*4.4,0.,.4));
    a=mix(a,vec3(1.,.2,0.),clamp(pow(f,3.)*3.5,0.,1.));
    a=mix(a,vec3(1.,1.,.6),clamp(pow(f,5.)*4.3,0.,1.));
    a=a*a*2.6;
    float k=1.-dot(c,c)*.05;
    a*=clamp(k,0.,1.),h=vec4(a,1.);
}
`;

// Tunnel Cable — totetmatt, https://www.shadertoy.com/view/MfVfz3
const CABLE_SOURCE = String.raw`
#define hash(x) fract(sin(x) * 43758.5453123)
vec3 pal(float t){return .5+.5*cos(6.28*(1.*t+vec3(.0,.1,.1)));}
float stepNoise(float x, float n) {
    const float factor = 0.3;
    float i = floor(x);
    float f = x - i;
    float u = smoothstep(0.5 - factor, 0.5 + factor, f);
    float res = mix(floor(hash(i) * n), floor(hash(i + 1.) * n), u);
    res /= (n - 1.) * 0.5;
    return res - 1.;
}
vec3 path(vec3 p){
    vec3 o = vec3(0.);
    o.x += stepNoise(p.z*.05,5.)*5.;
    o.y += stepNoise(p.z*.07,3.975)*5.;
    return o;
}
float diam2(vec2 p,float s){p=abs(p); return (p.x+p.y-s)*inversesqrt(3.);}
vec3 erot(vec3 p,vec3 ax,float t){return mix(dot(ax,p)*ax,p,cos(t))+cross(ax,p)*sin(t);}
void mainImage( out vec4 fragColor, in vec2 fragCoord )
{
    vec2 uv = (fragCoord-.5*iResolution.xy)/iResolution.y;
    vec3 col = vec3(0.);
    vec3 ro = vec3(0.,0.,-1.),rt=vec3(0.);
    ro.z+=iTime*5.;
    rt.z += iTime*5.;
    ro+=path(ro);
    rt+=path(rt);
    vec3 z = normalize(rt-ro);
    vec3 x = vec3(z.z,0.,-z.x);
    float i=0.,e=0.,g=0.;
    vec3 rd = mat3(x,cross(z,x),z)*erot(normalize(vec3(uv,1.)),vec3(0.,0.,1.),stepNoise(iTime+hash(uv.x*uv.y*iTime)*.05,6.));
    for(;i++<99.;){
        vec3 p= ro+rd*g;
        p-=path(p);
        float r = 0.;
        vec3 pp=p;
        float sc=1.;
        for(float j=0.;j++<4.;){
            r = clamp(r+abs(dot(sin(pp*3.),cos(pp.yzx*2.))*.3-.1)/sc,-.5,.5);
            pp=erot(pp,normalize(vec3(.1,.2,.3)),.785+j);
            pp+=pp.yzx+j*50.;
            sc*=1.5;
            pp*=1.5;
        }
        float h = abs(diam2(p.xy,7.))-3.-r;
        p=erot(p,vec3(0.,0.,1.),path(p).x*.5+p.z*.2);
        float t = length(abs(p.xy)-.5)-.1;
        h= min(t,h);
        g+=e=max(.001,t==h ?abs(h):(h));
        col +=(t==h ?vec3(.3,.2,.1)*(100.*exp(-20.*fract(p.z*.25+iTime)))*mod(floor(p.z*4.)+mod(floor(p.y*4.),2.),2.) :vec3(.1))*.0325/exp(i*i*e);
    }
    col = mix(col,vec3(.9,.9,1.1),1.-exp(-.01*g*g*g));
    fragColor = vec4(col,1.0);
}
`;

const PALETTE_WRAPPER = /* glsl */ `
  vec3 gamePalette(vec3 source) {
    float l = clamp(dot(source, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float heat = clamp(max(source.r, source.b * 0.72) + l * 0.35, 0.0, 1.0);
    vec3 color = mix(uInk, uRedDark, smoothstep(0.025, 0.28, l));
    color = mix(color, uRed, smoothstep(0.18, 0.72, heat));
    color = mix(color, uPaper, smoothstep(0.68, 1.0, l));
    return color;
  }
`;

/* 7cjGRR 原作刻意用红、蓝两根光轨对照。游戏的过关语言只有朱红、墨黑、
 * 纸白三档，所以这里不能只给画面乘一个红色 tint —— 那会让蓝轨继续以紫色
 * 混进高光。先把红蓝两路都折叠成 energy，再重建同一套朱红高光层次。 */
const SHINY_PALETTE_WRAPPER = /* glsl */ `
  vec3 gamePalette(vec3 source) {
    float l = clamp(dot(source, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float energy = clamp(max(source.r, source.b) + source.g * 0.18, 0.0, 1.0);
    float beam = pow(clamp(l * 0.55 + energy * 0.45, 0.0, 1.0), 0.9);
    vec3 color = mix(uInk, uRedDark, smoothstep(0.015, 0.18, beam));
    color = mix(color, uRed, smoothstep(0.16, 0.66, beam));
    color = mix(color, uPaper, smoothstep(0.90, 1.0, l));
    return color;
  }
`;

/* Protean Clouds 的雾积分让中间亮度覆盖大半画面；直接套通用调色会把所有
 * 中灰都推成纯红，丢掉原作最重要的体积层次。先压缩中间调，再分别映射墨黑、
 * 暗朱、亮红和纸白，高光与深洞都保留。 */
const CLOUD_PALETTE_WRAPPER = /* glsl */ `
  vec3 gamePalette(vec3 source) {
    float l = clamp(dot(source, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    float shaped = pow(l, 1.85);
    float chroma = max(source.r, max(source.g, source.b));
    vec3 color = mix(uInk, uRedDark, smoothstep(0.10, 0.36, shaped));
    color = mix(color, uRed, smoothstep(0.34, 0.72, shaped + chroma * 0.12));
    color = mix(color, uPaper, smoothstep(0.76, 0.98, shaped));
    return color;
  }
`;

function paletteFor(recolor) {
  if (recolor === "cloud") return CLOUD_PALETTE_WRAPPER;
  if (recolor === "shiny") return SHINY_PALETTE_WRAPPER;
  return recolor ? PALETTE_WRAPPER : "";
}

function wrapped(source, recolor = false) {
  const palette = paletteFor(recolor);
  return `${HEADER}\n${palette}\n${source}\n` + /* glsl */ `
    void main() {
      vec4 color = vec4(0.0);
      mainImage(color, gl_FragCoord.xy);
      ${recolor ? "color.rgb = gamePalette(color.rgb);" : ""}
      gl_FragColor = vec4(color.rgb, 1.0);
    }
  `;
}

const SPECS = {
  warp: { id: "tdG3Rd", source: WARP_SOURCE, scale: 0.82, recolor: false },
  shiny: { id: "7cjGRR", source: SHINY_SOURCE, scale: 0.58, recolor: "shiny" },
  // 130 次步进且每步最多再算两次 5 层体积场；只降内部分辨率，不砍算法。
  cloud: { id: "3l23Rh", source: CLOUD_SOURCE, scale: 0.36, recolor: "cloud" },
  fire: { id: "fftSzN", source: FIRE_SOURCE, scale: 0.78, recolor: true },
  cable: { id: "MfVfz3", source: CABLE_SOURCE, scale: 0.54, recolor: true },
};

export function createShadertoyTransitions() {
  const result = {};
  for (const [name, spec] of Object.entries(SPECS)) {
    const material = new THREE.ShaderMaterial({
      name: `transition-${spec.id}`,
      uniforms: {
        iResolution: { value: new THREE.Vector3(1, 1, 1) },
        iTime: { value: 0 },
        iMouse: { value: new THREE.Vector4(0, 0, 0, 0) },
        uInk: { value: new THREE.Color(0x090909) },
        uPaper: { value: new THREE.Color(0xf2efe9) },
        uRed: { value: new THREE.Color(0xe0301e) },
        uRedDark: { value: new THREE.Color(0x4f0806) },
      },
      vertexShader: VERTEX,
      fragmentShader: wrapped(spec.source, spec.recolor),
      depthTest: false,
      depthWrite: false,
      transparent: false,
      toneMapped: false,
    });
    result[name] = { ...spec, material };
  }
  return result;
}

/**
 * 把同一份 ShaderToy 程序放进世界空间出口平面。
 * 仅把 fragCoord 从屏幕坐标改为网格 UV，并裁成圆形；算法体本身不降步数。
 */
export function createShadertoyPortalMaterial(name = "cable") {
  const spec = SPECS[name] ?? SPECS.cable;
  const palette = paletteFor(spec.recolor);
  // Protean Clouds 有一处直接读 gl_FragCoord；世界平面必须服从传入的局部坐标。
  const localSource = spec.source.replaceAll("gl_FragCoord.xy", "fragCoord");
  const grade = spec.recolor ? "color.rgb = gamePalette(color.rgb);" : "";
  const fragmentShader = `${HEADER}\n${palette}\n${localSource}\n` + /* glsl */ `
    varying vec2 vUv;
    uniform float uOpen;
    void main() {
      vec4 color = vec4(0.0);
      mainImage(color, vUv * iResolution.xy);
      ${grade}
      float radius = length((vUv - 0.5) * 2.0);
      float mask = 1.0 - smoothstep(0.94, 1.0, radius);
      if (mask <= 0.001) discard;
      gl_FragColor = vec4(color.rgb, mask * uOpen);
    }
  `;

  return new THREE.ShaderMaterial({
    name: `portal-${spec.id}`,
    uniforms: {
      iResolution: { value: new THREE.Vector3(512, 512, 1) },
      iTime: { value: 0 },
      iMouse: { value: new THREE.Vector4(0, 0, 0, 0) },
      uOpen: { value: 0 },
      uInk: { value: new THREE.Color(0x090909) },
      uPaper: { value: new THREE.Color(0xf2efe9) },
      uRed: { value: new THREE.Color(name === "fire" ? 0xf03a1e : 0xd31f16) },
      uRedDark: { value: new THREE.Color(name === "fire" ? 0x5f0904 : 0x350504) },
    },
    vertexShader: PORTAL_VERTEX,
    fragmentShader,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}
