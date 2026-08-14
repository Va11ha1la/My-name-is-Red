/** 量每把锤的「锤头长轴」在模型空间里沿哪个轴 —— 给运行时定向用 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";

const COMPONENT = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(path) {
  const buf = readFileSync(path);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const bin = buf.subarray(20 + jsonLen + 8);
  return { json, bin };
}

function collectPoints(json, bin) {
  const parents = new Map();
  json.nodes?.forEach((node, i) => { for (const c of node.children ?? []) parents.set(c, i); });
  const worldOf = (index) => {
    const chain = []; let i = index;
    while (i !== undefined) { chain.unshift(i); i = parents.get(i); }
    const m = new THREE.Matrix4();
    for (const n of chain) {
      const node = json.nodes[n];
      const local = new THREE.Matrix4();
      if (node.matrix) local.fromArray(node.matrix);
      else local.compose(
        new THREE.Vector3().fromArray(node.translation ?? [0,0,0]),
        new THREE.Quaternion().fromArray(node.rotation ?? [0,0,0,1]),
        new THREE.Vector3().fromArray(node.scale ?? [1,1,1]));
      m.multiply(local);
    }
    return m;
  };
  const readAcc = (index) => {
    const acc = json.accessors[index];
    const view = json.bufferViews[acc.bufferView];
    const offset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    return new COMPONENT[acc.componentType](bin.buffer, bin.byteOffset + offset, acc.count * PER[acc.type]);
  };
  const out = []; const v = new THREE.Vector3();
  json.nodes?.forEach((node, index) => {
    if (node.mesh === undefined) return;
    const m = worldOf(index);
    for (const prim of json.meshes[node.mesh].primitives ?? []) {
      if (prim.attributes?.POSITION === undefined) continue;
      const pos = readAcc(prim.attributes.POSITION);
      for (let i = 0; i < pos.length; i += 3) {
        v.set(pos[i], pos[i+1], pos[i+2]).applyMatrix4(m);
        out.push(v.x, v.y, v.z);
      }
    }
  });
  return Float64Array.from(out);
}

const SCENES = ["altar","arena","belfry","torii","bridge","garden","snowfield","bones"];
console.log("锤子        主轴  锤头长轴(模型空间)     说明");
for (const s of SCENES) {
  const { json, bin } = readGlb(resolve(import.meta.dirname, `../public/models/bosses/hammer-${s}.glb`));
  const pts = collectPoints(json, bin);
  let lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
  for (let i=0;i<pts.length;i+=3) for (let c=0;c<3;c++) { const x=pts[i+c]; if(x<lo[c])lo[c]=x; if(x>hi[c])hi[c]=x; }
  const size=[hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]];
  const k=size.indexOf(Math.max(...size));
  const len=size[k], a=lo[k], o1=(k+1)%3, o2=(k+2)%3;
  // 锤头端(t>0.75)的点，去主轴分量后做主成分
  const hpts=[];
  let c1=0,c2=0,n=0;
  for (let i=0;i<pts.length;i+=3){
    const t=(pts[i+k]-a)/len;
    if (t<0.75) continue;
    const p1=pts[i+o1], p2=pts[i+o2];
    c1+=p1; c2+=p2; n++; hpts.push(p1,p2);
  }
  c1/=n; c2/=n;
  let s11=0,s12=0,s22=0;
  for (let i=0;i<hpts.length;i+=2){
    const x=hpts[i]-c1, y=hpts[i+1]-c2;
    s11+=x*x; s12+=x*y; s22+=y*y;
  }
  // 2x2 协方差主方向
  const ang=0.5*Math.atan2(2*s12, s11-s22);
  const ex=Math.cos(ang), ey=Math.sin(ang);
  const v1="XYZ"[o1], v2="XYZ"[o2];
  // 哪个分量的贡献大就报哪个轴（近似）
  const useX = Math.abs(ex)>Math.abs(ey) ? v1 : v2;
  console.log(`${s.padEnd(11)} ${"XYZ"[k]}    ${useX} 轴 ±1       (主分量方向角 ${(ang*180/Math.PI).toFixed(0)}°)  n=${n}`);
}
