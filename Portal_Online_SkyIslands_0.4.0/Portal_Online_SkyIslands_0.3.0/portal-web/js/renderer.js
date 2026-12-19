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

function roundedCubeData() {
  const data = [];
  const subdivisions = 5;
  const radius = 0.075;
  const faces = [
    { axis: 0, sign: 1, u: 1, v: 2 }, { axis: 0, sign: -1, u: 1, v: 2 },
    { axis: 1, sign: 1, u: 0, v: 2 }, { axis: 1, sign: -1, u: 0, v: 2 },
    { axis: 2, sign: 1, u: 0, v: 1 }, { axis: 2, sign: -1, u: 0, v: 1 }
  ];
  const vertex = (point) => {
    const inner = point.map((value) => Math.max(-.5 + radius, Math.min(.5 - radius, value)));
    const delta = point.map((value, index) => value - inner[index]);
    const length = Math.hypot(...delta) || 1;
    const normal = delta.map((value) => value / length);
    const position = inner.map((value, index) => value + normal[index] * radius);
    return [...position, ...normal];
  };
  const triangle = (a, b, c) => data.push(...vertex(a), ...vertex(b), ...vertex(c));
  for (const face of faces) {
    const point = (u, v) => {
      const result = [0, 0, 0];
      result[face.axis] = face.sign * .5;
      result[face.u] = u;
      result[face.v] = v;
      return result;
    };
    for (let y = 0; y < subdivisions; y++) {
      for (let x = 0; x < subdivisions; x++) {
        const u0 = -.5 + x / subdivisions;
        const u1 = -.5 + (x + 1) / subdivisions;
        const v0 = -.5 + y / subdivisions;
        const v1 = -.5 + (y + 1) / subdivisions;
        const a = point(u0, v0), b = point(u1, v0);
        const c = point(u1, v1), d = point(u0, v1);
        triangle(a, b, c);
        triangle(a, c, d);
      }
    }
  }
  return new Float32Array(data);
}

function smoothDampVector(current, target, velocity, smoothTime, deltaTime) {
  const omega = 2 / Math.max(.025, smoothTime);
  const x = omega * deltaTime;
  const exponential = 1 / (1 + x + .48 * x * x + .235 * x * x * x);
  for (let axis = 0; axis < 3; axis++) {
    const change = current[axis] - target[axis];
    const temp = (velocity[axis] + omega * change) * deltaTime;
    velocity[axis] = (velocity[axis] - omega * temp) * exponential;
    current[axis] = target[axis] + (change + temp) * exponential;
  }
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
function entityColor(name) {
  const n=name.toLowerCase();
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
    this.gl=gl; this.program=program(gl); this.cube=createMesh(gl,roundedCubeData()); this.grid=createMesh(gl,lineData(),gl.LINES);
    this.terrainCache=new WeakMap();
    this.cameraEye=null; this.cameraTarget=null;
    this.cameraVelocity=[0,0,0]; this.cameraTargetVelocity=[0,0,0];
    this.cameraDistance=7.2; this.cameraDistanceCurrent=7.2; this.cameraAngles=null;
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
    gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buffer);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,24,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,3,gl.FLOAT,false,24,12);
    gl.uniformMatrix4fv(p.vp,false,vp);gl.uniformMatrix4fv(p.model,false,model);gl.uniform4fv(p.color,color);
    gl.drawArrays(mesh.mode,0,mesh.count);
  }
  modelFor(position, rotation, dimensions) {
    let m=translate(position[0],position[1],position[2]);
    m=multiply(mat4(),m,rotateY(rotation[1]||0));
    m=multiply(mat4(),m,rotateX(rotation[0]||0));
    m=multiply(mat4(),m,rotateZ(rotation[2]||0));
    return multiply(mat4(),m,scale(dimensions[0],dimensions[1],dimensions[2]));
  }
  setCameraDistance(distance) {
    this.cameraDistance = Math.max(2.6, Math.min(16, Number(distance) || 7.2));
    return this.cameraDistance;
  }
  zoomBy(amount) {
    return this.setCameraDistance(this.cameraDistance + (Number(amount) || 0));
  }
  resetCamera() {
    this.cameraEye = null;
    this.cameraTarget = null;
    this.cameraVelocity = [0,0,0];
    this.cameraTargetVelocity = [0,0,0];
    this.cameraAngles = null;
    this.cameraDistance = 7.2;
    this.cameraDistanceCurrent = 7.2;
  }
  render(scene, player, dt, remotePlayers = [], options = {}) {
    this.resize();
    const gl=this.gl, w=this.canvas.width,h=this.canvas.height;
    const delta = Math.max(1/240, Math.min(dt || 1/60, .05));
    const clear = options.clearColor || [.47,.68,.82,1];
    gl.clearColor(clear[0],clear[1],clear[2],clear[3] ?? 1);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program.handle);
    const target=[player.position[0],player.position[1]+(options.targetHeight ?? .62),player.position[2]];
    const desiredYaw=-player.yaw,desiredPitch=player.pitch;
    const angleFollow=1-Math.exp(-18*delta);
    if(!this.cameraAngles) this.cameraAngles=[desiredYaw,desiredPitch];
    else {
      const yawDelta=Math.atan2(Math.sin(desiredYaw-this.cameraAngles[0]),Math.cos(desiredYaw-this.cameraAngles[0]));
      this.cameraAngles[0]+=yawDelta*angleFollow;
      this.cameraAngles[1]+=(desiredPitch-this.cameraAngles[1])*angleFollow;
    }
    const yaw=this.cameraAngles[0],pitch=this.cameraAngles[1];
    const targetDistance=options.cameraDistance ?? this.cameraDistance;
    this.cameraDistanceCurrent+=(targetDistance-this.cameraDistanceCurrent)*(1-Math.exp(-14*delta));
    const distance=this.cameraDistanceCurrent;
    const cp=Math.cos(pitch);
    const desiredEye=[target[0]+Math.sin(yaw)*distance*cp,target[1]+Math.sin(pitch)*distance,target[2]+Math.cos(yaw)*distance*cp];
    if (!this.cameraEye || !this.cameraTarget) {
      this.cameraEye=[...desiredEye];
      this.cameraTarget=[...target];
      this.cameraVelocity=[0,0,0];
      this.cameraTargetVelocity=[0,0,0];
    } else {
      const smoothTime = options.smoothTime ?? .14;
      smoothDampVector(this.cameraTarget,target,this.cameraTargetVelocity,smoothTime,delta);
      smoothDampVector(this.cameraEye,desiredEye,this.cameraVelocity,smoothTime,delta);
    }
    const view=lookAt(mat4(),this.cameraEye,this.cameraTarget,[0,1,0]);
    const proj=perspective(mat4(),(options.fieldOfView ?? 62)*Math.PI/180,w/Math.max(1,h),.08,600);
    const vp=multiply(mat4(),proj,view);
    gl.uniform3fv(this.program.camera, this.cameraEye);
    if (options.sceneVisible !== false) {
      this.draw(this.grid,vp,identity(mat4()),[.19,.28,.35,.55]);
      if(scene.terrain?.enabled){
        let cached=this.terrainCache.get(scene.terrain);
        if(!cached){cached=createMesh(gl,terrainData(scene.terrain));this.terrainCache.set(scene.terrain,cached);}
        this.draw(cached,vp,identity(mat4()),[.28,.55,.38,1]);
      }
      for(const entity of scene.entities){
        if(!entity.active||/^Spawn(?:\\s+\\d+)?$/i.test(entity.name)||entity.name.startsWith('Player ')) continue;
        this.draw(this.cube,vp,this.modelFor(entity.position,entity.rotation,entity.scale),entityColor(entity.name));
      }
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
    const walk=player.grounded?Math.sin(phase)*.36:0;
    const avatar=player.avatar||{};
    const color=(hex,fallback=[.5,.5,.5,1])=>{
      if(!/^#[0-9a-f]{6}$/i.test(String(hex||''))) return fallback;
      return [1,3,5].map((offset)=>parseInt(hex.slice(offset,offset+2),16)/255).concat(1);
    };
    const hairColors={
      'hair-short':'#30263B','hair-swept':'#49352E','hair-spiky':'#25213A',
      'hair-curly':'#6A4030','hair-swept-starter':'#49352E'
    };
    const shirtColors={
      'torso-portal-tee':'#735BEE','torso-hoodie':'#239AB3',
      'torso-bomber':'#292540','torso-sky-tee':'#239AB3'
    };
    const pantColors={
      'pants-classic':'#29344D','pants-cargo':'#53634E',
      'pants-track':'#252A3D','pants-olive-starter':'#53634E'
    };
    const accentColors={
      'torso-portal-tee':'#5ADCEB','torso-hoodie':'#B1F4F4',
      'torso-bomber':'#72F4FF','torso-sky-tee':'#B1F4F4',
      'pants-cargo':'#8D9A73','pants-track':'#B9AAFF'
    };
    const skin=color(avatar.face==='face-sleepy'?'#E5B58E':'#D9A780',[.85,.64,.48,1]);
    const hair=color(hairColors[avatar.hair]||'#30263B',[.13,.10,.18,1]);
    const shirt=color(shirtColors[avatar.torso]||'#735BEE',[.45,.36,.93,1]);
    const pants=color(pantColors[avatar.pants]||'#29344D',[.16,.20,.30,1]);
    const accent=color(accentColors[avatar.torso]||accentColors[avatar.pants]||'#5ADCEB',[.35,.86,.92,1]);
    const dark=[.07,.09,.14,1],shoe=[.085,.105,.16,1],sole=[.19,.22,.29,1];
    const longSleeves=avatar.torso==='torso-hoodie'||avatar.torso==='torso-bomber';
    const rotate=(x,z)=>[x*Math.cos(yaw)+z*Math.sin(yaw),-x*Math.sin(yaw)+z*Math.cos(yaw)];
    const worldPosition=(offset)=>{
      const [offsetX,offsetZ]=rotate(offset[0],offset[2]);
      return [p[0]+offsetX,p[1]+offset[1],p[2]+offsetZ];
    };
    const part=(offset,size,paint,rotationX=0,rotationZ=0)=>{
      const pos=worldPosition(offset);
      this.draw(this.cube,vp,this.modelFor(pos,[rotationX,yaw,rotationZ],size),paint);
    };
    const segment=(anchor,length,angle,width,depth,paint)=>{
      const end=[anchor[0],anchor[1]-Math.cos(angle)*length,anchor[2]+Math.sin(angle)*length];
      const center=[(anchor[0]+end[0])*.5,(anchor[1]+end[1])*.5,(anchor[2]+end[2])*.5];
      part(center,[width,length,depth],paint,-angle);
      return end;
    };

    // The avatar's 15 rig parts are fifteen visible, block-shaped R15-style body pieces:
    // Head + UpperTorso + LowerTorso, then UpperArm/LowerArm/Hand
    // and UpperLeg/LowerLeg/Foot on each side. All use the same
    // softly bevelled cuboid mesh so the silhouette stays blocky.
    part([0,.70,0],[.46,.40,.38],skin);                       // Head
    part([0,.30,0],[.54,.40,.30],shirt);                     // UpperTorso
    part([0,.025,0],[.50,.24,.29],shirt);                    // LowerTorso

    // R15 arms: separate upper arm, forearm and hand on both sides.
    for(const side of [-1,1]){
      const shoulder=[side*.305,.34,0];
      const upperAngle=walk*(side===-1?1:-1)*.70;
      const elbow=segment(shoulder,.295,upperAngle,.195,.205,shirt);
      const lowerAngle=upperAngle+Math.max(0,Math.sin(phase+(side===-1?0:Math.PI)))*.12;
      const lowerPaint=longSleeves?shirt:skin;
      const wrist=segment(elbow,.27,lowerAngle,.17,.18,lowerPaint);
      part([wrist[0],wrist[1]-.065,wrist[2]+.004],[.18,.15,.19],skin,-lowerAngle);
    }

    // R15 legs: trousers are split at the knee, with distinct block feet.
    for(const side of [-1,1]){
      const hip=[side*.135,-.105,0];
      const upperAngle=walk*(side===-1?-1:1)*.82;
      const knee=segment(hip,.34,upperAngle,.235,.245,pants);
      const lowerAngle=upperAngle+Math.max(0,Math.sin(phase+(side===-1?Math.PI:0)))*.22;
      const ankle=segment(knee,.30,lowerAngle,.215,.225,pants);
      part([ankle[0],ankle[1]-.065,ankle[2]+.055],[.245,.15,.34],shoe,-lowerAngle);
      part([ankle[0],ankle[1]-.145,ankle[2]+.055],[.245,.035,.34],sole,-lowerAngle);
    }

    // Clothing details are fitted to the front of the torso and legs.
    if(avatar.torso==='torso-hoodie'){
      part([0,.14,.157],[.25,.085,.025],accent);
      part([-.055,.30,.157],[.018,.14,.024],accent);
      part([.055,.30,.157],[.018,.14,.024],accent);
    } else if(avatar.torso==='torso-bomber'){
      part([0,.30,.157],[.022,.35,.025],accent);
      part([-.205,.37,.157],[.045,.07,.025],accent);
      part([.205,.37,.157],[.045,.07,.025],accent);
    } else {
      part([0,.30,.157],[.12,.075,.025],accent);
    }
    if(avatar.pants==='pants-cargo'){
      part([-.145,-.38,.132],[.07,.12,.025],accent);
      part([.145,-.38,.132],[.07,.12,.025],accent);
    } else if(avatar.pants==='pants-track'){
      part([-.145,-.40,.132],[.022,.32,.025],accent);
      part([.145,-.40,.132],[.022,.32,.025],accent);
    }

    // Separate hair silhouettes sit on the block head rather than
    // turning the whole head into a rounded helmet.
    const hairId=avatar.hair||'hair-short';
    part([0,.895,-.025],[.455,.12,.39],hair);
    if(hairId==='hair-swept'||hairId==='hair-swept-starter'){
      part([-.105,.83,.145],[.22,.15,.14],hair,-.12);
      part([.12,.85,.025],[.19,.11,.24],hair,-.08);
    } else if(hairId==='hair-spiky'){
      part([-.14,.98,-.015],[.10,.19,.12],hair,-.24);
      part([-.025,1.005,-.015],[.11,.22,.13],hair,-.06);
      part([.105,.98,-.015],[.10,.18,.12],hair,.18);
    } else if(hairId==='hair-curly'){
      part([-.17,.88,.015],[.15,.16,.16],hair);
      part([0,.96,-.02],[.17,.14,.17],hair);
      part([.17,.88,.015],[.15,.16,.16],hair);
    } else {
      part([0,.825,.17],[.27,.09,.13],hair);
    }

    // Simple face marks are placed on the forward (+Z) head surface.
    if(avatar.face==='face-cool'){
      part([-.092,.715,.198],[.14,.052,.025],dark);
      part([.092,.715,.198],[.14,.052,.025],dark);
      part([0,.715,.214],[.045,.018,.02],accent);
    } else {
      if(avatar.face==='face-wink'){
        part([-.092,.715,.198],[.058,.018,.024],dark);
        part([.092,.715,.198],[.047,.052,.024],dark);
      } else if(avatar.face==='face-sleepy'){
        part([-.092,.715,.198],[.058,.018,.024],dark);
        part([.092,.715,.198],[.058,.018,.024],dark);
      } else {
        part([-.092,.715,.198],[.045,.052,.024],dark);
        part([.092,.715,.198],[.045,.052,.024],dark);
      }
    }
    part([0,.625,.198],[.095,.018,.024],dark);

    // Independent head accessories, with shapes that stay aligned to the head.
    const accessory=avatar.accessory||'accessory-none';
    if(accessory==='accessory-headband'){
      part([0,.825,.195],[.40,.055,.035],accent);
    } else if(accessory==='accessory-cap'){
      part([0,.955,-.025],[.48,.105,.40],accent);
      part([0,.89,.17],[.37,.035,.19],dark);
    } else if(accessory==='accessory-headphones'){
      part([-.235,.70,0],[.075,.27,.29],accent);
      part([.235,.70,0],[.075,.27,.29],accent);
      part([0,.875,-.035],[.37,.045,.25],dark);
    } else if(accessory==='accessory-halo'){
      part([0,1.075,0],[.49,.045,.46],accent);
    }
  }
}