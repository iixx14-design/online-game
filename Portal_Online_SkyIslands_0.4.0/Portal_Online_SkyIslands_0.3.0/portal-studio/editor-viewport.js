(() => {
  const VERTEX_SHADER = [
    'attribute vec3 aPosition;',
    'attribute vec3 aNormal;',
    'uniform mat4 uViewProjection;',
    'uniform mat4 uModel;',
    'varying vec3 vNormal;',
    'varying vec3 vWorldPosition;',
    'void main() {',
    '  vec4 world = uModel * vec4(aPosition, 1.0);',
    '  gl_Position = uViewProjection * world;',
    '  vNormal = normalize(mat3(uModel) * aNormal);',
    '  vWorldPosition = world.xyz;',
    '}'
  ].join('\n');
  const FRAGMENT_SHADER = [
    'precision mediump float;',
    'uniform vec4 uColor;',
    'uniform vec3 uCameraPosition;',
    'varying vec3 vNormal;',
    'varying vec3 vWorldPosition;',
    'void main() {',
    '  vec3 n = normalize(vNormal + vec3(0.0001));',
    '  vec3 light = normalize(vec3(-0.45, 0.85, 0.42));',
    '  float diffuse = max(dot(n, light), 0.0);',
    '  vec3 viewDirection = normalize(uCameraPosition - vWorldPosition);',
    '  float rim = pow(1.0 - max(dot(n, viewDirection), 0.0), 2.0) * 0.08;',
    '  vec3 lit = uColor.rgb * (0.50 + diffuse * 0.58) + rim;',
    '  gl_FragColor = vec4(lit, uColor.a);',
    '}'
  ].join('\n');

  const identity = () => {
    const out = new Float32Array(16);
    out[0] = out[5] = out[10] = out[15] = 1;
    return out;
  };
  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1]
        + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return out;
  }
  function translate(x, y, z) {
    const out = identity(); out[12] = x; out[13] = y; out[14] = z; return out;
  }
  function scale(x, y, z) {
    const out = identity(); out[0] = x; out[5] = y; out[10] = z; return out;
  }
  function rotateX(a) {
    const m = identity(), c = Math.cos(a), s = Math.sin(a);
    m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m;
  }
  function rotateY(a) {
    const m = identity(), c = Math.cos(a), s = Math.sin(a);
    m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m;
  }
  function rotateZ(a) {
    const m = identity(), c = Math.cos(a), s = Math.sin(a);
    m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m;
  }
  function perspective(fovy, aspect, near, far) {
    const out = new Float32Array(16), f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    out[0] = f / aspect; out[5] = f; out[10] = (far + near) * nf;
    out[11] = -1; out[14] = 2 * far * near * nf; return out;
  }
  function lookAt(eye, center, up) {
    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    let len = Math.hypot(zx, zy, zz) || 1; zx /= len; zy /= len; zz /= len;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1; xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const out = identity();
    out[0] = xx; out[1] = yx; out[2] = zx;
    out[4] = xy; out[5] = yy; out[6] = zy;
    out[8] = xz; out[9] = yz; out[10] = zz;
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    return out;
  }
  function shader(gl, type, source) {
    const value = gl.createShader(type);
    gl.shaderSource(value, source); gl.compileShader(value);
    if (!gl.getShaderParameter(value, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(value) || 'Unknown shader error';
      gl.deleteShader(value); throw new Error('Portal Studio 3D shader error: ' + message);
    }
    return value;
  }
  function makeProgram(gl) {
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, shader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.bindAttribLocation(program, 1, 'aNormal');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Portal Studio 3D link error: ' + gl.getProgramInfoLog(program));
    }
    return {
      handle: program,
      vp: gl.getUniformLocation(program, 'uViewProjection'),
      model: gl.getUniformLocation(program, 'uModel'),
      color: gl.getUniformLocation(program, 'uColor'),
      camera: gl.getUniformLocation(program, 'uCameraPosition')
    };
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
    const data = [];
    for (const [normal, ...points] of faces) for (const point of points) data.push(...point, ...normal);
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
      const length=Math.hypot(...n)||1;
      const normal=n.map(v=>v/length);
      for(const point of [a,b,c]) data.push(...point,...normal);
    };
    const quad=(a,b,c,d)=>{triangle(a,b,c);triangle(a,c,d);};
    if(shape==='sphere'){
      const rings=14,segments=20;
      for(let y=0;y<rings;y++) for(let x=0;x<segments;x++){
        const point=(u,v)=>{
          const phi=v*Math.PI,theta=u*Math.PI*2;
          return [.5*Math.sin(phi)*Math.cos(theta),.5*Math.cos(phi),.5*Math.sin(phi)*Math.sin(theta)];
        };
        const a=point(x/segments,y/rings),b=point((x+1)/segments,y/rings);
        const d=point(x/segments,(y+1)/rings),e=point((x+1)/segments,(y+1)/rings);
        triangle(a,d,b);triangle(b,d,e);
      }
    } else if(shape==='cylinder'){
      const segments=24;
      for(let i=0;i<segments;i++){
        const a=i/segments*Math.PI*2,b=(i+1)/segments*Math.PI*2;
        const p0=[.5*Math.cos(a),-.5,.5*Math.sin(a)],p1=[.5*Math.cos(b),-.5,.5*Math.sin(b)];
        const p2=[.5*Math.cos(b),.5,.5*Math.sin(b)],p3=[.5*Math.cos(a),.5,.5*Math.sin(a)];
        quad(p0,p1,p2,p3);
        triangle([0,.5,0],p3,p2);
        triangle([0,-.5,0],p1,p0);
      }
    } else if(shape==='wedge'){
      const a=[-.5,-.5,-.5],b=[.5,-.5,-.5],c=[.5,-.5,.5],d=[-.5,-.5,.5];
      const e=[-.5,.5,-.5],f=[-.5,.5,.5];
      quad(a,d,c,b);
      quad(a,e,f,d);
      quad(b,c,f,e);
      triangle(a,b,e);triangle(b,f,e);
      triangle(d,f,c);
    }
    return new Float32Array(data);
  }
  function applyMaterial(color,material) {
    const c=color.slice();
    if(material==='matte') { c[0]*=.88;c[1]*=.88;c[2]*=.88; }
    else if(material==='metal') { c[0]=Math.min(1,c[0]*1.12+.05);c[1]=Math.min(1,c[1]*1.12+.05);c[2]=Math.min(1,c[2]*1.12+.05); }
    else if(material==='neon') { c[0]=Math.min(1,c[0]*1.28+.08);c[1]=Math.min(1,c[1]*1.28+.08);c[2]=Math.min(1,c[2]*1.28+.08); }
    else if(material==='glass') c[3]=.42;
    return c;
  }
  function wireCubeData() {
    const points = [], corners = [];
    for (const x of [-.5,.5]) for (const y of [-.5,.5]) for (const z of [-.5,.5]) corners.push([x,y,z]);
    for (let i=0;i<corners.length;i++) for (let j=i+1;j<corners.length;j++) {
      const a=corners[i], b=corners[j];
      if (Number(a[0]!==b[0])+Number(a[1]!==b[1])+Number(a[2]!==b[2])===1) {
        points.push(...a,0,1,0,...b,0,1,0);
      }
    }
    return new Float32Array(points);
  }
  function makeGridData() {
    const out = [], extent = 100, spacing = 2, y = -0.51;
    for (let n=-extent;n<=extent;n+=spacing) {
      out.push(-extent,y,n,0,1,0, extent,y,n,0,1,0);
      out.push(n,y,-extent,0,1,0, n,y,extent,0,1,0);
    }
    return new Float32Array(out);
  }
  function makeAxisData(axis) {
    if (axis === 'x') return new Float32Array([-100,-.505,0,0,1,0,100,-.505,0,0,1,0]);
    return new Float32Array([0,-.505,-100,0,1,0,0,-.505,100,0,1,0]);
  }
  function makeMesh(gl, data, mode = gl.TRIANGLES) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return { buffer, count: data.length / 6, mode };
  }
  function terrainData(terrain) {
    const data = [], { width, depth, cellSize, heights } = terrain;
    const point = (x,z) => [(x-(width-1)*.5)*cellSize, heights[z*width+x] || 0, (z-(depth-1)*.5)*cellSize];
    const normal = (a,b,c) => {
      const ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
      const vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
      const n=[uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx], length=Math.hypot(...n)||1;
      return n.map(v=>v/length);
    };
    const add=(p,n)=>data.push(...p,...n);
    for(let z=0;z<depth-1;z++) for(let x=0;x<width-1;x++) {
      const a=point(x,z), b=point(x+1,z), c=point(x+1,z+1), d=point(x,z+1);
      let n=normal(a,b,c); add(a,n); add(b,n); add(c,n);
      n=normal(a,c,d); add(a,n); add(c,n); add(d,n);
    }
    return new Float32Array(data);
  }
  function colorFor(entity) {
    if(Array.isArray(entity.color) && entity.color.length===3) return [...entity.color,1];
    if (/^Spawn(?:\s+\d+)?$/i.test(entity.name)) return [0.22,0.82,0.56,1];
    const palette = [[.34,.66,.82,1],[.57,.43,.83,1],[.30,.72,.62,1],[.86,.57,.34,1],[.58,.65,.76,1]];
    let hash=0; for(let i=0;i<entity.name.length;i++) hash=(hash*31+entity.name.charCodeAt(i))>>>0;
    return palette[hash%palette.length];
  }

  class PortalEditorViewport {
    constructor(canvas, onSelect, onTransform, onTerrainChange) {
      this.canvas = canvas;
      this.onSelect = onSelect;
      this.onTransform = onTransform;
      this.onTerrainChange = onTerrainChange;
      this.terrainMode = null;
      this.brushRadius = 3;
      this.brushStrength = .25;
      const gl = canvas.getContext('webgl', { alpha:false, antialias:true, powerPreference:'high-performance' })
        || canvas.getContext('experimental-webgl');
      if (!gl) throw new Error('This computer/browser does not support WebGL. Update your graphics driver or browser and try again.');
      this.gl = gl;
      this.program = makeProgram(gl);
      this.cube = makeMesh(gl, cubeData());
      this.shapeMeshes = { box:this.cube };
      this.wireCube = makeMesh(gl, wireCubeData(), gl.LINES);
      this.grid = makeMesh(gl, makeGridData(), gl.LINES);
      this.xAxis = makeMesh(gl, makeAxisData('x'), gl.LINES);
      this.zAxis = makeMesh(gl, makeAxisData('z'), gl.LINES);
      const axisLine = (axis) => makeMesh(gl, new Float32Array([
        0,0,0,0,1,0, axis[0],axis[1],axis[2],0,1,0
      ]), gl.LINES);
      this.gizmoX = axisLine([1,0,0]);
      this.gizmoY = axisLine([0,1,0]);
      this.gizmoZ = axisLine([0,0,1]);
      this.terrainMesh = null;
      this.terrainKey = '';
      this.showGrid = true;
      this.yaw = 0.82;
      this.pitch = 0.56;
      this.distance = 34;
      this.target = [0, 0, 0];
      this.viewProjection = identity();
      this.cameraPosition = [0, 0, 34];
      this.drag = null;
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
      this.bindControls();
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(this.program.handle);
      this.resize();
    }
    resize() {
      const rect=this.canvas.getBoundingClientRect(), ratio=Math.min(window.devicePixelRatio||1,1.8);
      const width=Math.max(1,Math.floor(rect.width*ratio)), height=Math.max(1,Math.floor(rect.height*ratio));
      if(this.canvas.width!==width||this.canvas.height!==height){this.canvas.width=width;this.canvas.height=height;}
      this.gl.viewport(0,0,width,height);
    }
    camera() {
      const cp=Math.cos(this.pitch);
      const eye=[
        this.target[0]+Math.sin(this.yaw)*cp*this.distance,
        this.target[1]+Math.sin(this.pitch)*this.distance,
        this.target[2]+Math.cos(this.yaw)*cp*this.distance
      ];
      this.cameraPosition=eye;
      const view=lookAt(eye,this.target,[0,1,0]);
      const projection=perspective(52*Math.PI/180,this.canvas.width/Math.max(1,this.canvas.height),.08,1500);
      this.viewProjection=multiply(projection,view);
    }
    modelFor(entity, inflate=1) {
      let model=translate(entity.position[0],entity.position[1],entity.position[2]);
      model=multiply(model,rotateY(entity.rotation[1]||0));
      model=multiply(model,rotateX(entity.rotation[0]||0));
      model=multiply(model,rotateZ(entity.rotation[2]||0));
      return multiply(model,scale(entity.scale[0]*inflate,entity.scale[1]*inflate,entity.scale[2]*inflate));
    }
    meshFor(shape) {
      const kind=['box','sphere','cylinder','wedge'].includes(shape) ? shape : 'box';
      if(!this.shapeMeshes[kind]) this.shapeMeshes[kind]=makeMesh(this.gl,primitiveData(kind));
      return this.shapeMeshes[kind];
    }
    drawMesh(mesh, model, color, material='standard') {
      const gl=this.gl, p=this.program;
      const tint=applyMaterial(color,material);
      const transparent=tint[3]<1;
      if(transparent){gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);}
      else gl.disable(gl.BLEND);
      gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buffer);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,24,0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,3,gl.FLOAT,false,24,12);
      gl.uniformMatrix4fv(p.vp,false,this.viewProjection);
      gl.uniformMatrix4fv(p.model,false,model);
      gl.uniform4fv(p.color,tint);
      gl.uniform3fv(p.camera,this.cameraPosition);
      gl.drawArrays(mesh.mode,0,mesh.count);
      if(transparent){gl.depthMask(true);gl.disable(gl.BLEND);}
    }
    render(scene, selectedId) {
      this.resize();
      const gl=this.gl;
      this.camera();
      gl.clearColor(.055,.075,.115,1);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.program.handle);
      if(this.showGrid) {
        this.drawMesh(this.grid,identity(),[.22,.27,.36,1]);
        this.drawMesh(this.xAxis,identity(),[.70,.30,.34,1]);
        this.drawMesh(this.zAxis,identity(),[.28,.55,.88,1]);
      }
      const terrain=scene.terrain;
      if(terrain?.enabled) {
        const key=[terrain.width,terrain.depth,terrain.cellSize,terrain.heights.join(',')].join('|');
        if(key!==this.terrainKey) {
          if(this.terrainMesh) gl.deleteBuffer(this.terrainMesh.buffer);
          this.terrainMesh=makeMesh(gl,terrainData(terrain));
          this.terrainKey=key;
        }
        if(this.terrainMesh) this.drawMesh(this.terrainMesh,identity(),[.25,.53,.36,1]);
      } else if(this.terrainMesh) {
        gl.deleteBuffer(this.terrainMesh.buffer); this.terrainMesh=null; this.terrainKey='';
      }
      for(const entity of scene.entities) {
        if(!entity.active || entity.name.startsWith('Player ')) continue;
        const isSpawn=/^Spawn(?:\s+\d+)?$/i.test(entity.name);
        let model=this.modelFor(entity);
        let color=colorFor(entity);
        if(isSpawn) {
          model=multiply(model,scale(.9,.16,.9));
          color=[.14,.72,.49,1];
        }
        if(entity.id===selectedId) color=[.63,.48,.98,1];
        this.drawMesh(this.meshFor(entity.shape),model,color,entity.material);
        if(entity.id===selectedId) this.drawMesh(this.wireCube,this.modelFor(entity,1.025),[.96,.88,1,1]);
      }
      this.drawMoveGizmo(scene,selectedId);
    }
    gizmoOrigin(entity) {
      return [entity.position[0],entity.position[1]+Math.abs(entity.scale[1])*.5+.22,entity.position[2]];
    }
    gizmoLength(entity) {
      return Math.max(2.5,Math.min(7,Math.max(...entity.scale.map(v=>Math.abs(v)))*.35+2));
    }
    drawMoveGizmo(scene,selectedId) {
      const entity=scene.entities.find(item=>item.id===selectedId && item.active);
      if(!entity) return;
      const origin=this.gizmoOrigin(entity), length=this.gizmoLength(entity);
      const base=translate(origin[0],origin[1],origin[2]);
      this.drawMesh(this.gizmoX,multiply(base,scale(length,1,1)),[.96,.31,.34,1]);
      this.drawMesh(this.gizmoY,multiply(base,scale(1,length,1)),[.30,.86,.54,1]);
      this.drawMesh(this.gizmoZ,multiply(base,scale(1,1,length)),[.35,.61,1,1]);
      this.drawMesh(this.cube,multiply(translate(origin[0]+length,origin[1],origin[2]),scale(.18,.18,.18)),[.96,.31,.34,1]);
      this.drawMesh(this.cube,multiply(translate(origin[0],origin[1]+length,origin[2]),scale(.18,.18,.18)),[.30,.86,.54,1]);
      this.drawMesh(this.cube,multiply(translate(origin[0],origin[1],origin[2]+length),scale(.18,.18,.18)),[.35,.61,1,1]);
    }
    pickMoveAxis(scene,selectedId,x,y) {
      const entity=scene.entities.find(item=>item.id===selectedId && item.active);
      if(!entity) return null;
      const origin=this.gizmoOrigin(entity), length=this.gizmoLength(entity);
      const start=this.project(origin);
      if(!start) return null;
      const axes=[
        {index:0,vector:[1,0,0]},
        {index:1,vector:[0,1,0]},
        {index:2,vector:[0,0,1]}
      ];
      let best=null, bestDistance=12;
      for(const axis of axes) {
        const end=this.project(origin.map((value,i)=>value+axis.vector[i]*length));
        if(!end) continue;
        const dx=end.x-start.x,dy=end.y-start.y;
        const length2=dx*dx+dy*dy;
        if(length2<1) continue;
        const t=Math.max(0,Math.min(1,((x-start.x)*dx+(y-start.y)*dy)/length2));
        const distance=Math.hypot(x-(start.x+t*dx),y-(start.y+t*dy));
        if(distance<bestDistance) { bestDistance=distance; best=axis; }
      }
      return best;
    }
    project(point) {
      const m=this.viewProjection;
      const x=point[0],y=point[1],z=point[2];
      const cx=m[0]*x+m[4]*y+m[8]*z+m[12];
      const cy=m[1]*x+m[5]*y+m[9]*z+m[13];
      const cw=m[3]*x+m[7]*y+m[11]*z+m[15];
      if(cw<=0) return null;
      return {
        x:(cx/cw+1)*.5*this.canvas.clientWidth,
        y:(1-cy/cw)*.5*this.canvas.clientHeight,
        depth:cw
      };
    }
    pick(scene,x,y) {
      let best=null, bestDepth=Infinity;
      for(const entity of scene.entities) {
        if(!entity.active || entity.name.startsWith('Player ')) continue;
        const p=this.project(entity.position);
        if(!p) continue;
        const radius3d=Math.hypot(...entity.scale.map(v=>Math.abs(v)*.5));
        const projectionScale=(this.canvas.clientHeight*.5)/Math.tan(52*Math.PI/360);
        const radius=Math.max(15,radius3d*projectionScale/p.depth);
        const distance=Math.hypot(p.x-x,p.y-y);
        if(distance<=radius && p.depth<bestDepth) { best=entity.id; bestDepth=p.depth; }
      }
      return best;
    }
    frameAll(scene) {
      const entities=scene.entities.filter(e=>e.active);
      if(!entities.length) { this.target=[0,0,0]; this.distance=34; return; }
      const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
      for(const entity of entities) for(let axis=0;axis<3;axis++) {
        const extent=Math.abs(entity.scale[axis])*.5;
        min[axis]=Math.min(min[axis],entity.position[axis]-extent);
        max[axis]=Math.max(max[axis],entity.position[axis]+extent);
      }
      this.target=min.map((value,i)=>(value+max[i])*.5);
      const span=Math.max(8,...max.map((value,i)=>value-min[i]));
      this.distance=Math.max(10,Math.min(450,span*1.65));
    }
    setGrid(value) { this.showGrid=Boolean(value); }
    setTerrainTool(mode, radius=this.brushRadius, strength=this.brushStrength) {
      this.terrainMode = mode === 'raise' || mode === 'lower' ? mode : null;
      this.brushRadius = Math.max(1,Math.min(12,Number(radius)||3));
      this.brushStrength = Math.max(.05,Math.min(2,Number(strength)||.25));
    }
    paintTerrain(scene,clientX,clientY) {
      const terrain=scene?.terrain;
      if(!terrain?.enabled || !Array.isArray(terrain.heights)) return false;
      const rect=this.canvas.getBoundingClientRect();
      const x=clientX-rect.left,y=clientY-rect.top;
      const center=this.project([0,0,0]), neighbor=this.project([terrain.cellSize,0,0]);
      const cellPixels=center&&neighbor?Math.hypot(neighbor.x-center.x,neighbor.y-center.y):8;
      const radiusPixels=Math.max(7,cellPixels*this.brushRadius);
      const direction=this.terrainMode==='lower'?-1:1;
      let changed=false;
      for(let z=0;z<terrain.depth;z++) for(let ix=0;ix<terrain.width;ix++) {
        const index=z*terrain.width+ix;
        const world=[
          (ix-(terrain.width-1)*.5)*terrain.cellSize,
          terrain.heights[index]||0,
          (z-(terrain.depth-1)*.5)*terrain.cellSize
        ];
        const point=this.project(world);
        if(!point) continue;
        const distance=Math.hypot(point.x-x,point.y-y);
        if(distance>radiusPixels) continue;
        const falloff=1-distance/radiusPixels;
        const amount=direction*this.brushStrength*falloff*falloff*.12;
        const next=Math.max(-30,Math.min(80,world[1]+amount));
        if(Math.abs(next-world[1])>.0001) { terrain.heights[index]=next; changed=true; }
      }
      if(changed) {
        this.terrainKey='';
        this.onTerrainChange?.(terrain);
        this.render(scene,this.lastSelected);
      }
      return changed;
    }
    bindControls() {
      const canvas=this.canvas;
      canvas.addEventListener('contextmenu',event=>event.preventDefault());
      canvas.addEventListener('pointerdown',event=>{
        canvas.setPointerCapture(event.pointerId);
        const rect=canvas.getBoundingClientRect();
        const x=event.clientX-rect.left, y=event.clientY-rect.top;
        if(event.button===0 && this.terrainMode && this.lastScene?.terrain?.enabled) {
          this.drag={x:event.clientX,y:event.clientY,moved:false,mode:'terrain'};
          this.paintTerrain(this.lastScene,event.clientX,event.clientY);
          return;
        }
        const axis=event.button===0 && this.lastScene
          ? this.pickMoveAxis(this.lastScene,this.lastSelected,x,y) : null;
        if(axis) {
          const entity=this.lastScene.entities.find(item=>item.id===this.lastSelected);
          const origin=this.gizmoOrigin(entity), length=this.gizmoLength(entity);
          const end=origin.map((value,i)=>value+axis.vector[i]);
          const a=this.project(origin), b=this.project(end);
          const vx=b.x-a.x, vy=b.y-a.y, pixelsPerUnit=Math.hypot(vx,vy);
          const magnitude=pixelsPerUnit>0?(pixelsPerUnit):1;
          this.drag={
            x:event.clientX,y:event.clientY,moved:false,mode:'move',
            axis:axis.index,axisScreen:[vx/magnitude,vy/magnitude],pixelsPerUnit:magnitude,
            pointerStartX:event.clientX,pointerStartY:event.clientY,
            startPosition:[...entity.position],entityId:entity.id
          };
        } else {
          this.drag={x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,moved:false,mode:(event.button===1||event.button===2)?'pan':'orbit'};
        }
      });
      canvas.addEventListener('pointermove',event=>{
        if(!this.drag) return;
        const dx=event.clientX-this.drag.x, dy=event.clientY-this.drag.y;
        if(Math.abs(event.clientX-(this.drag.startX??this.drag.pointerStartX??this.drag.x))+Math.abs(event.clientY-(this.drag.startY??this.drag.pointerStartY??this.drag.y))>3) this.drag.moved=true;
        if(this.drag.mode==='terrain') {
          if(Math.abs(dx)+Math.abs(dy)>0) {
            this.drag.moved=true;
            this.paintTerrain(this.lastScene,event.clientX,event.clientY);
          }
        } else if(this.drag.mode==='move') {
          const totalX=event.clientX-this.drag.pointerStartX;
          const totalY=event.clientY-this.drag.pointerStartY;
          const amount=(totalX*this.drag.axisScreen[0]+totalY*this.drag.axisScreen[1])/this.drag.pixelsPerUnit;
          const entity=this.lastScene?.entities.find(item=>item.id===this.drag.entityId);
          if(entity) {
            entity.position[this.drag.axis]=this.drag.startPosition[this.drag.axis]+(event.shiftKey?Math.round(amount*2)/2:amount);
            this.onTransform?.(entity);
            this.render(this.lastScene,this.lastSelected);
          }
        } else if(this.drag.moved) {
          if(this.drag.mode==='orbit') {
            this.yaw-=dx*.008;
            this.pitch=Math.max(.08,Math.min(1.48,this.pitch+dy*.008));
          } else {
            const amount=this.distance/Math.max(250,canvas.clientHeight)*1.3;
            this.target[0]-=Math.cos(this.yaw)*dx*amount;
            this.target[2]+=Math.sin(this.yaw)*dx*amount;
            this.target[1]+=dy*amount;
          }
          this.render(this.lastScene,this.lastSelected);
        }
        this.drag.x=event.clientX; this.drag.y=event.clientY;
      });
      canvas.addEventListener('pointerup',event=>{
        if(!this.drag) return;
        const wasClick=!this.drag.moved && this.drag.mode==='orbit';
        const moved=this.drag.mode==='move' && this.drag.moved;
        const sculpted=this.drag.mode==='terrain' && this.drag.moved;
        this.drag=null;
        if(wasClick && this.lastScene) {
          const rect=canvas.getBoundingClientRect();
          this.onSelect?.(this.pick(this.lastScene,event.clientX-rect.left,event.clientY-rect.top));
        }
        if(moved && this.lastScene) this.render(this.lastScene,this.lastSelected);
        if(sculpted && this.lastScene) this.render(this.lastScene,this.lastSelected);
      });
      canvas.addEventListener('pointercancel',()=>{this.drag=null;});
      canvas.addEventListener('wheel',event=>{
        event.preventDefault();
        this.distance=Math.max(2.5,Math.min(900,this.distance*Math.exp(event.deltaY*.001)));
        if(this.lastScene) this.render(this.lastScene,this.lastSelected);
      },{passive:false});
      canvas.addEventListener('dblclick',event=>{
        if(!this.lastScene) return;
        const rect=canvas.getBoundingClientRect();
        const selected=this.pick(this.lastScene,event.clientX-rect.left,event.clientY-rect.top);
        const entity=this.lastScene.entities.find(e=>e.id===selected);
        if(entity) {
          this.target=[...entity.position];
          this.render(this.lastScene,this.lastSelected);
        }
      });
    }
    draw(scene, selectedId) {
      this.lastScene=scene;
      this.lastSelected=selectedId;
      this.render(scene,selectedId);
    }
  }

  window.PortalEditorViewport = PortalEditorViewport;
})();