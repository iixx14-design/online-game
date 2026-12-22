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
    this.cameraDistance=7.2; this.cameraDistanceCurrent=7.2; this.cameraAngles=null; this.avatarMotion=new Map();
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
    this.avatarMotion?.clear();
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
    this.drawAvatar(vp,player,0,'local',delta);
    for (const remote of remotePlayers) {
      if (remote?.alive === false) continue;
      if (remote?.position?.length === 3 && remote.position.every(Number.isFinite)) {
        const remoteKey = remote.playerId ?? remote.id ?? remote.name ?? remote.colorIndex ?? 'remote';
        this.drawAvatar(vp, remote, (remote.colorIndex ?? 1) + 1, 'remote:' + remoteKey, delta);
      }
    }
  }
  avatarMotionFor(key, player, dt) {
    const delta = Math.max(1 / 240, Math.min(Number(dt) || 1 / 60, .05));
    const position = [Number(player.position[0]) || 0, Number(player.position[1]) || 0, Number(player.position[2]) || 0];
    const airborne = player.flying === true || player.grounded === false;
    const airTarget = player.flying === true ? .72 : (airborne ? 1 : 0);
    let motion = this.avatarMotion.get(key);
    if (!motion) {
      motion = {
        position, phase: 0, time: 0, walk: 0, air: airTarget,
        verticalSpeed: 0, landing: 0, wasAirborne: airborne
      };
      this.avatarMotion.set(key, motion);
      return motion;
    }

    const dx = position[0] - motion.position[0];
    const dy = position[1] - motion.position[1];
    const dz = position[2] - motion.position[2];
    const speed = Math.hypot(dx, dz) / delta;
    const walkTarget = airborne ? 0 : Math.max(0, Math.min(1, (speed - .16) / 4.5));
    const walkResponse = 1 - Math.exp(-(walkTarget > motion.walk ? 16 : 8) * delta);
    motion.walk += (walkTarget - motion.walk) * walkResponse;

    const airResponse = 1 - Math.exp(-(airTarget > motion.air ? 14 : 11) * delta);
    motion.air += (airTarget - motion.air) * airResponse;
    const verticalTarget = dy / delta;
    motion.verticalSpeed += (verticalTarget - motion.verticalSpeed) * (1 - Math.exp(-13 * delta));

    if (motion.wasAirborne && !airborne && player.flying !== true) motion.landing = 1;
    motion.landing *= Math.exp(-8.5 * delta);
    motion.wasAirborne = airborne;
    motion.phase += delta * (8.2 + Math.min(speed, 6) * .14) * motion.walk;
    motion.time += delta;
    motion.position = position;
    return motion;
  }
  drawAvatar(vp,player,paletteIndex = 0, motionKey = 'local', dt = 1 / 60) {
    const p=player.position;
    const yaw=player.facingYaw ?? player.yaw ?? 0;
    const motion=this.avatarMotionFor(motionKey,player,dt);
    const walk=motion.walk*(1-motion.air*.94);
    const air=motion.air;
    const flying=player.flying===true;
    const phase=motion.phase;
    const stride=Math.sin(phase)*walk;
    const idleSway=Math.sin(motion.time*1.35);
    const bodyBob=walk*(.009+Math.abs(Math.sin(phase*2))*.022)
      +idleSway*.004*(1-walk)*(1-air)-motion.landing*.025;
    const bodyPitch=-stride*.025+air*.035;
    const headTilt=idleSway*.018*(1-walk)*(1-air)-stride*.018;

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
    const skin=color('#D9A780');
    const hair=color(hairColors[avatar.hair]||'#30263B');
    const shirt=color(shirtColors[avatar.torso]||'#735BEE');
    const pants=color(pantColors[avatar.pants]||'#29344D');
    const accent=color(accentColors[avatar.torso]||accentColors[avatar.pants]||'#5ADCEB');
    const skinShade=[.72,.47,.34,1];
    const dark=[.075,.085,.13,1];
    const white=[.96,.97,1,1];
    const shoe=[.075,.09,.145,1];
    const sole=[.18,.21,.29,1];
    const longSleeves=avatar.torso==='torso-hoodie'||avatar.torso==='torso-bomber';
    const hairId=avatar.hair||'hair-short';
    const faceId=avatar.face||'face-classic';
    const torsoId=avatar.torso||'torso-portal-tee';
    const pantsId=avatar.pants||'pants-classic';

    const rotate=(x,z)=>[x*Math.cos(yaw)+z*Math.sin(yaw),-x*Math.sin(yaw)+z*Math.cos(yaw)];
    const worldPosition=(offset)=>{
      const [offsetX,offsetZ]=rotate(offset[0],offset[2]);
      return [p[0]+offsetX,p[1]+offset[1]+bodyBob,p[2]+offsetZ];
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

    // R15 silhouette: head, neck, two torso sections, upper/lower limbs, hands and feet.
    // Neck
    part([0,.52,0],[.19,.14,.19],skin);
    // Head
    part([0,.77,.005],[.54,.50,.47],skin,headTilt);
    // Upper torso
    part([0,.325,0],[.57,.40,.33],shirt,bodyPitch);
    // Lower torso
    part([0,.045,0],[.53,.25,.31],shirt,bodyPitch*.72);
    part([0,-.105,0],[.53,.075,.30],pants);

    // Arms swing opposite the legs, ease back to a relaxed idle pose, and lift on jumps.
    for(const side of [-1,1]){
      const shoulder=[side*.315,.345,0];
      const sidePhase=side===-1?0:Math.PI;
      const sideStride=Math.sin(phase+sidePhase);
      const relaxed=Math.sin(motion.time*1.35+(side===-1?0:Math.PI))*.025*(1-walk)*(1-air);
      const walkAngle=-sideStride*.66*walk+relaxed;
      const raisedAngle=flying?1.18:2.04+Math.max(0,motion.verticalSpeed)*.012;
      const upperAngle=walkAngle+raisedAngle*air;
      const elbowFlex=.06+Math.max(0,sideStride)*.12*walk+(flying?.10:.30)*air;

      part([side*.295,.365,0],[.19,.17,.22],shirt,bodyPitch);
      const elbow=segment(shoulder,.305,upperAngle,.19,.205,shirt);
      part(elbow,[.178,.12,.195],longSleeves?shirt:skin,-upperAngle);
      const lowerPaint=longSleeves?shirt:skin;
      const wrist=segment(elbow,.275,upperAngle-elbowFlex,.17,.185,lowerPaint);
      if(longSleeves){
        part([wrist[0],wrist[1]+.045,wrist[2]],[.178,.045,.193],accent,-upperAngle+elbowFlex);
      }
      // Block palm and thumb stay connected to the lower arm.
      part([wrist[0],wrist[1]-.055,wrist[2]+.012],[.165,.14,.18],skin,-upperAngle+elbowFlex);
      part([wrist[0]+side*.07,wrist[1]-.045,wrist[2]+.068],[.048,.078,.075],skinShade,-upperAngle+elbowFlex);
    }

    // R15 legs have upper and lower segments, articulated knees and separate feet.
    // Knees bend during the stride and tuck smoothly during jumps and falls.
    for(const side of [-1,1]){
      const hip=[side*.137,-.13,0];
      const sidePhase=side===-1?0:Math.PI;
      const sideStride=Math.sin(phase+sidePhase);
      const walkAngle=sideStride*.56*walk;
      const jumpAngle=side===-1?.24:-.30;
      const upperAngle=walkAngle*(1-air)+jumpAngle*air;
      const kneeFlex=Math.max(0,Math.sin(phase+sidePhase+.75))*.43*walk
        +(flying?.26:.56)*air;
      const knee=segment(hip,.36,upperAngle,.235,.25,pants);
      part(knee,[.205,.13,.22],pants,-upperAngle+kneeFlex);
      const lowerAngle=upperAngle-kneeFlex;
      const ankle=segment(knee,.315,lowerAngle,.21,.225,pants);
      part([ankle[0],ankle[1]-.055,ankle[2]+.075],[.265,.135,.37],shoe,-lowerAngle*.55);
      part([ankle[0],ankle[1]-.124,ankle[2]+.075],[.268,.028,.37],sole,-lowerAngle*.55);
      part([ankle[0],ankle[1]+.005,ankle[2]+.19],[.075,.018,.018],accent,-lowerAngle*.55);
    }

    // Clothing has separate seams and accents so each equipped item reads clearly.
    if(torsoId==='torso-hoodie'){
      part([0,.135,.164],[.27,.09,.025],accent);
      part([-.045,.325,.174],[.018,.16,.022],accent);
      part([.045,.325,.174],[.018,.16,.022],accent);
      part([-.07,.42,.174],[.024,.09,.02],white,-.12);
      part([.07,.42,.174],[.024,.09,.02],white,.12);
    }else if(torsoId==='torso-bomber'){
      part([0,.325,.174],[.022,.34,.025],accent);
      part([-.215,.39,.166],[.045,.075,.025],accent);
      part([.215,.39,.166],[.045,.075,.025],accent);
      part([0,.13,.166],[.31,.035,.025],accent);
    }else{
      part([-.025,.335,.177],[.075,.105,.022],accent);
      part([.025,.335,.19],[.027,.073,.012],dark);
    }
    if(torsoId==='torso-portal-tee'||torsoId==='torso-sky-tee'){
      part([-.235,.31,.012],[.035,.10,.20],accent);
      part([.235,.31,.012],[.035,.10,.20],accent);
    }
    if(pantsId==='pants-cargo'){
      part([-.17,-.34,.145],[.09,.12,.025],accent);
      part([.17,-.34,.145],[.09,.12,.025],accent);
      part([-.17,-.34,.16],[.065,.025,.012],dark);
      part([.17,-.34,.16],[.065,.025,.012],dark);
    }else if(pantsId==='pants-track'){
      part([-.17,-.34,.14],[.026,.39,.025],accent);
      part([.17,-.34,.14],[.026,.39,.025],accent);
    }
    part([0,-.145,.16],[.24,.018,.018],dark);

    // Hair has a different silhouette for each slot, with side locks and layered fringe.
    part([0,.99,-.015],[.55,.14,.47],hair);
    if(hairId==='hair-swept'||hairId==='hair-swept-starter'){
      part([.025,.895,.19],[.37,.13,.15],hair,-.08,.13);
      part([-.17,.86,.075],[.17,.16,.23],hair,-.12,-.14);
      part([.18,.875,.075],[.12,.15,.20],hair,.08,.08);
    }else if(hairId==='hair-spiky'){
      part([-.145,1.055,-.015],[.12,.19,.13],hair,-.22);
      part([-.025,1.085,-.005],[.12,.23,.14],hair,-.06);
      part([.105,1.05,-.015],[.12,.18,.13],hair,.18);
      part([.19,1.015,-.035],[.095,.14,.12],hair,.28);
      part([0,.90,.19],[.26,.08,.11],hair);
    }else if(hairId==='hair-curly'){
      for(const curl of [
        [-.19,.96,.04],[-.10,1.045,-.015],[0,1.055,-.025],
        [.10,1.045,-.015],[.19,.96,.04]
      ]) part(curl,[.15,.15,.16],hair);
      part([0,.91,.18],[.30,.10,.13],hair);
    }else{
      part([0,.90,.18],[.35,.10,.15],hair);
      part([-.205,.90,.055],[.10,.14,.20],hair,-.08,-.06);
      part([.205,.90,.055],[.10,.14,.20],hair,.08,.06);
    }

    // Ears, brows and a tiny nose give the face more definition at normal zoom.
    part([-.275,.76,0],[.065,.15,.14],skin);
    part([.275,.76,0],[.065,.15,.14],skin);
    const eyeY=.795,eyeZ=.253;
    if(faceId==='face-cool'){
      part([-.105,eyeY,eyeZ+.012],[.155,.078,.035],dark);
      part([.105,eyeY,eyeZ+.012],[.155,.078,.035],dark);
      part([0,eyeY+.005,eyeZ+.027],[.055,.025,.022],accent);
      part([-.105,eyeY+.045,eyeZ],[.15,.018,.018],hair);
      part([.105,eyeY+.045,eyeZ],[.15,.018,.018],hair);
    }else if(faceId==='face-sleepy'){
      part([-.105,eyeY,eyeZ],[.082,.022,.025],dark);
      part([.105,eyeY,eyeZ],[.082,.022,.025],dark);
    }else if(faceId==='face-wink'){
      part([-.105,eyeY,eyeZ],[.078,.018,.025],dark);
      part([.105,eyeY,eyeZ],[.065,.073,.025],white);
      part([.105,eyeY,eyeZ+.016],[.028,.046,.015],dark);
    }else{
      part([-.105,eyeY,eyeZ],[.082,.084,.025],white);
      part([.105,eyeY,eyeZ],[.082,.084,.025],white);
      part([-.105,eyeY,eyeZ+.017],[.034,.058,.014],dark);
      part([.105,eyeY,eyeZ+.017],[.034,.058,.014],dark);
      part([-.116,eyeY+.02,eyeZ+.027],[.013,.018,.008],white);
      part([.094,eyeY+.02,eyeZ+.027],[.013,.018,.008],white);
      part([-.105,.86,.253],[.09,.018,.02],hair);
      part([.105,.86,.253],[.09,.018,.02],hair);
    }
    part([0,.718,.27],[.035,.05,.028],skinShade);
    if(faceId!=='face-cool'){
      part([0,.66,.255],[.105,.018,.025],dark);
      part([-.043,.667,.255],[.022,.018,.024],dark);
      part([.043,.667,.255],[.022,.018,.024],dark);
    }

    // Accessories remain attached to the head and keep their own visual silhouettes.
    const accessory=avatar.accessory||'accessory-none';
    if(accessory==='accessory-headband'){
      part([0,.88,0],[.55,.055,.47],accent);
      part([0,.88,.25],[.55,.055,.022],accent);
    }else if(accessory==='accessory-cap'){
      part([0,1.055,-.015],[.56,.15,.47],accent);
      part([0,.975,.255],[.54,.045,.23],dark);
      part([0,.957,.26],[.29,.018,.08],accent);
    }else if(accessory==='accessory-headphones'){
      part([-.282,.76,0],[.075,.26,.30],dark);
      part([.282,.76,0],[.075,.26,.30],dark);
      part([-.29,.76,.018],[.082,.17,.24],accent);
      part([.29,.76,.018],[.082,.17,.24],accent);
      part([0,1.035,-.015],[.46,.045,.23],dark);
    }else if(accessory==='accessory-halo'){
      part([0,1.13,0],[.49,.035,.055],accent);
      part([0,1.13,0],[.055,.035,.45],accent);
      part([-.22,1.13,0],[.045,.035,.12],accent);
      part([.22,1.13,0],[.045,.035,.12],accent);
    }

  }
}