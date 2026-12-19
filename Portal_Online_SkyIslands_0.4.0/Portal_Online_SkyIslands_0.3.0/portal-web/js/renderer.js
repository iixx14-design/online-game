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
    const walk=player.grounded?Math.sin(phase)*.42:0;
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
    const dark=[.07,.09,.14,1];
    const rotate=(x,z)=>[x*Math.cos(yaw)+z*Math.sin(yaw),-x*Math.sin(yaw)+z*Math.cos(yaw)];
    const part=(offset,size,paint,rotationX=0,rotationZ=0)=>{
      const [offsetX,offsetZ]=rotate(offset[0],offset[2]);
      const pos=[p[0]+offsetX,p[1]+offset[1],p[2]+offsetZ];
      this.draw(this.cube,vp,this.modelFor(pos,[rotationX,yaw,rotationZ],size),paint);
    };
    const limbSegment=(anchor,length,angle,width,depth,paint)=>{
      const end=[anchor[0],anchor[1]-Math.cos(angle)*length,anchor[2]+Math.sin(angle)*length];
      const center=[(anchor[0]+end[0])*.5,(anchor[1]+end[1])*.5,(anchor[2]+end[2])*.5];
      part(center,[width,length,depth],paint,angle);
      return end;
    };

    // The avatar's 15 rig parts are Head, Upper/Lower Torso,
    // and three parts for each arm and leg (Upper, Lower, Hand/Foot).
    // Clothing trims and face details below are visual overlays, not joints.
    part([0,.66,0],[.34,.33,.31],skin);                         // 1 Head
    part([0,.265,0],[.43,.39,.27],shirt);                       // 2 UpperTorso
    part([0,-.045,0],[.37,.25,.25],shirt);                      // 3 LowerTorso

    const arms=[];
    for(const side of [-1,1]){
      const shoulder=[side*.275,.39,0];
      const upperAngle=walk*(side===-1?1:-1)*.86;
      const elbow=limbSegment(shoulder,.285,upperAngle,.155,.18,skin); // UpperArm
      const lowerAngle=upperAngle+Math.max(0,Math.sin(phase+(side===-1?0:Math.PI)))*.12;
      const wrist=limbSegment(elbow,.27,lowerAngle,.14,.16,skin); // LowerArm
      part([wrist[0],wrist[1]-.055,wrist[2]+.012],[.145,.135,.16],skin,lowerAngle); // Hand
      arms.push({side,shoulder,elbow,wrist,upperAngle,lowerAngle});
    }
    const legs=[];
    for(const side of [-1,1]){
      const hip=[side*.115,-.17,0];
      const upperAngle=walk*(side===-1?-1:1)*.78;
      const knee=limbSegment(hip,.305,upperAngle,.18,.20,pants); // UpperLeg
      const lowerAngle=upperAngle+Math.max(0,Math.sin(phase+(side===-1?Math.PI:0)))*.34;
      const ankle=limbSegment(knee,.295,lowerAngle,.155,.17,pants); // LowerLeg
      part([ankle[0],ankle[1]-.055,ankle[2]+.065],[.18,.12,.27],pants,lowerAngle); // Foot
      legs.push({side,hip,knee,ankle,upperAngle,lowerAngle});
    }

    // Distinct clothing details.
    if(avatar.torso==='torso-hoodie'){
      part([0,.13,.142],[.22,.105,.025],accent);
      part([-.05,.31,.141],[.018,.14,.022],accent);
      part([.05,.31,.141],[.018,.14,.022],accent);
      part([0,.46,-.105],[.22,.11,.08],shirt);
    } else if(avatar.torso==='torso-bomber'){
      part([0,.25,.142],[.022,.38,.025],accent);
      part([-.18,.35,.142],[.045,.085,.025],accent);
      part([.18,.35,.142],[.045,.085,.025],accent);
    } else {
      part([0,.26,.142],[.12,.10,.025],accent);
    }
    if(avatar.pants==='pants-cargo'){
      part([-.115,-.37,.105],[.07,.12,.025],accent);
      part([.115,-.37,.105],[.07,.12,.025],accent);
    } else if(avatar.pants==='pants-track'){
      part([-.105,-.40,.105],[.025,.34,.025],accent);
      part([.105,-.40,.105],[.025,.34,.025],accent);
    }

    // Hair and face.
    const hairId=avatar.hair||'hair-short';
    part([0,.845,-.015],[.36,.13,.34],hair);
    if(hairId==='hair-swept'||hairId==='hair-swept-starter'){
      part([-.12,.79,.12],[.19,.15,.18],hair,-.22);
    } else if(hairId==='hair-spiky'){
      part([-.12,.94,0],[.12,.19,.12],hair,-.18);
      part([0,.955,0],[.12,.22,.12],hair,.08);
      part([.12,.93,0],[.12,.17,.12],hair,.22);
    } else if(hairId==='hair-curly'){
      part([-.16,.82,.03],[.15,.16,.16],hair);
      part([.16,.82,.03],[.15,.16,.16],hair);
      part([0,.92,-.02],[.18,.13,.18],hair);
    }
    if(avatar.face==='face-cool'){
      part([-.075,.675,.157],[.12,.052,.045],dark);
      part([.075,.675,.157],[.12,.052,.045],dark);
      part([0,.677,.17],[.06,.025,.04],accent);
    } else {
      if(avatar.face==='face-wink'){
        part([-.075,.685,.157],[.055,.018,.02],dark);
        part([.075,.685,.157],[.045,.055,.02],dark);
      } else if(avatar.face==='face-sleepy'){
        part([-.075,.685,.157],[.055,.018,.02],dark);
        part([.075,.685,.157],[.055,.018,.02],dark);
      } else {
        part([-.075,.685,.157],[.045,.052,.02],dark);
        part([.075,.685,.157],[.045,.052,.02],dark);
      }
    }
    part([0,.58,.16],[.10,.022,.02],dark);

    // Independent accessories.
    const accessory=avatar.accessory||'accessory-none';
    if(accessory==='accessory-headband'){
      part([0,.79,.155],[.36,.065,.045],accent);
    } else if(accessory==='accessory-cap'){
      part([0,.90,-.015],[.40,.10,.38],accent);
      part([0,.85,.16],[.32,.035,.18],dark);
    } else if(accessory==='accessory-headphones'){
      part([-.19,.65,0],[.075,.25,.27],accent);
      part([.19,.65,0],[.075,.25,.27],accent);
      part([0,.795,-.03],[.32,.045,.24],dark);
    } else if(accessory==='accessory-halo'){
      part([0,1.02,0],[.46,.045,.46],accent);
    }
  }
}
