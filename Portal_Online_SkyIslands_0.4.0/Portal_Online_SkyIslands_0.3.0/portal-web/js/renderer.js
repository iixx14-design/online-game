const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uViewProjection;
uniform mat4 uModel;
varying vec3 vNormal;
varying vec3 vWorldPosition;
void main() {
  vec4 worldPosition = uModel * vec4(aPosition, 1.0);
  gl_Position = uViewProjection * worldPosition;
  vNormal = normalize(mat3(uModel) * aNormal);
  vWorldPosition = worldPosition.xyz;
}`;
const FRAGMENT_SHADER = `
precision mediump float;
uniform vec4 uColor;
uniform vec3 uCameraPosition;
varying vec3 vNormal;
varying vec3 vWorldPosition;
void main() {
  vec3 n = normalize(vNormal + vec3(0.0001));
  vec3 lightDirection = normalize(vec3(-0.45, 0.85, 0.42));
  float diffuse = max(dot(n, lightDirection), 0.0);
  vec3 viewDirection = normalize(uCameraPosition - vWorldPosition);
  float rim = pow(1.0 - max(dot(n, viewDirection), 0.0), 2.2) * 0.10;
  float lighting = 0.48 + diffuse * 0.62;
  vec3 litColor = uColor.rgb * lighting + rim;
  float fog = smoothstep(48.0, 145.0, distance(uCameraPosition, vWorldPosition));
  vec3 sky = vec3(0.47, 0.68, 0.82);
  gl_FragColor = vec4(mix(litColor, sky, fog), uColor.a);
}`;

function shader(gl, type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(s) || 'Unknown shader error';
    gl.deleteShader(s);
    throw new Error(`Portal WebGL shader error: ${message}`);
  }
  return s;
}
function program(gl) {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(p, shader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.bindAttribLocation(p, 0, 'aPosition');
  gl.bindAttribLocation(p, 1, 'aNormal');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Portal WebGL link error: ${gl.getProgramInfoLog(p)}`);
  return { handle: p, vp: gl.getUniformLocation(p, 'uViewProjection'), model: gl.getUniformLocation(p, 'uModel'), color: gl.getUniformLocation(p, 'uColor'), camera: gl.getUniformLocation(p, 'uCameraPosition') };
}
function mat4() { return new Float32Array(16); }
function identity(o) { o.fill(0); o[0] = o[5] = o[10] = o[15] = 1; return o; }
function multiply(o, a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  o.set(out); return o;
}
function translate(x, y, z) { const m = identity(mat4()); m[12] = x; m[13] = y; m[14] = z; return m; }
function scale(x, y, z) { const m = identity(mat4()); m[0] = x; m[5] = y; m[10] = z; return m; }
function rotateX(a) { const m = identity(mat4()), c = Math.cos(a), s = Math.sin(a); m[5]=c; m[6]=s; m[9]=-s; m[10]=c; return m; }
function rotateY(a) { const m = identity(mat4()), c = Math.cos(a), s = Math.sin(a); m[0]=c; m[2]=-s; m[8]=s; m[10]=c; return m; }
function rotateZ(a) { const m = identity(mat4()), c = Math.cos(a), s = Math.sin(a); m[0]=c; m[1]=s; m[4]=-s; m[5]=c; return m; }
function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  out.fill(0); out[0] = f / aspect; out[5] = f; out[10] = (far + near) * nf; out[11] = -1; out[14] = 2 * far * near * nf; return out;
}
function lookAt(out, eye, center, up) {
  let zx = eye[0]-center[0], zy=eye[1]-center[1], zz=eye[2]-center[2];
  let len=Math.hypot(zx,zy,zz)||1; zx/=len;zy/=len;zz/=len;
  let xx=up[1]*zz-up[2]*zy, xy=up[2]*zx-up[0]*zz, xz=up[0]*zy-up[1]*zx;
  len=Math.hypot(xx,xy,xz)||1;xx/=len;xy/=len;xz/=len;
  const yx=zy*xz-zz*xy, yy=zz*xx-zx*xz, yz=zx*xy-zy*xx;
  out[0]=xx;out[1]=yx;out[2]=zx;out[3]=0;
  out[4]=xy;out[5]=yy;out[6]=zy;out[7]=0;
  out[8]=xz;out[9]=yz;out[10]=zz;out[11]=0;
  out[12]=-(xx*eye[0]+xy*eye[1]+xz*eye[2]);
  out[13]=-(yx*eye[0]+yy*eye[1]+yz*eye[2]);
  out[14]=-(zx*eye[0]+zy*eye[1]+zz*eye[2]); out[15]=1;
  return out;
}
function cubeData() {
  const faces = [
    [[0,0,1],[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]],
    [[0,0,-1],[.5,-.5,-.5],[-.5,-.5,-.5],[-.5,.5,-.5],[.5,-.5,-.5],[-.5,.5,-.5],[.5,.5,-.5]],
    [[1,0,0],[.5,-.5,.5],[.5,-.5,-.5],[.5,.5,-.5],[.5,-.5,.5],[.5,.5,-.5],[.5,.5,.5]],
    [[-1,0,0],[-.5,-.5,-.5],[-.5,-.5,.5],[-.5,.5,.5],[-.5,-.5,-.5],[-.5,.5,.5],[-.5,.5,-.5]],
    [[0,1,0],[-.5,.5,.5],[.5,.5,.5],[.5,.5,-.5],[-.5,.5,.5],[.5,.5,-.5],[-.5,.5,-.5]],
    [[0,-1,0],[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5]]
  ];
  const data=[];
  for (const [normal,...points] of faces) for (const p of points) data.push(...p,...normal);
  return new Float32Array(data);
}
function primitiveData(shape) {
  const data=[];
  const triangle=(a,b,c)=>{
    const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2];
    const vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    let n=[uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx];
    const facing=n[0]*(a[0]+b[0]+c[0])+n[1]*(a[1]+b[1]+c[1])+n[2]*(a[2]+b[2]+c[2]);
    if(facing<0){n=n.map(v=>-v);const swap=b;b=c;c=swap;}
    const length=Math.hypot(...n)||1,normal=n.map(v=>v/length);
    for(const point of [a,b,c]) data.push(...point,...normal);
  };
  const quad=(a,b,c,d)=>{triangle(a,b,c);triangle(a,c,d);};
  if(shape==='sphere') {
    const rings=14,segments=20;
    for(let y=0;y<rings;y++) for(let x=0;x<segments;x++) {
      const point=(u,v)=>{const phi=v*Math.PI,theta=u*Math.PI*2;return [.5*Math.sin(phi)*Math.cos(theta),.5*Math.cos(phi),.5*Math.sin(phi)*Math.sin(theta)];};
      const a=point(x/segments,y/rings),b=point((x+1)/segments,y/rings);
      const d=point(x/segments,(y+1)/rings),e=point((x+1)/segments,(y+1)/rings);
      triangle(a,d,b);triangle(b,d,e);
    }
  } else if(shape==='cylinder') {
    const segments=24;
    for(let i=0;i<segments;i++) {
      const a=i/segments*Math.PI*2,b=(i+1)/segments*Math.PI*2;
      const p0=[.5*Math.cos(a),-.5,.5*Math.sin(a)],p1=[.5*Math.cos(b),-.5,.5*Math.sin(b)];
      const p2=[.5*Math.cos(b),.5,.5*Math.sin(b)],p3=[.5*Math.cos(a),.5,.5*Math.sin(a)];
      quad(p0,p1,p2,p3);triangle([0,.5,0],p3,p2);triangle([0,-.5,0],p1,p0);
    }
  } else if(shape==='wedge') {
    const a=[-.5,-.5,-.5],b=[.5,-.5,-.5],c=[.5,-.5,.5],d=[-.5,-.5,.5],e=[-.5,.5,-.5],f=[-.5,.5,.5];
    quad(a,d,c,b);quad(a,e,f,d);quad(b,c,f,e);triangle(a,b,e);triangle(b,f,e);triangle(d,f,c);
  }
  return new Float32Array(data);
}
function applyMaterial(color,material) {
  const c=color.slice();
  if(material==='matte'){c[0]*=.88;c[1]*=.88;c[2]*=.88;}
  else if(material==='metal'){c[0]=Math.min(1,c[0]*1.12+.05);c[1]=Math.min(1,c[1]*1.12+.05);c[2]=Math.min(1,c[2]*1.12+.05);}
  else if(material==='neon'){c[0]=Math.min(1,c[0]*1.28+.08);c[1]=Math.min(1,c[1]*1.28+.08);c[2]=Math.min(1,c[2]*1.28+.08);}
  else if(material==='glass')c[3]=.42;
  return c;
}
function createMesh(gl, data, mode = gl.TRIANGLES) {
  const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return { buffer, count: data.length / 6, mode };
}
function terrainData(terrain) {
  const d=[];
  const {width,depth,cellSize,heights}=terrain;
  const point=(x,z)=>[(x-(width-1)*.5)*cellSize, heights[z*width+x]||0, (z-(depth-1)*.5)*cellSize];
  const norm=(a,b,c)=>{let ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];let nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx;let l=Math.hypot(nx,ny,nz)||1;return [nx/l,ny/l,nz/l];};
  const add=(p,n)=>d.push(...p,...n);
  for(let z=0;z<depth-1;z++)for(let x=0;x<width-1;x++){
    const a=point(x,z),b=point(x+1,z),c=point(x+1,z+1),e=point(x,z+1);
    let n=norm(a,b,c); add(a,n);add(b,n);add(c,n);
    n=norm(a,c,e); add(a,n);add(c,n);add(e,n);
  }
  return new Float32Array(d);
}
function lineData() {
  const d=[];
  for(let i=-32;i<=32;i++) { d.push(-32,-.485,i,0,1,0, 32,-.485,i,0,1,0); d.push(i,-.485,-32,0,1,0, i,-.485,32,0,1,0); }
  return new Float32Array(d);
}
function entityColor(entity) {
  if(Array.isArray(entity.color)&&entity.color.length===3) return [...entity.color,1];
  const n=entity.name.toLowerCase();
  if(n.includes('base')||n.includes('ground')) return [0.35,0.42,0.52,1];
  if(n.includes('purple')) return [0.49,0.33,0.86,1];
  if(n.includes('blue')) return [0.23,0.61,0.9,1];
  if(n.includes('treasure cache')) return [0.82,0.52,0.16,1];
  if(n.includes('cache lid')) return [0.96,0.72,0.26,1];
  if(n.includes('cloud bridge')) return [0.55,0.83,0.94,1];
  if(n.includes('core island')) return [0.48,0.37,0.78,1];
  if(n.includes('floating island')) return [0.28,0.58,0.40,1];
  if(n.includes('island rock')) return [0.24,0.34,0.33,1];
  if(n.includes('finish')) return [0.25,0.78,0.58,1];
  if(n.includes('platform')) return [0.35,0.55,0.78,1];
  const palette=[[.34,.66,.82,1],[.57,.43,.83,1],[.30,.72,.62,1],[.86,.57,.34,1]];
  let hash=0; for(let i=0;i<name.length;i++) hash=(hash*31+name.charCodeAt(i))>>>0;
  return palette[hash%palette.length];
}

export class PortalRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { alpha:false, antialias:true, powerPreference:'high-performance' })
      || canvas.getContext('experimental-webgl');
    if (!gl) throw new Error('This browser does not support WebGL. Try an updated version of Chrome, Edge or Safari.');
    this.gl=gl; this.program=program(gl); this.cube=createMesh(gl,cubeData()); this.grid=createMesh(gl,lineData(),gl.LINES);
    this.shapeMeshes={box:this.cube};
    this.terrainCache=new WeakMap();
    this.cameraEye=null;
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
    gl.useProgram(this.program.handle);
  }
  resize() {
    const rect=this.canvas.getBoundingClientRect();
    const ratio=Math.min(window.devicePixelRatio||1,1.8);
    const w=Math.max(1,Math.floor(rect.width*ratio)),h=Math.max(1,Math.floor(rect.height*ratio));
    if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h;}
    this.gl.viewport(0,0,w,h);
  }
  draw(mesh, vp, model, color) {
    const gl=this.gl,p=this.program;
    const transparent=color[3]<1;
    if(transparent){gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);}
    else gl.disable(gl.BLEND);
    gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buffer);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,24,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,3,gl.FLOAT,false,24,12);
    gl.uniformMatrix4fv(p.vp,false,vp);gl.uniformMatrix4fv(p.model,false,model);gl.uniform4fv(p.color,color);
    gl.drawArrays(mesh.mode,0,mesh.count);
    if(transparent){gl.depthMask(true);gl.disable(gl.BLEND);}
  }
  modelFor(position, rotation, dimensions) {
    let m=translate(position[0],position[1],position[2]);
    m=multiply(mat4(),m,rotateY(rotation[1]||0));
    m=multiply(mat4(),m,rotateX(rotation[0]||0));
    m=multiply(mat4(),m,rotateZ(rotation[2]||0));
    return multiply(mat4(),m,scale(dimensions[0],dimensions[1],dimensions[2]));
  }
  meshFor(shape) {
    const kind=['box','sphere','cylinder','wedge'].includes(shape)?shape:'box';
    if(!this.shapeMeshes[kind]) this.shapeMeshes[kind]=createMesh(this.gl,primitiveData(kind));
    return this.shapeMeshes[kind];
  }
  render(scene, player, dt, remotePlayers = []) {
    this.resize();
    const gl=this.gl, w=this.canvas.width,h=this.canvas.height;
    gl.clearColor(.47,.68,.82,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program.handle);
    const target=[player.position[0],player.position[1]+.62,player.position[2]];
    const yaw=-player.yaw,pitch=player.pitch,distance=7.2;
    const cp=Math.cos(pitch);
    const desiredEye=[target[0]+Math.sin(yaw)*distance*cp,target[1]+Math.sin(pitch)*distance,target[2]+Math.cos(yaw)*distance*cp];
    if (!this.cameraEye) this.cameraEye=[...desiredEye];
    const follow = 1 - Math.exp(-10 * Math.max(0, Math.min(dt || 0, .05)));
    for (let axis=0; axis<3; axis++) this.cameraEye[axis] += (desiredEye[axis]-this.cameraEye[axis])*follow;
    const view=lookAt(mat4(),this.cameraEye,target,[0,1,0]);
    const proj=perspective(mat4(),62*Math.PI/180,w/Math.max(1,h),.08,600);
    const vp=multiply(mat4(),proj,view);
    gl.uniform3fv(this.program.camera, this.cameraEye);
    this.draw(this.grid,vp,identity(mat4()),[.19,.28,.35,.55]);
    if(scene.terrain?.enabled){
      let cached=this.terrainCache.get(scene.terrain);
      if(!cached){cached=createMesh(gl,terrainData(scene.terrain));this.terrainCache.set(scene.terrain,cached);}
      this.draw(cached,vp,identity(mat4()),[.28,.55,.38,1]);
    }
    for(const entity of scene.entities){
      if(!entity.active||/^Spawn(?:\s+\d+)?$/i.test(entity.name)||entity.name.startsWith('Player ')) continue;
      this.draw(this.meshFor(entity.shape),vp,this.modelFor(entity.position,entity.rotation,entity.scale),applyMaterial(entityColor(entity),entity.material));
    }
    this.drawAvatar(vp,player,0);
    for (const remote of remotePlayers) {
      if (remote?.alive === false) continue;
      if (remote?.position?.length === 3 && remote.position.every(Number.isFinite)) {
        this.drawAvatar(vp, remote, (remote.colorIndex ?? 1) + 1);
      }
    }
  }
  drawAvatar(vp,player,paletteIndex = 0) {
    const p=player.position,yaw=player.facingYaw ?? player.yaw,phase=player.walkPhase||0;
    const swing=player.grounded?Math.sin(phase)*.48:0;
    const rotate=(x,z)=>[x*Math.cos(yaw)+z*Math.sin(yaw),-x*Math.sin(yaw)+z*Math.cos(yaw)];
    const part=(offset,size,color,limbAngle=0)=>{
      const [offsetX,offsetZ]=rotate(offset[0],offset[2]);
      const pos=[p[0]+offsetX,p[1]+offset[1],p[2]+offsetZ];
      const model=this.modelFor(pos,[limbAngle,yaw,0],size);
      this.draw(this.cube,vp,model,color);
    };
    // Classic six-piece R6 silhouette, scaled to the controller's 1.8-unit height.
    // The feet line up with the physics ground instead of extending below it.
    const palettes = [
      { skin:[.96,.79,.27,1], shirt:[.20,.43,.86,1], pants:[.23,.65,.38,1] },
      { skin:[.94,.69,.52,1], shirt:[.61,.35,.88,1], pants:[.12,.17,.29,1] },
      { skin:[.64,.42,.29,1], shirt:[.12,.67,.76,1], pants:[.22,.25,.36,1] },
      { skin:[.98,.80,.62,1], shirt:[.88,.37,.45,1], pants:[.16,.22,.35,1] },
      { skin:[.78,.57,.42,1], shirt:[.93,.62,.20,1], pants:[.20,.40,.34,1] },
      { skin:[.90,.73,.60,1], shirt:[.26,.66,.48,1], pants:[.31,.25,.48,1] },
      { skin:[.57,.38,.28,1], shirt:[.32,.48,.91,1], pants:[.15,.18,.24,1] }
    ];
    const palette = palettes[((paletteIndex % palettes.length) + palettes.length) % palettes.length];
    const yellow=palette.skin, blue=palette.shirt, green=palette.pants, dark=[.08,.10,.15,1];
    part([0,.72,0],[.36,.36,.36],yellow);
    part([0,.18,0],[.72,.72,.36],blue);
    const limbSwing = player.grounded ? swing : 0;
    part([-.54,.18,0],[.36,.72,.36],yellow,limbSwing*.55);
    part([.54,.18,0],[.36,.72,.36],yellow,-limbSwing*.55);
    part([-.18,-.54,0],[.36,.72,.36],green,-limbSwing);
    part([.18,-.54,0],[.36,.72,.36],green,limbSwing);
    // Face details sit on the front (+Z) face of the scaled R6 head.
    part([-.08,.755,.187],[.045,.05,.018],dark);
    part([.08,.755,.187],[.045,.05,.018],dark);
    part([0,.655,.19],[.105,.02,.018],dark);
  }
}
