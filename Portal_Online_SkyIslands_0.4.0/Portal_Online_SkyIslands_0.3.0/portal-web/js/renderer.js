const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec2 aUv;
attribute vec4 aTangent;
uniform mat4 uViewProjection;
uniform mat4 uModel;
uniform mat3 uNormalMatrix;
varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec2 vUv;
varying vec4 vTangent;
void main() {
  vec4 worldPosition = uModel * vec4(aPosition, 1.0);
  gl_Position = uViewProjection * worldPosition;
  vNormal = normalize(uNormalMatrix * aNormal);
  vWorldPosition = worldPosition.xyz;
  vUv = aUv;
  vTangent = vec4(normalize(uNormalMatrix * aTangent.xyz), aTangent.w);
}`;
const FRAGMENT_SHADER = `
precision mediump float;
uniform vec4 uColor;
uniform vec3 uCameraPosition;
uniform float uMaterial;
uniform sampler2D uBaseColorTexture;
uniform float uHasTexture;
uniform float uVehiclePbr;
uniform sampler2D uMetallicRoughnessTexture;
uniform float uHasMetallicRoughnessTexture;
uniform sampler2D uNormalTexture;
uniform float uHasNormalTexture;
uniform sampler2D uEmissiveTexture;
uniform float uHasEmissiveTexture;
uniform sampler2D uOcclusionTexture;
uniform float uHasOcclusionTexture;
uniform float uBaseColorSrgb;
uniform float uEmissiveSrgb;
uniform float uMetalnessFactor;
uniform float uRoughnessFactor;
uniform vec2 uNormalScale;
uniform vec3 uEmissiveFactor;
uniform float uOcclusionStrength;
uniform float uAlphaCutoff;
varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec2 vUv;
varying vec4 vTangent;

vec3 srgbToLinear(vec3 value) {
  vec3 low = value / 12.92;
  vec3 high = pow((value + 0.055) / 1.055, vec3(2.4));
  return mix(low, high, step(vec3(0.04045), value));
}
vec3 linearToSrgb(vec3 value) {
  vec3 safeValue = max(value, vec3(0.0));
  vec3 low = safeValue * 12.92;
  vec3 high = 1.055 * pow(safeValue, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), safeValue));
}
void main() {
  vec3 viewDirection = normalize(uCameraPosition - vWorldPosition);
  vec4 texel = uHasTexture > 0.5 ? texture2D(uBaseColorTexture, vUv) : vec4(1.0);
  if (uVehiclePbr > 0.5) {
    float alpha = uColor.a * texel.a;
    if (alpha < uAlphaCutoff) discard;

    vec3 baseSample = uBaseColorSrgb > 0.5 ? srgbToLinear(texel.rgb) : texel.rgb;
    vec3 baseColor = max(uColor.rgb * baseSample, vec3(0.0));
    vec3 normal = normalize(vNormal + vec3(0.00001));

    if (uHasNormalTexture > 0.5) {
      vec3 tangent = normalize(vTangent.xyz - normal * dot(normal, vTangent.xyz));
      vec3 bitangent = normalize(cross(normal, tangent)) * vTangent.w;
      vec3 sampledNormal = texture2D(uNormalTexture, vUv).xyz * 2.0 - 1.0;
      sampledNormal.xy *= uNormalScale;
      normal = normalize(mat3(tangent, bitangent, normal) * sampledNormal);
    }

    vec4 metalRoughSample = uHasMetallicRoughnessTexture > 0.5
      ? texture2D(uMetallicRoughnessTexture, vUv) : vec4(1.0);
    float metallic = clamp(uMetalnessFactor * metalRoughSample.b, 0.0, 1.0);
    float roughness = clamp(uRoughnessFactor * metalRoughSample.g, 0.045, 1.0);

    vec3 lightDirection = normalize(vec3(-0.45, 0.85, 0.42));
    vec3 halfwayDirection = normalize(lightDirection + viewDirection);
    float ndl = max(dot(normal, lightDirection), 0.0);
    float ndv = max(dot(normal, viewDirection), 0.045);
    float ndh = max(dot(normal, halfwayDirection), 0.0);
    float roughnessSquared = roughness * roughness;
    float specularPower = mix(180.0, 5.0, roughnessSquared);
    float specularLobe = pow(ndh, specularPower);
    vec3 f0 = mix(vec3(0.04), baseColor, metallic);
    vec3 specular = f0 * specularLobe * mix(0.42, 0.075, roughness);
    vec3 diffuse = baseColor * (1.0 - metallic) * (0.19 + ndl * 0.9);

    float occlusion = 1.0;
    if (uHasOcclusionTexture > 0.5) {
      float sampledOcclusion = texture2D(uOcclusionTexture, vUv).r;
      occlusion = mix(1.0, sampledOcclusion, clamp(uOcclusionStrength, 0.0, 1.0));
    }
    vec3 emissiveSample = uHasEmissiveTexture > 0.5 ? texture2D(uEmissiveTexture, vUv).rgb : vec3(1.0);
    if (uEmissiveSrgb > 0.5) emissiveSample = srgbToLinear(emissiveSample);
    vec3 emissive = uEmissiveFactor * emissiveSample;

    float ambient = 0.24 + 0.13 * max(normal.y, 0.0);
    vec3 litColor = diffuse * ambient * occlusion + diffuse * ndl * 0.78 + specular + emissive;
    float fresnel = pow(1.0 - ndv, 5.0);
    litColor += f0 * fresnel * 0.12;
    float fog = smoothstep(48.0, 145.0, distance(uCameraPosition, vWorldPosition));
    vec3 sky = vec3(0.47, 0.68, 0.82);
    gl_FragColor = vec4(linearToSrgb(mix(litColor, sky, fog)), alpha);
    return;
  }

  vec3 n = normalize(vNormal + vec3(0.0001));
  vec3 lightDirection = normalize(vec3(-0.45, 0.85, 0.42));
  float ndl = dot(n, lightDirection);
  float wrappedDiffuse = max((ndl + 0.30) / 1.30, 0.0);
  float ambient = 0.57 + 0.16 * max(n.y, 0.0) + 0.07 * max(-n.y, 0.0);
  vec3 base = uColor.rgb * texel.rgb;
  vec3 litColor = base * (ambient + wrappedDiffuse * 0.42);
  float specularPower = 26.0;
  float specularStrength = 0.10;
  vec3 specularTint = vec3(1.0);
  if (uMaterial > 0.5 && uMaterial < 1.5) {
    specularPower = 48.0;
    specularStrength = 0.20;
  }
  if (uMaterial > 1.5 && uMaterial < 2.5) {
    specularPower = 64.0;
    specularStrength = 0.58;
    specularTint = vec3(0.86, 0.92, 1.0);
    litColor = base * (0.32 + wrappedDiffuse * 0.66);
  }
  if (uMaterial > 2.5 && uMaterial < 3.5) {
    litColor = base * (1.12 + wrappedDiffuse * 0.22) + base * 0.25;
    specularStrength = 0.0;
  }
  if (uMaterial > 3.5 && uMaterial < 4.5) {
    specularPower = 18.0;
    specularStrength = 0.075;
    specularTint = vec3(1.0, 0.86, 0.76);
    float subsurface = pow(max(dot(-lightDirection, viewDirection), 0.0), 2.0) * 0.11;
    litColor += vec3(1.0, 0.62, 0.43) * subsurface;
  }
  if (uMaterial > 4.5 && uMaterial < 5.5) {
    specularPower = 38.0;
    specularStrength = 0.055;
    specularTint = vec3(0.82, 0.88, 1.0);
    litColor *= 0.98;
  }
  if (uMaterial > 5.5 && uMaterial < 6.5) {
    specularPower = 42.0;
    specularStrength = 0.16;
    specularTint = vec3(0.88, 0.82, 1.0);
  }
  float specular = pow(max(dot(reflect(-lightDirection, n), viewDirection), 0.0), specularPower);
  float fresnel = pow(1.0 - max(dot(n, viewDirection), 0.0), 2.4);
  litColor += specularTint * (specular * specularStrength);
  litColor += base * fresnel * (uMaterial > 3.5 && uMaterial < 4.5 ? 0.035 : 0.075);
  float fog = uMaterial > 2.5 && uMaterial < 3.5 ? 0.0 : smoothstep(48.0, 145.0, distance(uCameraPosition, vWorldPosition));
  vec3 sky = vec3(0.47, 0.68, 0.82);
  gl_FragColor = vec4(mix(litColor, sky, fog), uColor.a * texel.a);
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
  gl.bindAttribLocation(p, 2, 'aUv');
  gl.bindAttribLocation(p, 3, 'aTangent');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Portal WebGL link error: ${gl.getProgramInfoLog(p)}`);
  const uniform = (name) => gl.getUniformLocation(p, name);
  return {
    handle: p, vp: uniform('uViewProjection'), model: uniform('uModel'),
    normal: uniform('uNormalMatrix'), color: uniform('uColor'),
    camera: uniform('uCameraPosition'), material: uniform('uMaterial'),
    texture: uniform('uBaseColorTexture'), hasTexture: uniform('uHasTexture'),
    vehiclePbr: uniform('uVehiclePbr'),
    metallicRoughnessTexture: uniform('uMetallicRoughnessTexture'),
    hasMetallicRoughnessTexture: uniform('uHasMetallicRoughnessTexture'),
    normalTexture: uniform('uNormalTexture'), hasNormalTexture: uniform('uHasNormalTexture'),
    emissiveTexture: uniform('uEmissiveTexture'), hasEmissiveTexture: uniform('uHasEmissiveTexture'),
    occlusionTexture: uniform('uOcclusionTexture'), hasOcclusionTexture: uniform('uHasOcclusionTexture'),
    baseColorSrgb: uniform('uBaseColorSrgb'), emissiveSrgb: uniform('uEmissiveSrgb'),
    metalnessFactor: uniform('uMetalnessFactor'), roughnessFactor: uniform('uRoughnessFactor'),
    normalScale: uniform('uNormalScale'), emissiveFactor: uniform('uEmissiveFactor'),
    occlusionStrength: uniform('uOcclusionStrength'), alphaCutoff: uniform('uAlphaCutoff')
  };
}
function portalTextureProgram(gl) {
  const vertexSource = `
precision mediump float;
attribute vec3 aPosition;
attribute vec2 aTexCoord;
uniform mat4 uViewProjection;
uniform mat4 uModel;
varying vec2 vTexCoord;
void main() { gl_Position = uViewProjection * uModel * vec4(aPosition,1.0); vTexCoord = aTexCoord; }`;
  const fragmentSource = `
precision mediump float;
uniform sampler2D uPortalTexture;
varying vec2 vTexCoord;
void main() { gl_FragColor = texture2D(uPortalTexture,vTexCoord); }`;
  const p=gl.createProgram();
  gl.attachShader(p,shader(gl,gl.VERTEX_SHADER,vertexSource));
  gl.attachShader(p,shader(gl,gl.FRAGMENT_SHADER,fragmentSource));
  gl.bindAttribLocation(p,0,'aPosition'); gl.bindAttribLocation(p,1,'aTexCoord'); gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(`Portal texture shader link error: ${gl.getProgramInfoLog(p)}`);
  return {handle:p,viewProjection:gl.getUniformLocation(p,'uViewProjection'),model:gl.getUniformLocation(p,'uModel'),texture:gl.getUniformLocation(p,'uPortalTexture')};
}
function portalQuadMesh(gl) {
  const data=new Float32Array([-.5,-.5,0,0,0,.5,-.5,0,1,0,.5,.5,0,1,1,-.5,-.5,0,0,0,.5,.5,0,1,1,-.5,.5,0,0,1]);
  const buffer=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,buffer); gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
  return {buffer,count:6,mode:gl.TRIANGLES};
}
export function transformPortalPoint(point,source,destination) {
  const angle=(Number(destination.yaw)||0)-(Number(source.yaw)||0)+Math.PI;
  const cosine=Math.cos(angle),sine=Math.sin(angle);
  const dx=point[0]-source.x,dz=point[2]-source.z;
  return [destination.x+cosine*dx+sine*dz,destination.y+(point[1]-source.y),destination.z-sine*dx+cosine*dz];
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

function roundedCubeData(radius = 0.075, subdivisions = 5) {
  const data = [];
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



function sphereData(latitudeBands = 24, longitudeBands = 32) {
  const data = [];
  const point = (latitude, longitude) => {
    const theta = latitude * Math.PI;
    const phi = longitude * Math.PI * 2;
    const y = Math.cos(theta) * .5;
    const ring = Math.sin(theta) * .5;
    return [ring * Math.cos(phi), y, ring * Math.sin(phi)];
  };
  const triangle = (a, b, c) => {
    for (const p of [a, b, c]) {
      const length = Math.hypot(...p) || 1;
      data.push(...p, p[0] / length, p[1] / length, p[2] / length);
    }
  };
  for (let y = 0; y < latitudeBands; y++) {
    for (let x = 0; x < longitudeBands; x++) {
      const a = point(y / latitudeBands, x / longitudeBands);
      const b = point((y + 1) / latitudeBands, x / longitudeBands);
      const c = point((y + 1) / latitudeBands, (x + 1) / longitudeBands);
      const d = point(y / latitudeBands, (x + 1) / longitudeBands);
      triangle(a, b, c);
      triangle(a, c, d);
    }
  }
  return new Float32Array(data);
}


const HUMAN_HEAD_PROFILE = [
  [-.50,.055,.085],[-.46,.17,.18],[-.34,.32,.29],[-.18,.435,.375],
  [-.02,.485,.415],[.14,.475,.405],[.29,.415,.355],[.41,.305,.275],
  [.48,.145,.14],[.50,.025,.025]
];
const HUMAN_TORSO_PROFILE = [
  [-.50,.32,.29],[-.43,.39,.34],[-.28,.445,.385],[-.10,.43,.37],
  [.08,.44,.355],[.25,.49,.35],[.38,.465,.315],[.46,.365,.255],[.50,.27,.205]
];
const HUMAN_PELVIS_PROFILE = [
  [-.50,.28,.27],[-.42,.38,.35],[-.22,.49,.43],[.02,.48,.415],
  [.25,.39,.35],[.43,.265,.25],[.50,.105,.10]
];
const HUMAN_CAPSULE_PROFILE = [
  [-.50,.015,.015],[-.46,.22,.22],[-.35,.39,.39],[-.16,.48,.48],
  [.16,.48,.48],[.35,.39,.39],[.46,.22,.22],[.50,.015,.015]
];

function profileMeshData(profile, segments = 36) {
  const data = [];
  const vertex = (ringIndex, angle) => {
    const [y, rx, rz] = profile[ringIndex];
    const cosine = Math.cos(angle), sine = Math.sin(angle);
    const previous = profile[Math.max(0, ringIndex - 1)];
    const next = profile[Math.min(profile.length - 1, ringIndex + 1)];
    const span = next[0] - previous[0] || 1;
    const slopeX = (next[1] - previous[1]) / span;
    const slopeZ = (next[2] - previous[2]) / span;
    let nx = cosine / Math.max(.025, rx);
    let nz = sine / Math.max(.025, rz);
    let ny = -(slopeX * cosine * cosine + slopeZ * sine * sine);
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    return [rx * cosine, y, rz * sine, nx, ny, nz];
  };
  for (let ring = 0; ring < profile.length - 1; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a0 = segment / segments * Math.PI * 2;
      const a1 = (segment + 1) / segments * Math.PI * 2;
      const a = vertex(ring, a0);
      const b = vertex(ring + 1, a0);
      const c = vertex(ring + 1, a1);
      const d = vertex(ring, a1);
      data.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return new Float32Array(data);
}

function facialCurveData(points, radius = .055, sides = 8) {
  const data = [];
  const rings = points.map((point, index) => {
    const previous = points[Math.max(0, index - 1)];
    const next = points[Math.min(points.length - 1, index + 1)];
    let tx = next[0] - previous[0], ty = next[1] - previous[1];
    const tangentLength = Math.hypot(tx, ty) || 1;
    tx /= tangentLength; ty /= tangentLength;
    const nx = -ty, ny = tx;
    const vertices = [];
    for (let side = 0; side < sides; side++) {
      const angle = side / sides * Math.PI * 2;
      const across = Math.cos(angle), depth = Math.sin(angle);
      vertices.push([
        point[0] + nx * radius * across,
        point[1] + ny * radius * across,
        radius * depth,
        nx * across, ny * across, depth
      ]);
    }
    return vertices;
  });
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let side = 0; side < sides; side++) {
      const nextSide = (side + 1) % sides;
      const a = rings[ring][side], b = rings[ring + 1][side];
      const c = rings[ring + 1][nextSide], d = rings[ring][nextSide];
      data.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return new Float32Array(data);
}

const SMILE_CURVE_POINTS = Array.from({ length: 19 }, (_, index) => {
  const x = -.5 + index / 18;
  return [x, -.12 + .24 * (2 * x) ** 2];
});
const BROW_CURVE_POINTS = Array.from({ length: 13 }, (_, index) => {
  const x = -.5 + index / 12;
  return [x, -.12 + .22 * (1 - (2 * x) ** 2)];
});

function cylinderData(segments = 28) {
  const data = [];
  const vertex = (x, y, z, nx, ny, nz) => data.push(x, y, z, nx, ny, nz);
  for (let i = 0; i < segments; i++) {
    const a = i / segments * Math.PI * 2;
    const b = (i + 1) / segments * Math.PI * 2;
    const ax = Math.cos(a) * 0.5, az = Math.sin(a) * 0.5;
    const bx = Math.cos(b) * 0.5, bz = Math.sin(b) * 0.5;
    vertex(ax, -0.5, az, Math.cos(a), 0, Math.sin(a));
    vertex(bx, -0.5, bz, Math.cos(b), 0, Math.sin(b));
    vertex(bx, 0.5, bz, Math.cos(b), 0, Math.sin(b));
    vertex(ax, -0.5, az, Math.cos(a), 0, Math.sin(a));
    vertex(bx, 0.5, bz, Math.cos(b), 0, Math.sin(b));
    vertex(ax, 0.5, az, Math.cos(a), 0, Math.sin(a));
    vertex(0, 0.5, 0, 0, 1, 0);
    vertex(bx, 0.5, bz, 0, 1, 0);
    vertex(ax, 0.5, az, 0, 1, 0);
    vertex(0, -0.5, 0, 0, -1, 0);
    vertex(ax, -0.5, az, 0, -1, 0);
    vertex(bx, -0.5, bz, 0, -1, 0);
  }
  return new Float32Array(data);
}

function wedgeData() {
  const data = [];
  const triangle = (a, b, c) => {
    const u = b.map((value, i) => value - a[i]);
    const v = c.map((value, i) => value - a[i]);
    const normal = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0]
    ];
    const length = Math.hypot(...normal) || 1;
    const n = normal.map((value) => value / length);
    for (const point of [a, b, c]) data.push(...point, ...n);
  };
  const A = [-0.5, -0.5, -0.5], B = [0.5, -0.5, -0.5];
  const C = [0.5, -0.5, 0.5], D = [-0.5, -0.5, 0.5];
  const E = [-0.5, 0.5, -0.5], F = [0.5, 0.5, -0.5];
  triangle(A, B, C); triangle(A, C, D);
  triangle(A, E, F); triangle(A, F, B);
  triangle(A, D, E);
  triangle(B, F, C);
  triangle(E, C, F); triangle(E, D, C);
  return new Float32Array(data);
}

function hairCapData(latitudeBands = 16, longitudeBands = 32) {
  const data = [];
  const point = (latitude, longitude) => {
    const phi = longitude * Math.PI * 2;
    const front = Math.max(0, Math.sin(phi));
    const back = Math.max(0, -Math.sin(phi));
    const side = Math.abs(Math.cos(phi));
    // A lower, curved hairline follows the forehead and temples rather than making a high cap.
    const edgeAngle = 1.98 + side * .16 + back * .18 - front * .08;
    const theta = latitude * edgeAngle;
    const y = Math.cos(theta) * .5;
    const ring = Math.sin(theta) * .5;
    return [ring * Math.cos(phi), y, ring * Math.sin(phi)];
  };
  const triangle = (a, b, c) => {
    for (const p of [a, b, c]) {
      const length = Math.hypot(...p) || 1;
      data.push(...p, p[0] / length, p[1] / length, p[2] / length);
    }
  };
  for (let y = 0; y < latitudeBands; y++) {
    for (let x = 0; x < longitudeBands; x++) {
      const a = point(y / latitudeBands, x / longitudeBands);
      const b = point((y + 1) / latitudeBands, x / longitudeBands);
      const c = point((y + 1) / latitudeBands, (x + 1) / longitudeBands);
      const d = point(y / latitudeBands, (x + 1) / longitudeBands);
      triangle(a, b, c);
      triangle(a, c, d);
    }
  }
  return new Float32Array(data);
}

function hairSpikeData() {
  const data = [];
  const base = [
    [-.5, -.5, -.5], [.5, -.5, -.5],
    [.5, -.5, .5], [-.5, -.5, .5]
  ];
  const tip = [0, .5, 0];
  const triangle = (a, b, c) => {
    const ab = [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
    const ac = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
    let n = [
      ab[1]*ac[2]-ab[2]*ac[1],
      ab[2]*ac[0]-ab[0]*ac[2],
      ab[0]*ac[1]-ab[1]*ac[0]
    ];
    const length = Math.hypot(...n) || 1;
    n = n.map(value => value / length);
    for (const p of [a,b,c]) data.push(...p,...n);
  };
  triangle(base[0], base[2], base[1]);
  triangle(base[0], base[3], base[2]);
  for (let i=0;i<4;i++) triangle(base[i],base[(i+1)%4],tip);
  return new Float32Array(data);
}

function hairLockData(radialSegments = 12) {
  const data = [];
  // A rounded root tapers to a soft point, so fringe pieces read as locks rather than beads.
  const rings = [
    [.50, -.20, .12], [.34, -.13, .32], [.12, -.04, .44],
    [-.12, .08, .36], [-.34, .22, .19], [-.50, .29, .01]
  ];
  const point = (ringIndex, angle) => {
    const [y, bend, radius] = rings[ringIndex];
    return [bend + Math.cos(angle) * radius, y, Math.sin(angle) * radius];
  };
  const normal = (ringIndex, angle) => {
    const previous = rings[Math.max(0, ringIndex - 1)];
    const next = rings[Math.min(rings.length - 1, ringIndex + 1)];
    const span = next[0] - previous[0] || 1;
    const radiusSlope = (next[2] - previous[2]) / span;
    const bendSlope = (next[1] - previous[1]) / span;
    const value = [Math.cos(angle), -(radiusSlope + bendSlope * Math.cos(angle)), Math.sin(angle)];
    const length = Math.hypot(...value) || 1;
    return value.map(component => component / length);
  };
  const triangle = (a, b, c, na, nb, nc) => {
    data.push(...a, ...na, ...b, ...nb, ...c, ...nc);
  };
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let segment = 0; segment < radialSegments; segment++) {
      const a0 = segment / radialSegments * Math.PI * 2;
      const a1 = (segment + 1) / radialSegments * Math.PI * 2;
      const a = point(ring, a0), b = point(ring + 1, a0);
      const c = point(ring + 1, a1), d = point(ring, a1);
      triangle(a, b, c, normal(ring, a0), normal(ring + 1, a0), normal(ring + 1, a1));
      triangle(a, c, d, normal(ring, a0), normal(ring + 1, a1), normal(ring, a1));
    }
  }
  return new Float32Array(data);
}

function haloRingData(ringSegments = 40, tubeSegments = 12) {
  const data = [];
  const majorRadius = .5;
  const tubeRadius = .065;
  const point = (ring, tube) => {
    const around = ring / ringSegments * Math.PI * 2;
    const aroundTube = tube / tubeSegments * Math.PI * 2;
    const radial = majorRadius + Math.cos(aroundTube) * tubeRadius;
    const normal = [
      Math.cos(aroundTube) * Math.cos(around),
      Math.sin(aroundTube),
      Math.cos(aroundTube) * Math.sin(around)
    ];
    return [
      radial * Math.cos(around),
      tubeRadius * Math.sin(aroundTube),
      radial * Math.sin(around),
      ...normal
    ];
  };
  const triangle = (a, b, c) => data.push(...a, ...b, ...c);
  for (let ring = 0; ring < ringSegments; ring++) {
    for (let tube = 0; tube < tubeSegments; tube++) {
      const a = point(ring, tube);
      const b = point(ring + 1, tube);
      const c = point(ring + 1, tube + 1);
      const d = point(ring, tube + 1);
      triangle(a, b, c);
      triangle(a, c, d);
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

function createMesh(gl, data, mode = gl.TRIANGLES, strideFloats = 6) {
  const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return { buffer, count: data.length / strideFloats, mode, strideBytes: strideFloats * 4, hasUv: strideFloats >= 8, hasTangent: strideFloats >= 12 };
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
function entityColor(name, customColor = 'auto') {
  if (typeof customColor === 'string' && /^#[0-9a-f]{6}$/i.test(customColor)) {
    return [1, 3, 5].map((start) => parseInt(customColor.slice(start, start + 2), 16) / 255).concat(1);
  }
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

// Switch to first-person before the orbit camera can crowd or clip through the avatar.
const MIN_CAMERA_DISTANCE = 1.65;
const FIRST_PERSON_ZOOM_DISTANCE = 1.7;

function removeVehicleHelperNodes(root) {
  const helperName = /(?:collision|collider|hitbox|physics|bounding[_ -]?box|bounds?|proxy)/i;
  const prune = (parent) => {
    for (const child of [...parent.children]) {
      if (child.visible === false || helperName.test(String(child.name || ""))) {
        parent.remove(child);
      } else {
        prune(child);
      }
    }
  };
  prune(root);
  root.updateMatrixWorld(true);
}

function portalRoadCarTextureStats(root) {
  const slots = {
    baseColor: new Set(),
    metallicRoughness: new Set(),
    normal: new Set(),
    emissive: new Set(),
    occlusion: new Set()
  };
  const allTextures = new Set();
  const slotProperties = [
    ["baseColor", "map"],
    ["metallicRoughness", "metalnessMap"],
    ["metallicRoughness", "roughnessMap"],
    ["normal", "normalMap"],
    ["emissive", "emissiveMap"],
    ["occlusion", "aoMap"]
  ];
  root.traverse((node) => {
    if (!node.isMesh) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (!material) continue;
      for (const [slot, property] of slotProperties) {
        const texture = material[property];
        if (!texture) continue;
        slots[slot].add(texture);
        allTextures.add(texture);
      }
    }
  });
  const imageInfo = (texture) => {
    const image = texture?.image || texture?.source?.data || null;
    const width = Number(image?.width || image?.videoWidth || image?.naturalWidth || 0);
    const height = Number(image?.height || image?.videoHeight || image?.naturalHeight || 0);
    if (width > 0 && height > 0) return { decoded: true, size: width + "x" + height };
    const mip = texture?.isCompressedTexture ? texture.mipmaps?.[0] : null;
    if (mip?.width > 0 && mip?.height > 0 && ArrayBuffer.isView(mip.data)) {
      return { decoded: true, size: mip.width + "x" + mip.height };
    }
    return { decoded: false, size: "not decoded" };
  };
  const baseColorImages = [...slots.baseColor].map(imageInfo);
  return {
    baseColorTextureCount: slots.baseColor.size,
    baseColorImageCount: baseColorImages.filter((image) => image.decoded).length,
    baseColorTextureSizes: baseColorImages.map((image) => image.size),
    materialTextureCount: allTextures.size,
    decodedMaterialTextureCount: [...allTextures].filter((texture) => imageInfo(texture).decoded).length,
    pbrTextureCounts: {
      metallicRoughness: slots.metallicRoughness.size,
      normal: slots.normal.size,
      emissive: slots.emissive.size,
      occlusion: slots.occlusion.size
    }
  };
}

function portalRoadCarDocumentTextureStats(gltfDocument) {
  const materials = Array.isArray(gltfDocument?.materials) ? gltfDocument.materials : [];
  const textures = Array.isArray(gltfDocument?.textures) ? gltfDocument.textures : [];
  const images = Array.isArray(gltfDocument?.images) ? gltfDocument.images : [];
  const count = (selector) => materials.filter(selector).length;
  return {
    glbMaterialCount: materials.length,
    glbTextureCount: textures.length,
    glbImageCount: images.length,
    glbEmbeddedImageCount: images.filter((image) =>
      Number.isInteger(image?.bufferView) || /^data:/i.test(String(image?.uri || ''))).length,
    glbBaseColorMaterialCount: count((material) => Boolean(material?.pbrMetallicRoughness?.baseColorTexture)),
    glbMetallicRoughnessMaterialCount: count((material) => Boolean(material?.pbrMetallicRoughness?.metallicRoughnessTexture)),
    glbNormalMaterialCount: count((material) => Boolean(material?.normalTexture)),
    glbOcclusionMaterialCount: count((material) => Boolean(material?.occlusionTexture)),
    glbEmissiveMaterialCount: count((material) => Boolean(material?.emissiveTexture))
  };
}

async function decodePortalRoadCarEmbeddedImage(gltf, textureInfo, THREE, options = {}) {
  const parser = gltf?.parser;
  const document = parser?.json;
  const textureDefinition = document?.textures?.[textureInfo?.index];
  const imageIndex = textureDefinition?.extensions?.KHR_texture_basisu?.source
    ?? textureDefinition?.extensions?.EXT_texture_webp?.source
    ?? textureDefinition?.extensions?.EXT_texture_avif?.source
    ?? textureDefinition?.source;
  const imageDefinition = Number.isInteger(imageIndex) ? document?.images?.[imageIndex] : null;
  if (!imageDefinition) {
    throw new Error("The GLB paint texture does not point to a readable embedded image.");
  }

  let imageBytes = null;
  if (Number.isInteger(imageDefinition.bufferView)) {
    if (typeof parser?.getDependency !== "function") {
      throw new Error("Three.js did not expose the GLB image bufferView.");
    }
    imageBytes = await parser.getDependency("bufferView", imageDefinition.bufferView);
  } else if (typeof imageDefinition.uri === "string" && /^data:/i.test(imageDefinition.uri)) {
    const response = await fetch(imageDefinition.uri);
    if (!response.ok) throw new Error("The embedded image data URI could not be read.");
    imageBytes = await response.arrayBuffer();
  } else {
    throw new Error("The road-car paint image is not stored inside the GLB buffer.");
  }

  const byteLength = Number(imageBytes?.byteLength ?? imageBytes?.length ?? 0);
  if (!imageBytes || !byteLength) throw new Error("The GLB paint image buffer is empty.");

  const mimeType = String(imageDefinition.mimeType || "application/octet-stream");
  const blob = new Blob([imageBytes], { type: mimeType });
  let image;
  const bitmapDecoder = options.createImageBitmap || globalThis.createImageBitmap;
  if (typeof bitmapDecoder === "function") {
    image = await bitmapDecoder(blob);
  } else if (typeof Image === "function" && globalThis.URL?.createObjectURL) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      image = new Image();
      image.src = objectUrl;
      if (typeof image.decode === "function") {
        await image.decode();
      } else {
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = () => reject(new Error("The browser could not decode the embedded road-car image."));
        });
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } else {
    throw new Error("This browser has no supported embedded-image decoder.");
  }

  const texture = new THREE.Texture(image);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;

  const sampler = document?.samplers?.[textureDefinition.sampler] || {};
  const wrap = (value) => ({
    33071: THREE.ClampToEdgeWrapping,
    33648: THREE.MirroredRepeatWrapping,
    10497: THREE.RepeatWrapping
  })[value] ?? THREE.RepeatWrapping;
  const filters = {
    9728: THREE.NearestFilter,
    9729: THREE.LinearFilter,
    9984: THREE.NearestMipmapNearestFilter,
    9985: THREE.LinearMipmapNearestFilter,
    9986: THREE.NearestMipmapLinearFilter,
    9987: THREE.LinearMipmapLinearFilter
  };
  texture.wrapS = wrap(sampler.wrapS);
  texture.wrapT = wrap(sampler.wrapT);
  texture.magFilter = filters[sampler.magFilter] ?? THREE.LinearFilter;
  texture.minFilter = filters[sampler.minFilter] ?? THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = ![9728, 9729].includes(sampler.minFilter);

  const transform = textureInfo.extensions?.KHR_texture_transform;
  if (transform) {
    const offset = transform.offset || [0, 0];
    const scale = transform.scale || [1, 1];
    texture.offset?.set(offset[0], offset[1]);
    texture.repeat?.set(scale[0], scale[1]);
    texture.rotation = Number(transform.rotation) || 0;
    texture.channel = Number.isInteger(transform.texCoord)
      ? transform.texCoord : (Number(textureInfo.texCoord) || 0);
    texture.updateMatrix?.();
  } else {
    texture.channel = Number(textureInfo.texCoord) || 0;
  }

  texture.needsUpdate = true;
  return { texture, mimeType, byteLength, imageIndex };
}

export async function restorePortalRoadCarBaseColorMaps(gltf, THREE, options = {}) {
  const parser = gltf?.parser;
  const document = parser?.json;
  const documentStats = portalRoadCarDocumentTextureStats(document);
  const materials = Array.isArray(document?.materials) ? document.materials : [];
  if (!parser || !gltf?.scene || !materials.length) return {
    ...documentStats,
    restoredBaseColorMapCount: 0
  };

  const targetsByIndex = new Map();
  const allSceneMaterials = new Set();
  const addTarget = (index, material) => {
    if (!Number.isInteger(index) || !material) return;
    if (!targetsByIndex.has(index)) targetsByIndex.set(index, new Set());
    targetsByIndex.get(index).add(material);
  };

  gltf.scene.traverse((node) => {
    if (!node.isMesh) return;
    const nodeMaterials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of nodeMaterials) {
      if (!material) continue;
      allSceneMaterials.add(material);
      const association = parser.associations?.get(material);
      addTarget(association?.materials, material);
    }
  });

  // Mint's road-car files are deliberately single-mesh/single-material GLBs.
  // Keep this fallback narrow: it is safe only when both sides contain one
  // material, and avoids relying on loader-private associations in that case.
  if (materials.length === 1 && allSceneMaterials.size === 1 && !targetsByIndex.has(0)) {
    addTarget(0, [...allSceneMaterials][0]);
  }

  let restoredBaseColorMapCount = 0;
  for (let materialIndex = 0; materialIndex < materials.length; materialIndex++) {
    const textureInfo = materials[materialIndex]?.pbrMetallicRoughness?.baseColorTexture;
    if (!textureInfo || !Number.isInteger(textureInfo.index)) continue;
    const targets = [...(targetsByIndex.get(materialIndex) || [])];
    if (!targets.length) continue;
    if (targets.every((material) => material.map)) continue;

    // GLTFLoader normally performs this assignment during material creation.
    // Ask its parser for the same texture dependency and use assignTexture
    // where available so KHR_texture_transform and UV channel settings survive.
    let texture = null;
    let assignmentError = null;
    if (typeof parser.assignTexture === "function") {
      const materialParams = {};
      try {
        texture = await parser.assignTexture(
          materialParams, "map", textureInfo, THREE.SRGBColorSpace
        ) || materialParams.map || null;
      } catch (error) {
        // Keep going: the parser's texture dependency may still be usable even
        // when its material-parameter helper rejects an optional texture step.
        assignmentError = error;
      }
    }
    let dependencyError = null;
    if (!texture && typeof parser.getDependency === "function") {
      try {
        texture = await parser.getDependency("texture", textureInfo.index);
      } catch (error) {
        dependencyError = error;
      }
    }
    if (!texture) {
      try {
        const embedded = await decodePortalRoadCarEmbeddedImage(gltf, textureInfo, THREE, options);
        texture = embedded.texture;
      } catch (imageError) {
        const reason = imageError?.message || dependencyError?.message || assignmentError?.message;
        const mimeType = document?.images?.[document?.textures?.[textureInfo.index]?.source]?.mimeType;
        throw new Error(
          "The GLB contains a base-colour texture, but Three.js could not decode its embedded image."
          + (mimeType ? " Image type: " + String(mimeType).slice(0, 60) + "." : "")
          + (reason ? " " + String(reason).slice(0, 220) : "")
        );
      }
    }
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    for (const material of targets) {
      if (!material.map) {
        material.map = texture;
        restoredBaseColorMapCount++;
      }
      material.needsUpdate = true;
    }
  }

  return { ...documentStats, restoredBaseColorMapCount };
}

async function preparePortalRoadCar(gltf, THREE, targetLength = 4.6) {
  if (!gltf?.scene) throw new Error("The road-car GLB did not contain a scene.");
  const documentTextureStats = await restorePortalRoadCarBaseColorMaps(gltf, THREE);
  const model = gltf.scene.clone(true);
  removeVehicleHelperNodes(model);
  const sourceBounds = new THREE.Box3().setFromObject(model);
  if (sourceBounds.isEmpty()) throw new Error("The road-car GLB contains no visible geometry.");
  const sourceSize = sourceBounds.getSize(new THREE.Vector3());
  const horizontalLength = Math.max(sourceSize.x, sourceSize.z);
  if (!Number.isFinite(horizontalLength) || horizontalLength < 0.001) {
    throw new Error("The road-car GLB has invalid horizontal dimensions.");
  }

  // Cars must keep their natural height/width ratio. Fit only by the longest
  // horizontal dimension; never squash them to match the old physics box.
  model.scale.setScalar(targetLength / horizontalLength);
  model.updateMatrixWorld(true);
  const fittedBounds = new THREE.Box3().setFromObject(model);
  const fittedCenter = fittedBounds.getCenter(new THREE.Vector3());
  model.position.set(-fittedCenter.x, -fittedBounds.min.y, -fittedCenter.z);
  model.updateMatrixWorld(true);

  let meshCount = 0;
  let triangleCount = 0;
  model.traverse((node) => {
    if (!node.isMesh || !node.geometry?.attributes?.position) return;
    meshCount++;
    const count = node.geometry.index?.count ?? node.geometry.attributes.position.count;
    triangleCount += Math.floor(count / 3);
    node.castShadow = false;
    node.receiveShadow = false;
    const nodeMaterials = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of nodeMaterials) {
      if (!material) continue;
      if (material.map) {
        material.map.colorSpace = THREE.SRGBColorSpace;
        material.map.needsUpdate = true;
      }
      for (const texture of [
        material.map, material.metalnessMap, material.roughnessMap,
        material.normalMap, material.emissiveMap, material.aoMap
      ]) {
        if (texture) texture.needsUpdate = true;
      }
      material.needsUpdate = true;
    }
  });
  if (!meshCount || !triangleCount) throw new Error("The road-car GLB contains no visible triangles.");
  const textureStats = portalRoadCarTextureStats(model);
  if (documentTextureStats.glbBaseColorMaterialCount > 0 && textureStats.baseColorTextureCount === 0) {
    throw new Error("The GLB contains an embedded base-colour map, but no Three.js material received it.");
  }
  const dimensions = {
    x: Number(sourceSize.x.toFixed(2)),
    y: Number(sourceSize.y.toFixed(2)),
    z: Number(sourceSize.z.toFixed(2))
  };
  return {
    model, meshCount, triangleCount, dimensions,
    ...textureStats, ...documentTextureStats
  };
}

export class PortalRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    // Prefer WebGL 2 so Three.js can render the original vehicle GLB on the
    // same drawing surface. Portal's normal world renderer remains custom WebGL.
    const gl = canvas.getContext('webgl2', { alpha:false, antialias:true, powerPreference:'high-performance' })
      || canvas.getContext('webgl', { alpha:false, antialias:true, powerPreference:'high-performance' })
      || canvas.getContext('experimental-webgl');
    if (!gl) throw new Error('This browser does not support WebGL. Try an updated version of Chrome, Edge or Safari.');
    this.gl=gl; this.program=program(gl); this.portalProgram=portalTextureProgram(gl); this.portalQuad=portalQuadMesh(gl); this.portalTargets=new Map();
    this.nativeVehicleRenderer = null;
    this.nativeVehicleScene = null;
    this.nativeThree = null;
    this.cloneSkinnedModel = null;
    this.retargetAvatarClip = null;
    this.phoneHandGroups = null;
    this.phoneHandBoneRest = null;
    this.nativeVehicleCamera = null;
    this.nativeVehicleTemplates = null;
    this.nativeVehicleGroupConstructor = null;
    this.nativeVehicleGroups = new Map();
    this.nativePlanetModelGroups = new Map();
    this.nativePlanetModelLoadRequests = new Map();
    this.nativePlanetModelIds = new Set();
    this.nativeModelGLTFLoader = null;
    this.nativeAvatarTemplates = new Map();
    this.nativeAccessoryTemplates = new Map();
    this.nativeAvatarModelRequests = new Map();
    this.nativeAvatarGroups = new Map();
    this.nativeAvatarPreviewScene = null;
    this.nativeAvatarPreviewCamera = null;
    this.nativeAvatarPreviewGroup = null;
    this.realisticAvatarKeys = new Set();
    this.nativeAvatarModelsReady = false;
    this.nativeAvatarMaxVisible = 4;
    this.nativeVehicleGpuReportSent = false;
    this.nativeVehicleModelsReady = false;
    this.cube=createMesh(gl,roundedCubeData()); this.avatarPart=createMesh(gl,roundedCubeData(.075,9)); this.avatarBeveledPart=createMesh(gl,roundedCubeData(.16,12)); this.avatarSphere=createMesh(gl,sphereData());
    this.avatarHead=createMesh(gl,profileMeshData(HUMAN_HEAD_PROFILE,40)); this.avatarTorso=createMesh(gl,profileMeshData(HUMAN_TORSO_PROFILE,40)); this.avatarPelvis=createMesh(gl,profileMeshData(HUMAN_PELVIS_PROFILE,36)); this.avatarCapsule=createMesh(gl,profileMeshData(HUMAN_CAPSULE_PROFILE,28));
    this.avatarSmileCurve=createMesh(gl,facialCurveData(SMILE_CURVE_POINTS,.055,10)); this.avatarBrowCurve=createMesh(gl,facialCurveData(BROW_CURVE_POINTS,.055,8));
    this.cylinder=createMesh(gl,cylinderData()); this.wedge=createMesh(gl,wedgeData()); this.avatarHairCap=createMesh(gl,hairCapData()); this.avatarHairSpike=createMesh(gl,hairSpikeData()); this.avatarHairLock=createMesh(gl,hairLockData()); this.avatarHaloRing=createMesh(gl,haloRingData()); this.grid=createMesh(gl,lineData(),gl.LINES);
    this.terrainCache=new WeakMap();
    this.avatarItemById = new Map();
    this.vehicleModels = new Map();
    this.vehicleTextureCache = new WeakMap();
    void this.loadPortalVehicleModels();
    this.cameraEye=null; this.cameraTarget=null;
    this.cameraVelocity=[0,0,0]; this.cameraTargetVelocity=[0,0,0];
    this.cameraDistance=5.8; this.cameraDistanceCurrent=5.8; this.fieldOfView=76; this.cameraAngles=null; this.forceFirstPerson=false; this.firstPersonMode=false; this.avatarMotion=new Map();
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
    gl.useProgram(this.program.handle);
  }
  setAvatarItemCatalog(items) {
    this.avatarItemById = new Map((Array.isArray(items) ? items : [])
      .filter((item) => item && typeof item.id === 'string' && Array.isArray(item.customGeometry))
      .map((item) => [item.id, item]));
  }
  createVehicleTexture(textureMap, THREE) {
    if (!textureMap || typeof textureMap !== 'object') return null;
    const gl = this.gl;
    const cached = this.vehicleTextureCache.get(textureMap);
    if (cached) {
      // A WebGLTexture belongs to exactly one context. Context restoration or
      // renderer replacement invalidates old handles; never reuse them.
      try {
        if (gl.isTexture(cached)) return cached;
      } catch { /* treat stale/cross-context handles as invalid */ }
      this.vehicleTextureCache.delete(textureMap);
    }
    const texture = gl.createTexture();
    if (!texture) throw new Error('Portal could not allocate a vehicle texture.');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (gl.UNPACK_COLORSPACE_CONVERSION_WEBGL !== undefined) {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    }

    let width = 0;
    let height = 0;
    let mipLevelCount = 0;
    const compressedMips = textureMap.isCompressedTexture ? textureMap.mipmaps : null;

    // KTX2Loader can transcode Basis textures to ordinary RGBA8 when no
    // compressed GPU formats are advertised. That is deliberate here: Portal's
    // custom WebGL1 renderer can upload those decoded pixels directly.
    if (textureMap.isCompressedTexture) {
      if (textureMap.format !== THREE.RGBAFormat || textureMap.type !== THREE.UnsignedByteType
        || !Array.isArray(compressedMips) || !compressedMips.length) {
        gl.deleteTexture(texture);
        throw new Error('Portal expected a decoded RGBA8 vehicle texture, but received an unsupported compressed format.');
      }
      width = compressedMips[0].width;
      height = compressedMips[0].height;
      for (let level = 0; level < compressedMips.length; level++) {
        const mip = compressedMips[level];
        if (!ArrayBuffer.isView(mip.data)) continue;
        gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, mip.width, mip.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, mip.data);
        mipLevelCount++;
      }
    } else {
      const image = textureMap.image || textureMap.source?.data;
      if (!image) {
        gl.deleteTexture(texture);
        return null;
      }
      width = Number(image.width || image.videoWidth || 0);
      height = Number(image.height || image.videoHeight || 0);
      if (ArrayBuffer.isView(image.data)) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, image.data);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      }
      mipLevelCount = 1;
    }

    const isPowerOfTwo = value => value > 0 && (value & (value - 1)) === 0;
    const powerOfTwo = isPowerOfTwo(width) && isPowerOfTwo(height);
    const hasUploadedMipChain = powerOfTwo && mipLevelCount > 1;
    const minFilter = hasUploadedMipChain || (powerOfTwo && textureMap.generateMipmaps)
      ? gl.LINEAR_MIPMAP_LINEAR
      : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wrap = (value) => value === 1000 ? gl.REPEAT : value === 1002 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, powerOfTwo ? wrap(textureMap.wrapS) : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, powerOfTwo ? wrap(textureMap.wrapT) : gl.CLAMP_TO_EDGE);
    if (!hasUploadedMipChain && powerOfTwo && textureMap.generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.vehicleTextureCache.set(textureMap, texture);
    return texture;
  }
  async loadPortalVehicleModels() {
    const statusKey = "planet-road-cars";
    window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
      detail: { key: statusKey, status: "loading", message: "Loading Portal's real sedan and sports-car models." }
    }));
    let ktx2Loader;
    try {
      const portalThree = await import('../vendor/portal-three.js');
      const THREE = portalThree.THREE;
      this.nativeThree = THREE;
      this.cloneSkinnedModel = portalThree.cloneSkinnedModel;
        const version = String(this.gl.getParameter(this.gl.VERSION) || "");
      let nativeRenderer = null;

      if (version.includes("WebGL 2")) {
        try {
          nativeRenderer = new THREE.WebGLRenderer({
            canvas: this.canvas, context: this.gl, alpha: false,
            antialias: true, powerPreference: "high-performance"
          });
          nativeRenderer.autoClear = false;
          nativeRenderer.setPixelRatio(1);
          // Match Three.js' internal drawing-buffer dimensions once. Calling
          // setSize from the render loop can resize/reset the shared canvas
          // after Portal has already drawn the world.
          nativeRenderer.setSize(this.canvas.width, this.canvas.height, false);
          nativeRenderer.outputColorSpace = THREE.SRGBColorSpace;
          nativeRenderer.toneMapping = THREE.ACESFilmicToneMapping;
          nativeRenderer.toneMappingExposure = 1.08;
          nativeRenderer.shadowMap.enabled = false;
          this.nativeVehicleRenderer = nativeRenderer;
          this.nativeVehicleScene = new THREE.Scene();
          this.nativeVehicleGroupConstructor = THREE.Group;
          this.nativeVehicleTemplates = new Map();
          this.nativeVehicleScene.add(new THREE.HemisphereLight(0xdce9ff, 0x263244, 1.85));
          // Neutral daylight keeps warm skin albedo from turning orange under the avatar's close-up lighting.
          const keyLight = new THREE.DirectionalLight(0xf8fbff, 2.25);
          keyLight.position.set(-5, 9, 7);
          this.nativeVehicleScene.add(keyLight);
          const fillLight = new THREE.DirectionalLight(0xb9d0f0, 0.85);
          fillLight.position.set(6, 4, -5);
          this.nativeVehicleScene.add(fillLight);
          const rimLight = new THREE.DirectionalLight(0xffffff, 0.72);
          rimLight.position.set(0, 3, 8);
          this.nativeVehicleScene.add(rimLight);
          this.nativeVehicleCamera = new THREE.PerspectiveCamera(76, 1, 0.08, 600);
        } catch (nativeRendererError) {
          this.nativeVehicleRenderer?.dispose?.();
          this.nativeVehicleRenderer = null;
          this.nativeVehicleScene = null;
          this.nativeVehicleCamera = null;
          this.nativeVehicleGroupConstructor = null;
          this.nativeVehicleTemplates = null;
          nativeRenderer = null;
          console.warn("Portal native road-car renderer unavailable; using the WebGL compatibility path:", nativeRendererError?.message || nativeRendererError);
        }
      }

      ktx2Loader = new portalThree.KTX2Loader()
        .setTranscoderPath('/vendor/basis/')
        .setWorkerLimit(2);
      if (nativeRenderer) {
        ktx2Loader.detectSupport(nativeRenderer);
      } else {
        // Decode to ordinary RGBA8 for Portal's existing WebGL 1 material path.
        ktx2Loader.detectSupport({ extensions: { has: () => false } });
      }
      const loader = new portalThree.GLTFLoader()
        .setKTX2Loader(ktx2Loader)
        .setMeshoptDecoder(portalThree.MeshoptDecoder);
      // Imported user models are embedded, approved GLBs. Keep a separate loader
      // so vendor resource paths never leak into community model requests.
      this.nativeModelGLTFLoader = new portalThree.GLTFLoader()
        .setMeshoptDecoder(portalThree.MeshoptDecoder);

      // Avatar downloads run independently so large character GLBs never hold
      // up the road-car and controller-hand loaders. The avatar loader uses
      // the same optimized Three.js bundle and a same-origin CC0 asset proxy.
      if (nativeRenderer && this.nativeVehicleScene) {
        const avatarLoader = new portalThree.GLTFLoader()
          .setMeshoptDecoder(portalThree.MeshoptDecoder);
        void this.loadPortalAvatarModels(avatarLoader, THREE, portalThree)
          .catch((avatarError) => console.warn("Portal realistic avatar loading failed:", avatarError?.message || avatarError));
      }

      // CC0 rigged anatomical hand from Innerscene. Load two independent
      // instances so each hand has its own finger bones for grip animation.
      if (nativeRenderer && this.nativeVehicleScene) {
        try {
          const handUrl = "https://www.innerscene.com/api/library/posable-anatomical-right-hand-f6098b4f/download";
          loader.setResourcePath("https://www.innerscene.com/api/library/");
          const [leftGltf, rightGltf] = await Promise.all([
            loader.loadAsync(handUrl),
            loader.loadAsync(handUrl)
          ]);
          this.phoneHandGroups = {};
          this.phoneHandBoneRest = {};
          for (const [side, gltf] of [["left", leftGltf], ["right", rightGltf]]) {
            const group = new THREE.Group();
            group.name = "Portal H1 " + side + " hand";
            const model = gltf.scene;
            group.add(model);
            if (side === "left") group.scale.x = -1;
            const bones = [];
            model.traverse((node) => {
              if (node.isBone) bones.push({
                bone: node,
                name: String(node.name || "").toLowerCase(),
                restZ: node.rotation.z
              });
            });
            this.phoneHandGroups[side] = group;
            this.phoneHandBoneRest[side] = bones;
            group.visible = false;
            this.nativeVehicleScene.add(group);
          }
          console.info("Portal H1 loaded the CC0 rigged hand model for both controllers.");
        } catch (handError) {
          this.phoneHandGroups = null;
          this.phoneHandBoneRest = null;
          console.warn("Portal H1 could not load the optional CC0 hand model; using built-in hands:", handError?.message || handError);
        }
      }

      const assets = [
        {
          variant: "nexus-drift-skiff",
          key: "modern-sedan",
          label: "Modern Sedan",
          // Versioned same-origin URL prevents reuse of an older GLB cached
          // before the material/texture source correction.
          url: "/api/universe/vehicles/modern-sedan?asset=blue-sedan-car-v1",
          resourceBaseUrl: "https://mint.gg/free-3d-models/download/"
        },
        {
          variant: "portal-pulse-courier",
          key: "hot-hatch",
          label: "Hot Hatch",
          url: "/api/universe/vehicles/hot-hatch?asset=blue-hatchback-car-v1",
          resourceBaseUrl: "https://mint.gg/free-3d-models/download/"
        }
      ];

      const prepared = [];
      const assetErrors = [];
      for (const asset of assets) {
        try {
          // These selected Mint models package PBR images inside one GLB.
          // Keep the original folder as the base for any optional external
          // resources while the same-origin route proxies the binary itself.
          loader.setResourcePath(asset.resourceBaseUrl);
          // Keep the same-origin, GLB-validated proxy as the only model source.
          // A direct-host fallback used to mask proxy errors and could silently
          // load a different response with no usable material assignments.
          const gltf = await loader.loadAsync(asset.url);
          if (nativeRenderer) {
            const result = await preparePortalRoadCar(gltf, THREE, 4.6);
            this.nativeVehicleTemplates.set(asset.variant, result.model);
            this.vehicleModels.set(asset.variant, []);
            if (result.baseColorTextureCount === 0) {
              console.warn("Portal " + asset.label + " loaded without base-colour maps; check the GLB's image URIs and CORS:", {
                resourceBaseUrl: asset.resourceBaseUrl,
                materialTextureCount: result.materialTextureCount
              });
            } else {
              console.info("Portal " + asset.label + " loaded base-colour textures:", result.baseColorTextureCount);
            }
            prepared.push({ ...asset, ...result });
          } else {
            const result = await this.loadPortalVehicleModel(loader, THREE, asset.variant, asset.url);
            prepared.push({ ...asset, ...result });
          }
        } catch (assetError) {
          const message = assetError?.message || String(assetError);
          assetErrors.push(asset.label + ": " + message);
          console.warn("Portal could not load " + asset.label + ":", assetError);
          window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
            detail: { key: asset.key, status: "error", message }
          }));
        }
      }

      // The Nexus shuttle anchor uses the sedan model until its own vehicle
      // catalogue entry exists; it is still a normal, wheeled road car.
      if (nativeRenderer && this.nativeVehicleTemplates.has("nexus-drift-skiff")) {
        this.nativeVehicleTemplates.set("nexus-shuttle", this.nativeVehicleTemplates.get("nexus-drift-skiff"));
        this.vehicleModels.set("nexus-shuttle", []);
      }

      if (!prepared.length) {
        throw new Error(
          "Portal could not load either road-car model. "
          + (assetErrors.length ? assetErrors.join(" | ") : "No model was prepared.")
        );
      }
      const meshCount = prepared.reduce((sum, item) => sum + (item.meshCount || 0), 0);
      const triangleCount = prepared.reduce((sum, item) => sum + (item.triangleCount || 0), 0);
      // The one-shot GPU report must not run while only the first GLB has
      // finished loading: the UI diagnostic panel is created by the loaded
      // status event below. Mark readiness only after the complete asset pass.
      this.nativeVehicleModelsReady = true;
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: {
          key: statusKey, status: "loaded",
          pipeline: nativeRenderer ? "planet-road-cars-three-webgl2" : "planet-road-cars-webgl",
          meshCount, triangleCount,
          dimensions: prepared.find(item => item.dimensions)?.dimensions,
          nodeNames: prepared.map(item => item.label),
          textureStats: prepared.map(item => ({
            label: item.label,
            baseColorTextureCount: item.baseColorTextureCount || 0,
            baseColorImageCount: item.baseColorImageCount || 0,
            baseColorTextureSizes: item.baseColorTextureSizes || [],
            materialTextureCount: item.materialTextureCount || 0,
            decodedMaterialTextureCount: item.decodedMaterialTextureCount || 0,
            pbrTextureCounts: item.pbrTextureCounts || {},
            glbMaterialCount: item.glbMaterialCount || 0,
            glbTextureCount: item.glbTextureCount || 0,
            glbImageCount: item.glbImageCount || 0,
            glbEmbeddedImageCount: item.glbEmbeddedImageCount || 0,
            glbBaseColorMaterialCount: item.glbBaseColorMaterialCount || 0,
            restoredBaseColorMapCount: item.restoredBaseColorMapCount || 0
          }))
        }
      }));
      console.info("Portal loaded real planet road cars:", prepared.map(item => item.label), meshCount, "visible meshes,", triangleCount, "triangles.");
    } catch (error) {
      console.warn("Portal could not initialize its road-car models:", error);
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: { key: statusKey, status: "error", message: error?.message || String(error) }
      }));
    } finally {
      ktx2Loader?.dispose();
    }
  }
  async loadPortalAvatarModels(loader, THREE, portalThree) {
    this.nativeAvatarTemplates = new Map();
    this.nativeAccessoryTemplates = new Map();
    const assets = [
      { key: 'man', url: '/api/universe/avatars/man-base?v=high-detail-v2', kind: 'character' },
      { key: 'woman', url: '/api/universe/avatars/woman-base?v=high-detail-v2', kind: 'character' },
      { key: 'cap', url: '/api/universe/avatars/baseball-cap', kind: 'accessory' },
      { key: 'headphones', url: '/api/universe/avatars/headphones', kind: 'accessory' }
    ];
    const errors = [];
    const publishStatus = () => {
      this.nativeAvatarModelsReady = this.nativeAvatarTemplates.size > 0;
      if (!this.nativeAvatarModelsReady) this.realisticAvatarKeys.clear();
      window.dispatchEvent(new CustomEvent('portal:avatar-model-status', {
        detail: {
          status: this.nativeAvatarModelsReady ? 'loaded' : 'error',
          characterModels: [...this.nativeAvatarTemplates.keys()],
          accessoryModels: [...this.nativeAccessoryTemplates.keys()],
          animations: Object.fromEntries([...this.nativeAvatarTemplates].map(([key, value]) => [
            key, value.animations.map((clip) => clip.name)
          ])),
          textures: Object.fromEntries([...this.nativeAvatarTemplates].map(([key, value]) => [
            key, value.textureStats
          ])),
          errors: [...errors]
        }
      }));
    };
    const loadWithRetry = async (url) => {
      let lastError = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await loader.loadAsync(url);
        } catch (error) {
          lastError = error;
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
          }
        }
      }
      throw lastError || new Error('The avatar model could not be downloaded.');
    };
    const loadAsset = async (asset) => {
      try {
        const gltf = await loadWithRetry(asset.url);
        const model = gltf.scene;
        model.updateMatrixWorld(true);

        const documentTextureStats = portalRoadCarDocumentTextureStats(gltf.parser?.json);
        let textureStats = portalRoadCarTextureStats(model);
        if (asset.kind === 'character') {
          // Restore the embedded PBR maps when GLTFLoader omits a base-colour
          // map from one of the model's materials.
          const restored = await restorePortalRoadCarBaseColorMaps(gltf, THREE);
          textureStats = portalRoadCarTextureStats(model);
          if (documentTextureStats.glbBaseColorMaterialCount > 0
            && (!textureStats.baseColorTextureCount || !textureStats.baseColorImageCount)) {
            throw new Error('The character GLB contains base-colour images, but its Three.js material map could not be decoded.'
              + ' Restored maps: ' + restored.restoredBaseColorMapCount + '.');
          }
        }

        const bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        if (!Number.isFinite(size.y) || size.y <= 0) {
          throw new Error('The GLB has no measurable model height.');
        }
        model.traverse((node) => {
          if (!node.isMesh) return;
          node.castShadow = true;
          node.receiveShadow = true;
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          for (const material of materials) {
            if (!material) continue;
            for (const texture of [
              material.map, material.metalnessMap, material.roughnessMap,
              material.normalMap, material.emissiveMap, material.aoMap
            ]) {
              if (!texture) continue;
              if (texture === material.map || texture === material.emissiveMap) {
                texture.colorSpace = THREE.SRGBColorSpace;
              }
              texture.needsUpdate = true;
            }
            material.needsUpdate = true;
          }
        });

        const prepared = {
          scene: model,
          animations: Array.isArray(gltf.animations) ? gltf.animations : [],
          textureStats,
          documentTextureStats,
          bounds: {
            min: bounds.min.toArray(),
            max: bounds.max.toArray(),
            height: size.y,
            centerX: (bounds.min.x + bounds.max.x) * .5,
            centerZ: (bounds.min.z + bounds.max.z) * .5
          }
        };
        if (asset.kind === 'character') {
          let skinnedMeshCount = 0;
          model.traverse((node) => { if (node.isSkinnedMesh) skinnedMeshCount++; });
          if (!skinnedMeshCount || !prepared.animations.length) {
            throw new Error('The character GLB must contain its own skinned rig and native animation clips.');
          }
          this.nativeAvatarTemplates.set(asset.key, prepared);
        } else {
          this.nativeAccessoryTemplates.set(asset.key, prepared);
        }
        console.info('Portal loaded avatar model asset:', asset.key, {
          height: Number(size.y.toFixed(3)),
          animations: prepared.animations.map((clip) => clip.name),
          textures: textureStats,
          glbTextures: documentTextureStats
        });
      } catch (assetError) {
        const message = assetError?.message || String(assetError);
        errors.push(asset.key + ': ' + message);
        console.warn('Portal could not load avatar model asset ' + asset.key + ':', assetError);
      }
    };

    // Character bodies load together and are usable before optional accessories.
    const characterAssets = assets.filter((asset) => asset.kind === 'character');
    await Promise.all(characterAssets.map(loadAsset));
    publishStatus();

    const accessoryAssets = assets.filter((asset) => asset.kind === 'accessory');
    await Promise.all(accessoryAssets.map(loadAsset));
    publishStatus();
  }
  async loadCustomPortalAvatarModel(modelId) {
    const id = String(modelId || '').toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) return null;
    const key = 'model:' + id;
    if (this.nativeAvatarTemplates.has(key)) return this.nativeAvatarTemplates.get(key);
    if (this.nativeAvatarModelRequests.has(key)) return this.nativeAvatarModelRequests.get(key);
    const THREE = this.nativeThree;
    const loader = this.nativeModelGLTFLoader;
    if (!THREE || !loader) return null;

    const request = (async () => {
      const gltf = await loader.loadAsync('/api/universe/models/' + encodeURIComponent(id));
      const model = gltf.scene;
      if (!model) throw new Error('The imported character GLB has no scene.');
      model.updateMatrixWorld(true);
      const documentTextureStats = portalRoadCarDocumentTextureStats(gltf.parser?.json);
      const restored = await restorePortalRoadCarBaseColorMaps(gltf, THREE);
      const textureStats = portalRoadCarTextureStats(model);
      if (documentTextureStats.glbBaseColorMaterialCount > 0
        && (!textureStats.baseColorTextureCount || !textureStats.baseColorImageCount)) {
        throw new Error('The imported character has a base-colour texture that Portal could not decode.');
      }
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      if (!Number.isFinite(size.y) || size.y <= 0) {
        throw new Error('The imported character has no measurable height.');
      }
      let skinnedMeshCount = 0;
      model.traverse((node) => {
        if (node.isSkinnedMesh) skinnedMeshCount++;
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          if (!material) continue;
          for (const texture of [
            material.map, material.metalnessMap, material.roughnessMap,
            material.normalMap, material.emissiveMap, material.aoMap
          ]) {
            if (!texture) continue;
            if (texture === material.map || texture === material.emissiveMap) {
              texture.colorSpace = THREE.SRGBColorSpace;
            }
            texture.needsUpdate = true;
          }
          material.needsUpdate = true;
        }
      });
      const animations = Array.isArray(gltf.animations) ? gltf.animations : [];
      if (!skinnedMeshCount || !animations.length) {
        throw new Error('The selected model must have its own skinned mesh and animation clips.');
      }
      const prepared = {
        scene: model, animations, textureStats,
        restoredBaseColorMapCount: restored?.restoredBaseColorMapCount || 0,
        bounds: {
          min: bounds.min.toArray(),
          max: bounds.max.toArray(),
          height: size.y,
          centerX: (bounds.min.x + bounds.max.x) * .5,
          centerZ: (bounds.min.z + bounds.max.z) * .5
        }
      };
      this.nativeAvatarTemplates.set(key, prepared);
      this.nativeAvatarModelsReady = this.nativeAvatarTemplates.size > 0;
      window.dispatchEvent(new CustomEvent('portal:avatar-model-status', {
        detail: { status:'loaded', customCharacterModelId:id, animations:animations.map((clip) => clip.name), textures:textureStats }
      }));
      return prepared;
    })().catch((error) => {
      console.warn('Portal could not load the selected imported player character:', error?.message || error);
      window.dispatchEvent(new CustomEvent('portal:avatar-model-status', {
        detail: { status:'custom-model-error', customCharacterModelId:id, message:error?.message || String(error) }
      }));
      return null;
    });
    this.nativeAvatarModelRequests.set(key, request);
    return request;
  }

  avatarTemplateKey(player, key) {
    const modelId = String(player?.avatar?.customModelId || '').toLowerCase();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(modelId)) {
      const templateKey = 'model:' + modelId;
      if (this.nativeAvatarTemplates.has(templateKey)) return templateKey;
      void this.loadCustomPortalAvatarModel(modelId);
    }
    return this.realisticAvatarVariant(player, key);
  }

  realisticAvatarVariant(player, key) {
    const avatar = player?.avatar || {};
    const requested = String(avatar.bodyType || avatar.body || avatar.model || '').toLowerCase();
    if (/(woman|female)/.test(requested)) return 'woman';
    if (/(man|male)/.test(requested)) return 'man';
    if (key === 'local') return 'man';
    const identity = String(player?.playerId ?? player?.id ?? player?.name ?? key);
    let hash = 0;
    for (let index = 0; index < identity.length; index++) {
      hash = ((hash << 5) - hash + identity.charCodeAt(index)) | 0;
    }
    return Math.abs(hash) % 2 === 0 ? 'man' : 'woman';
  }
  prepareRealisticAvatarVisibility(player, remotePlayers, eye, options = {}) {
    this.realisticAvatarKeys.clear();
    if (!this.nativeAvatarModelsReady || !this.nativeVehicleRenderer || options.realistic3DAvatars !== true) return;
    const candidates = [];
    const add = (entity, key, isLocal = false) => {
      if (!entity || entity.alive === false || !Array.isArray(entity.position)
        || entity.position.length !== 3 || !entity.position.every(Number.isFinite)
        || (isLocal && options.showLocalAvatar === false)) return;
      // Saved face, hair, clothing and custom-item IDs must not force players
      // back to the old procedural body. Use the rigged human model for everyone.
      const variant = this.avatarTemplateKey(entity, key);
      if (!this.nativeAvatarTemplates.has(variant)) {
        const fallback = variant === 'man' ? 'woman' : 'man';
        if (!this.nativeAvatarTemplates.has(fallback)) return;
      }
      const dx = entity.position[0] - eye[0];
      const dy = entity.position[1] - eye[1];
      const dz = entity.position[2] - eye[2];
      const distance = Math.hypot(dx, dy, dz);
      if (distance > 48) return;
      candidates.push({ key, distance });
    };
    add(player, 'local', true);
    for (const remote of (Array.isArray(remotePlayers) ? remotePlayers : [])) {
      if (!remote || remote.alive === false || remote.position?.length !== 3) continue;
      const identity = remote.playerId ?? remote.id ?? remote.name ?? remote.colorIndex ?? 'remote';
      add(remote, 'remote:' + identity);
    }
    candidates.sort((left, right) => left.distance - right.distance);
    for (const candidate of candidates.slice(0, this.nativeAvatarMaxVisible)) {
      this.realisticAvatarKeys.add(candidate.key);
    }
  }
  createNativeAvatarGroup(key, player, variant, accessoryKey, THREE, cloneSkinnedModel) {
    const template = this.nativeAvatarTemplates.get(variant);
    if (!template || typeof cloneSkinnedModel !== 'function') return null;
    const wrapper = new THREE.Group();
    wrapper.name = 'Portal realistic avatar · ' + key;
    const model = cloneSkinnedModel(template.scene);
    const scale = 1.5 / template.bounds.height;
    const modelRoot = new THREE.Group();
    modelRoot.scale.setScalar(scale);
    modelRoot.position.set(
      -template.bounds.centerX * scale,
      -template.bounds.min[1] * scale,
      -template.bounds.centerZ * scale
    );
    modelRoot.add(model);
    wrapper.add(modelRoot);

    const bones = [];
    let headBone = null;
    let spineBone = null;
    model.traverse((node) => {
      if (!node.isBone) return;
      const name = String(node.name || '').toLowerCase();
      const entry = { bone: node, name, restQuaternion: node.quaternion.clone() };
      bones.push(entry);
      if (!headBone && /head/.test(name)) headBone = node;
      if (!spineBone && /(spine|chest|upper.?torso)/.test(name)) spineBone = node;
    });

    const mixer = new THREE.AnimationMixer(model);
    const clips = template.animations;
    const findClip = (pattern) => clips.find((clip) => pattern.test(String(clip.name || '').toLowerCase()));
    const namedIdleClip = findClip(/idle|stand|breath/);
    const namedWalkClip = findClip(/walk/);
    const runClip = findClip(/run|jog/);
    // Many uploaded rigs label their one native cycle generically (for example
    // "mixamo.com"). Reuse only that model's own clip rather than freezing it.
    const genericClip = clips.length === 1 && !namedIdleClip && !namedWalkClip && !runClip
      ? clips[0] : null;
    const idleClip = namedIdleClip || genericClip;
    const walkClip = namedWalkClip || genericClip;
    // Some high-detail base meshes ship with Walk/Run only. Keep the same
    // skeleton moving gently at idle instead of leaving the character frozen
    // in the source A-pose; never borrow motion from a different rig.
    const idleUsesWalkFallback = Boolean(walkClip && (!namedIdleClip || idleClip === walkClip));
    const actions = {
      idle: idleClip ? mixer.clipAction(idleClip)
        : (walkClip ? mixer.clipAction(walkClip) : null),
      walk: walkClip ? mixer.clipAction(walkClip) : null,
      run: runClip ? mixer.clipAction(runClip) : null
    };
    for (const action of Object.values(actions)) {
      if (!action) continue;
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.enabled = true;
    }

    const selectedAccessory = accessoryKey || 'accessory-none';
    const accessoryMap = {
      'accessory-cap': 'cap',
      'accessory-headphones': 'headphones'
    };
    const externalAccessoryKey = accessoryMap[selectedAccessory];
    const accessoryTemplate = externalAccessoryKey
      ? this.nativeAccessoryTemplates.get(externalAccessoryKey)
      : null;
    const attachment = headBone || modelRoot;
    if (accessoryTemplate) {
      const accessoryModel = accessoryTemplate.scene.clone(true);
      const accessoryGroup = new THREE.Group();
      accessoryGroup.name = 'Portal CC0 ' + externalAccessoryKey;
      accessoryGroup.add(accessoryModel);
      if (headBone) {
        accessoryGroup.position.set(0, externalAccessoryKey === 'cap' ? .105 : .015, 0);
      } else {
        accessoryGroup.position.set(0, 1.43 * scale, 0);
      }
      attachment.add(accessoryGroup);
    } else if (selectedAccessory === 'accessory-halo' || selectedAccessory === 'accessory-headband') {
      const isHalo = selectedAccessory === 'accessory-halo';
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(isHalo ? .205 : .19, isHalo ? .009 : .018, 8, 48),
        new THREE.MeshStandardMaterial({
          color: isHalo ? 0x72f4ff : 0xa58bff,
          emissive: isHalo ? 0x173b42 : 0x21143e,
          roughness: .34,
          metalness: isHalo ? .68 : .16
        })
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = isHalo ? .245 : .035;
      attachment.add(ring);
    }

    const initialAction = actions.idle || actions.walk || actions.run;
    if (initialAction) {
      initialAction.setEffectiveTimeScale(idleUsesWalkFallback ? .08 : 1);
      initialAction.setEffectiveWeight(idleUsesWalkFallback ? .42 : 1);
      initialAction.play();
    }

    wrapper.userData = {
      portalAvatarKey: key,
      portalAvatarVariant: variant,
      portalAccessoryKey: selectedAccessory,
      modelRoot,
      model,
      bones,
      headBone,
      spineBone,
      mixer,
      actions,
      currentAction: initialAction || null,
      idleUsesWalkFallback,
      restPose: bones.map((entry) => ({ bone: entry.bone, quaternion: entry.restQuaternion.clone() }))
    };
    return wrapper;
  }
  syncNativeAvatarModels(avatarState, THREE, cloneSkinnedModel, dt) {
    if (!this.nativeAvatarModelsReady || !avatarState || typeof cloneSkinnedModel !== 'function') return;
    const players = [];
    if (avatarState.showLocalAvatar !== false && avatarState.player
      && this.realisticAvatarKeys.has('local')) {
      players.push({ key: 'local', player: avatarState.player });
    }
    for (const remote of (Array.isArray(avatarState.remotePlayers) ? avatarState.remotePlayers : [])) {
      if (!remote || remote.alive === false || remote.position?.length !== 3) continue;
      const identity = remote.playerId ?? remote.id ?? remote.name ?? remote.colorIndex ?? 'remote';
      const key = 'remote:' + identity;
      if (this.realisticAvatarKeys.has(key)) players.push({ key, player: remote });
    }

    const desiredKeys = new Set(players.map((entry) => entry.key));
    for (const [key, group] of this.nativeAvatarGroups) {
      if (desiredKeys.has(key)) continue;
      group.userData.mixer?.stopAllAction?.();
      this.nativeVehicleScene.remove(group);
      this.nativeAvatarGroups.delete(key);
    }

    const delta = Math.max(1 / 240, Math.min(Number(dt) || 1 / 60, .05));
    for (const entry of players) {
      const avatar = entry.player.avatar || {};
      let variant = this.avatarTemplateKey(entry.player, entry.key);
      if (!this.nativeAvatarTemplates.has(variant)) variant = this.realisticAvatarVariant(entry.player, entry.key);
      if (!this.nativeAvatarTemplates.has(variant)) variant = variant === 'man' ? 'woman' : 'man';
      const accessoryKey = variant.startsWith('model:')
        ? 'accessory-none' : String(avatar.accessory || 'accessory-none');
      let group = this.nativeAvatarGroups.get(entry.key);
      if (group && (group.userData.portalAvatarVariant !== variant
        || group.userData.portalAccessoryKey !== accessoryKey)) {
        group.userData.mixer?.stopAllAction?.();
        this.nativeVehicleScene.remove(group);
        this.nativeAvatarGroups.delete(entry.key);
        group = null;
      }
      if (!group) {
        group = this.createNativeAvatarGroup(
          entry.key, entry.player, variant, accessoryKey, THREE, cloneSkinnedModel
        );
        if (!group) continue;
        this.nativeVehicleScene.add(group);
        this.nativeAvatarGroups.set(entry.key, group);
      }

      const position = entry.player.position;
      const yaw = Number(entry.player.facingYaw ?? entry.player.yaw) || 0;
      const motionKey = entry.key;
      const motion = avatarState.motions?.get(motionKey);
      const data = group.userData;
      const moving = Boolean(motion && motion.walk > .055 && motion.air < .82);
      const airborne = Boolean(motion && motion.air > .24);
      const actionKey = entry.player.emote === 'wave' && data.actions.wave
        ? 'wave'
        : (airborne && data.actions.jump ? 'jump'
          : (!moving ? 'idle' : (motion.walk > .76 ? 'run' : 'walk')));
      const nextAction = data.actions[actionKey] || (actionKey === 'run' ? data.actions.walk : null)
        || (actionKey === 'walk' ? data.actions.run : null)
        || (actionKey === 'jump' ? data.actions.idle : null)
        || (actionKey === 'wave' ? data.actions.idle : null);
      if (nextAction && data.currentAction !== nextAction) {
        data.currentAction?.fadeOut?.(.16);
        nextAction.reset().fadeIn(.16).play();
        data.currentAction = nextAction;
      } else if (!nextAction && data.currentAction) {
        data.currentAction.stop();
        data.currentAction = null;
        for (const bone of data.restPose) bone.bone.quaternion.copy(bone.quaternion);
      }
      if (nextAction) {
        const idleFallback = actionKey === 'idle' && data.idleUsesWalkFallback;
        nextAction.setEffectiveTimeScale(actionKey === 'run' ? 1.15 : (idleFallback ? .08 : .92));
        nextAction.setEffectiveWeight(idleFallback ? .42 : 1);
        data.mixer.update(delta);
      } else {
        const idleTime = Number(motion?.time) || 0;
        if (data.headBone) {
          const rest = data.restPose.find((bone) => bone.bone === data.headBone)?.quaternion;
          if (rest) {
            data.headBone.quaternion.copy(rest);
            data.headBone.rotateY(Math.sin(idleTime * 1.15) * .018);
          }
        }
        if (data.spineBone) {
          const rest = data.restPose.find((bone) => bone.bone === data.spineBone)?.quaternion;
          if (rest) {
            data.spineBone.quaternion.copy(rest);
            data.spineBone.rotateZ(Math.sin(idleTime * .9) * .006);
          }
        }
      }
      const bob = moving ? 0 : Math.sin((Number(motion?.time) || 0) * 2.15) * .0025;
      group.position.set(
        Number(position[0]) || 0,
        (Number(position[1]) || 0) + bob,
        Number(position[2]) || 0
      );
      group.rotation.set(0, yaw, 0);
      group.visible = true;
    }
  }
  async loadPortalVehicleModel(loader, THREE, key, url) {
    try {
      const gltf = await loader.loadAsync(url);
      const root = gltf.scene;
      const documentTextureStats = await restorePortalRoadCarBaseColorMaps(gltf, THREE);
      const textureStats = portalRoadCarTextureStats(root);
      root.updateMatrixWorld(true);

      const bounds = new THREE.Box3().makeEmpty();
      const visibleVehicleMeshes = [];
      const helperMeshName = /(?:collision|collider|hitbox|physics|bounding[_ -]?box|bounds?|proxy)/i;
      const hasVisibleAncestors = (node) => {
        for (let current = node; current; current = current.parent) {
          if (current.visible === false) return false;
        }
        return true;
      };
      root.traverse((node) => {
        if (!node.isMesh || !node.geometry?.attributes?.position) return;
        if (!hasVisibleAncestors(node) || helperMeshName.test(String(node.name || ''))) return;
        const geometry = node.geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        if (geometry.boundingBox) {
          bounds.union(geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
          visibleVehicleMeshes.push(node);
        }
      });
      if (bounds.isEmpty() || visibleVehicleMeshes.length === 0) {
        throw new Error('Vehicle model has no visible renderable body meshes.');
      }
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      bounds.getSize(size);
      bounds.getCenter(center);
      const longest = Math.max(size.x, size.z);
      if (!Number.isFinite(longest) || longest < 0.001) throw new Error('Vehicle model has invalid dimensions.');
      const factor = 4.6 / longest;
      const parts = [];
      const materialOptionsFor = (sourceMaterial) => {
        const sourceColor = sourceMaterial?.color || new THREE.Color(0xffffff);
        const normalScale = sourceMaterial?.normalScale || { x: 1, y: 1 };
        const emissive = sourceMaterial?.emissive || new THREE.Color(0x000000);
        const textures = {
          baseColor: this.createVehicleTexture(sourceMaterial?.map, THREE),
          metallicRoughness: this.createVehicleTexture(sourceMaterial?.metalnessMap || sourceMaterial?.roughnessMap, THREE),
          normal: this.createVehicleTexture(sourceMaterial?.normalMap, THREE),
          emissive: this.createVehicleTexture(sourceMaterial?.emissiveMap, THREE),
          occlusion: this.createVehicleTexture(sourceMaterial?.aoMap, THREE)
        };
        return {
          ...textures,
          baseColorSrgb: sourceMaterial?.map?.colorSpace === THREE.SRGBColorSpace,
          emissiveSrgb: sourceMaterial?.emissiveMap?.colorSpace === THREE.SRGBColorSpace,
          metalness: Number.isFinite(sourceMaterial?.metalness) ? sourceMaterial.metalness : 0,
          roughness: Number.isFinite(sourceMaterial?.roughness) ? sourceMaterial.roughness : 1,
          normalScale: [Number(normalScale.x) || 0, Number(normalScale.y) || 0],
          emissive: [
            (Number(emissive.r) || 0) * (Number.isFinite(sourceMaterial?.emissiveIntensity) ? sourceMaterial.emissiveIntensity : 1),
            (Number(emissive.g) || 0) * (Number.isFinite(sourceMaterial?.emissiveIntensity) ? sourceMaterial.emissiveIntensity : 1),
            (Number(emissive.b) || 0) * (Number.isFinite(sourceMaterial?.emissiveIntensity) ? sourceMaterial.emissiveIntensity : 1)
          ],
          occlusionStrength: Number.isFinite(sourceMaterial?.aoMapIntensity) ? sourceMaterial.aoMapIntensity : 1,
          alphaCutoff: Number(sourceMaterial?.alphaTest) || 0,
          transparent: Boolean(sourceMaterial?.transparent || Number(sourceMaterial?.opacity) < 1),
          depthWrite: sourceMaterial?.depthWrite !== false
        };
      };

      for (const node of visibleVehicleMeshes) {
        let geometry = node.geometry.clone();
        geometry.applyMatrix4(node.matrixWorld);
        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        if (!geometry.attributes.tangent && geometry.index && geometry.attributes.uv) {
          try { geometry.computeTangents(); } catch { /* use a stable generated tangent below */ }
        }
        const renderGeometry = geometry.index ? geometry.toNonIndexed() : geometry;
        const positions = renderGeometry.attributes.position;
        const normals = renderGeometry.attributes.normal;
        const uvs = renderGeometry.attributes.uv;
        const tangents = renderGeometry.attributes.tangent;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        const groups = renderGeometry.groups?.length
          ? renderGeometry.groups
          : [{ start: 0, count: positions.count, materialIndex: 0 }];

        for (const group of groups) {
          const start = Math.max(0, Math.min(positions.count, Number(group.start) || 0));
          const count = Math.max(0, Math.min(positions.count - start, Number(group.count) || 0));
          if (count < 3) continue;
          const sourceMaterial = materials[group.materialIndex] || materials[0];
          const data = new Float32Array(count * 12);
          for (let i = 0; i < count; i++) {
            const sourceIndex = start + i;
            const offset = i * 12;
            const nx = normals.getX(sourceIndex);
            const ny = normals.getY(sourceIndex);
            const nz = normals.getZ(sourceIndex);
            data[offset] = (positions.getX(sourceIndex) - center.x) * factor;
            data[offset + 1] = (positions.getY(sourceIndex) - bounds.min.y) * factor;
            data[offset + 2] = (positions.getZ(sourceIndex) - center.z) * factor;
            data[offset + 3] = nx;
            data[offset + 4] = ny;
            data[offset + 5] = nz;
            data[offset + 6] = uvs ? uvs.getX(sourceIndex) : 0;
            data[offset + 7] = uvs ? uvs.getY(sourceIndex) : 0;

            if (tangents) {
              data[offset + 8] = tangents.getX(sourceIndex);
              data[offset + 9] = tangents.getY(sourceIndex);
              data[offset + 10] = tangents.getZ(sourceIndex);
              data[offset + 11] = tangents.getW(sourceIndex);
            } else {
              const reference = Math.abs(ny) < 0.9 ? [0, 1, 0] : [1, 0, 0];
              let tx = reference[1] * nz - reference[2] * ny;
              let ty = reference[2] * nx - reference[0] * nz;
              let tz = reference[0] * ny - reference[1] * nx;
              const length = Math.hypot(tx, ty, tz) || 1;
              data[offset + 8] = tx / length;
              data[offset + 9] = ty / length;
              data[offset + 10] = tz / length;
              data[offset + 11] = 1;
            }
          }
          const color = sourceMaterial?.color || new THREE.Color(0x9aabc0);
          const packedColor = [
            Number(color.r) || 0, Number(color.g) || 0, Number(color.b) || 0,
            Number.isFinite(sourceMaterial?.opacity) ? sourceMaterial.opacity : 1
          ];
          const materialOptions = materialOptionsFor(sourceMaterial);
          const material = Number(sourceMaterial?.metalness) > 0.5 ? 'metal' : 'smoothplastic';
          parts.push({
            mesh: createMesh(this.gl, data, this.gl.TRIANGLES, 12),
            color: packedColor, material,
            texture: materialOptions.baseColor,
            pbr: materialOptions
          });
        }
        renderGeometry.dispose();
        if (renderGeometry !== geometry) geometry.dispose();
        else if (geometry !== node.geometry) geometry.dispose();
      }

      if (!parts.length) throw new Error('Vehicle model contains no renderable mesh groups.');
      this.vehicleModels.set(key, parts);
      const textureCount = new Set(parts.flatMap((part) => [
        part.pbr.baseColor, part.pbr.metallicRoughness, part.pbr.normal, part.pbr.emissive, part.pbr.occlusion
      ].filter(Boolean))).size;
      // Count source meshes and actual triangles separately from material groups.
      // A one-cube fallback can no longer look like a "loaded" multi-mesh vehicle.
      const triangleCount = parts.reduce((total, part) => total + Math.floor(part.mesh.count / 3), 0);
      const dimensions = {
        x: Number(size.x.toFixed(2)),
        y: Number(size.y.toFixed(2)),
        z: Number(size.z.toFixed(2))
      };
      const nodeNames = visibleVehicleMeshes.slice(0, 8)
        .map((node) => String(node.name || node.type || 'unnamed').slice(0, 48));
      if (documentTextureStats.glbBaseColorMaterialCount > 0 && textureStats.baseColorTextureCount === 0) {
        throw new Error('The GLB contains an embedded base-colour map, but no Three.js material received it.');
      }
      console.info('Portal loaded ' + key + ': ' + visibleVehicleMeshes.length
        + ' visible meshes, ' + triangleCount + ' triangles, ' + parts.length
        + ' material groups and ' + textureCount + ' uploaded textures.', dimensions, nodeNames, textureStats, documentTextureStats);
      window.dispatchEvent(new CustomEvent('portal:vehicle-model-status', {
        detail: {
          key, status: 'loaded', pipeline: 'planet-webgl',
          meshCount: visibleVehicleMeshes.length, triangleCount,
          materialGroupCount: parts.length, textureCount, dimensions, nodeNames,
          ...textureStats, ...documentTextureStats
        }
      }));
      return {
        meshCount: visibleVehicleMeshes.length, triangleCount, dimensions,
        textureCount, ...textureStats, ...documentTextureStats
      };
    } catch (error) {
      console.warn('Portal could not load the ' + key + ' vehicle model:', error);
      window.dispatchEvent(new CustomEvent('portal:vehicle-model-status', {
        detail: { key, status: 'error', message: error?.message || String(error) }
      }));
      throw error;
    }
  }
  resize() {
    const rect=this.canvas.getBoundingClientRect();
    const maxRatio = window.matchMedia?.('(pointer: coarse)').matches ? 1.6 : 1.8;
    const ratio = Math.min(window.devicePixelRatio || 1, maxRatio);
    const w=Math.max(1,Math.floor(rect.width*ratio)),h=Math.max(1,Math.floor(rect.height*ratio));
    const resized = this.canvas.width!==w || this.canvas.height!==h;
    if(resized){
      this.canvas.width=w;
      this.canvas.height=h;
      // Synchronize Three.js only when the drawing buffer really changes.
      // Avoid resetting the shared canvas every frame.
      this.nativeVehicleRenderer?.setSize(w,h,false);
    }
    this.gl.viewport(0,0,w,h);
  }
  syncNativePlanetModels(placements, THREE, dt, eye) {
    const source = Array.isArray(placements) ? placements : [];
    const nearest = source
      .filter((item) => item && /^[0-9a-f-]{36}$/i.test(String(item.id || ''))
        && /^[0-9a-f-]{36}$/i.test(String(item.modelId || ''))
        && Array.isArray(item.position) && item.position.length === 3
        && item.position.every((value) => Number.isFinite(Number(value))))
      .map((item) => ({
        item,
        distance: Math.hypot(
          Number(item.position[0]) - Number(eye?.[0] || 0),
          Number(item.position[1]) - Number(eye?.[1] || 0),
          Number(item.position[2]) - Number(eye?.[2] || 0)
        )
      }))
      .filter((entry) => entry.distance < 100)
      .sort((a,b) => a.distance - b.distance)
      .slice(0,12);
    const wanted = new Set(nearest.map((entry) => entry.item.id));
    this.nativePlanetModelIds = wanted;
    const loader = this.nativeModelGLTFLoader;
    const scene = this.nativeVehicleScene;
    if (!loader || !scene) return;

    for (const {item} of nearest) {
      const placementId = item.id;
      let group = this.nativePlanetModelGroups.get(placementId);
      if (!group && !this.nativePlanetModelLoadRequests.has(placementId)) {
        const request = loader.loadAsync('/api/universe/models/' + encodeURIComponent(item.modelId))
          .then((gltf) => {
            if (!this.nativePlanetModelIds.has(placementId)) return;
            const model = gltf.scene;
            model.updateMatrixWorld(true);
            const bounds = new THREE.Box3().setFromObject(model);
            if (bounds.isEmpty()) throw new Error('Approved Portal model has no visible mesh.');
            const size = bounds.getSize(new THREE.Vector3());
            const targetHeight = ['character','npc','creature'].includes(item.category) ? 1.8 : 2.25;
            const fitScale = targetHeight / Math.max(0.01,size.y);
            model.scale.setScalar(fitScale);
            const center = bounds.getCenter(new THREE.Vector3());
            model.position.set(-center.x*fitScale,-bounds.min.y*fitScale,-center.z*fitScale);
            model.traverse((node) => {
              if (!node.isMesh) return;
              node.castShadow = true;
              node.receiveShadow = true;
              const materials = Array.isArray(node.material) ? node.material : [node.material];
              for (const material of materials) {
                if (!material) continue;
                if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
                material.needsUpdate = true;
              }
            });
            const wrapper = new THREE.Group();
            wrapper.name = 'Portal community model · ' + String(item.name || placementId).slice(0,64);
            wrapper.add(model);
            if (Array.isArray(gltf.animations) && gltf.animations.length) {
              const mixer = new THREE.AnimationMixer(model);
              mixer.clipAction(gltf.animations[0]).play();
              wrapper.userData.portalAnimationMixer = mixer;
            }
            wrapper.userData.portalPlacementId = placementId;
            wrapper.userData.portalModelId = item.modelId;
            scene.add(wrapper);
            this.nativePlanetModelGroups.set(placementId,wrapper);
          })
          .catch((error) => console.warn('Portal could not load approved planet model:', item.modelId, error?.message || error))
          .finally(() => this.nativePlanetModelLoadRequests.delete(placementId));
        this.nativePlanetModelLoadRequests.set(placementId,request);
      }
      group = this.nativePlanetModelGroups.get(placementId);
      if (!group) continue;
      group.position.set(Number(item.position[0]),Number(item.position[1]),Number(item.position[2]));
      group.rotation.set(0,Number(item.yaw)||0,0);
      group.scale.setScalar(Math.max(0.1,Math.min(5,Number(item.scale)||1)));
      group.userData.portalAnimationMixer?.update(Math.max(1/240,Math.min(Number(dt)||1/60,0.05)));
    }

    for (const [placementId,group] of this.nativePlanetModelGroups) {
      if (wanted.has(placementId)) continue;
      group.userData.portalAnimationMixer?.stopAllAction?.();
      scene.remove(group);
      group.traverse((node) => {
        if (!node.isMesh) return;
        node.geometry?.dispose?.();
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          if (!material) continue;
          for (const value of Object.values(material)) if (value?.isTexture) value.dispose?.();
          material.dispose?.();
        }
      });
      this.nativePlanetModelGroups.delete(placementId);
    }
  }

  renderNativeVehicleModels(scene, eye, target, width, height, fieldOfView, phoneJoyConHands = null, avatarState = null, dt = 1 / 60) {
    const renderer = this.nativeVehicleRenderer;
    const vehicleScene = this.nativeVehicleScene;
    const vehicleCamera = this.nativeVehicleCamera;
    const templates = this.nativeVehicleTemplates;
    const Group = this.nativeVehicleGroupConstructor;
    const entities = Array.isArray(scene?.entities) ? scene.entities : [];
    const planetPlacements = Array.isArray(scene?.portalModelPlacements) ? scene.portalModelPlacements : [];
    const isVehicleEntity = (entity) =>
      entity?.name?.startsWith("Vehicle:") || entity?.name?.startsWith("Nexus hover shuttle");
    const vehicleEntities = entities.filter(isVehicleEntity);
    const hulls = vehicleEntities.filter((entity) =>
      entity?.active !== false
      && (entity.name?.endsWith(":hull") || entity.name === "Nexus hover shuttle hull")
    );
    const emitDiagnostic = (detail) => {
      if (this.nativeVehicleGpuReportSent) return;
      this.nativeVehicleGpuReportSent = true;
      window.dispatchEvent(new CustomEvent("portal:vehicle-render-status", { detail }));
    };

    // The vehicle loader is asynchronous. Do not report the normal initial
    // frames while it is still preparing the GLBs, but always report once the
    // loaded templates reach the actual render pass—even when there are no
    // matching scene anchors or Three.js throws.
    const vehicleModelsAvailable = Boolean(templates?.size && this.nativeVehicleModelsReady);
    const avatarModelsAvailable = Boolean(this.nativeAvatarModelsReady && this.nativeAvatarTemplates?.size);
    if (!renderer || !vehicleScene || !vehicleCamera || !Group
      || (!vehicleModelsAvailable && !avatarModelsAvailable && !phoneJoyConHands
        && !planetPlacements.length && !this.nativePlanetModelGroups.size)) return;
    if (!Array.isArray(scene?.entities)) {
      emitDiagnostic({
        stage: "skipped",
        reason: "The active scene did not provide an entities array.",
        hullCount: 0, groupCount: this.nativeVehicleGroups.size,
        vehicleEntityCount: 0, vehicleEntityNames: []
      });
      return;
    }

    const wanted = new Set();
    for (const entity of hulls) {
      wanted.add(entity.name);
      const variant = entity.name.startsWith("Vehicle:portal-pulse-courier")
        ? "portal-pulse-courier"
        : entity.name.startsWith("Nexus hover shuttle")
          ? "nexus-shuttle"
          : "nexus-drift-skiff";
      const template = templates.get(variant);
      if (!template) continue;
      let group = this.nativeVehicleGroups.get(entity.name);
      if (!group || group.userData.portalVehicleVariant !== variant) {
        if (group) vehicleScene.remove(group);
        group = new Group();
        group.name = "Portal road car · " + entity.name;
        group.userData.portalVehicleVariant = variant;
        group.add(template.clone(true));
        vehicleScene.add(group);
        this.nativeVehicleGroups.set(entity.name, group);
      }
      group.position.set(
        Number(entity.position?.[0]) || 0,
        (Number(entity.position?.[1]) || 0) - (Number(entity.scale?.[1]) || 0.62) * 0.5,
        Number(entity.position?.[2]) || 0
      );
      group.scale.setScalar(1);
      group.rotation.set(
        Number(entity.rotation?.[0]) || 0,
        Number(entity.rotation?.[1]) || 0,
        Number(entity.rotation?.[2]) || 0
      );
    }
    for (const [name, group] of this.nativeVehicleGroups) {
      if (wanted.has(name)) continue;
      vehicleScene.remove(group);
      this.nativeVehicleGroups.delete(name);
    }

    if (avatarModelsAvailable && avatarState) {
      this.syncNativeAvatarModels(avatarState, this.nativeThree, this.cloneSkinnedModel, dt);
    }
    this.syncNativePlanetModels(planetPlacements,this.nativeThree,dt,eye);

    renderer.resetState();
    renderer.autoClear = false;
    renderer.setPixelRatio(1);
    renderer.setViewport(0, 0, width, height);
    renderer.setScissorTest(false);
    vehicleCamera.aspect = width / Math.max(1, height);
    vehicleCamera.fov = Number(fieldOfView) || 76;
    vehicleCamera.near = 0.08;
    vehicleCamera.far = 600;
    vehicleCamera.position.set(Number(eye[0]) || 0, Number(eye[1]) || 0, Number(eye[2]) || 0);
    vehicleCamera.up.set(0, 1, 0);
    vehicleCamera.lookAt(
      Number(target[0]) || 0,
      Number(target[1]) || 0,
      Number(target[2]) || 0
    );
    vehicleCamera.updateProjectionMatrix();
    vehicleCamera.updateMatrixWorld(true);
    if (this.phoneHandGroups && this.nativeThree) {
      const THREE = this.nativeThree;
      for (const side of ["left", "right"]) {
        const group = this.phoneHandGroups[side];
        const hand = phoneJoyConHands?.[side];
        group.visible = Boolean(phoneJoyConHands);
        if (!group.visible) continue;
        const x = Number(hand?.x ?? (side === "left" ? -0.24 : 0.24));
        const y = Number(hand?.y ?? -0.18);
        const local = new THREE.Vector3(x, y, -0.68).applyMatrix4(vehicleCamera.matrixWorld);
        if (!group.userData.portalInitialized) {
          group.position.copy(local);
          group.userData.portalInitialized = true;
        } else {
          group.position.lerp(local, 0.34);
        }
        group.quaternion.copy(vehicleCamera.quaternion);
        group.rotateX(-Math.PI / 2);
        for (const entry of (this.phoneHandBoneRest?.[side] || [])) {
          if (!/(thumb|index|middle|ring|pinky|little|finger)/.test(entry.name)) continue;
          const isThumb = entry.name.includes("thumb");
          entry.bone.rotation.z = entry.restZ + (hand?.grab ? (isThumb ? 0.48 : 0.92) : 0);
        }
      }
    }

    // Isolate renderer errors from the earlier custom WebGL world pass.
    for (let i = 0; i < 8; i++) {
      if (this.gl.getError() === this.gl.NO_ERROR) break;
    }
    let renderError = "";
    try {
      renderer.render(vehicleScene, vehicleCamera);
    } catch (error) {
      renderError = String(error?.message || error).slice(0, 220);
      console.warn("Portal Three.js vehicle draw failed:", error);
    }

    const vehicleStats = {
      meshCount: 0,
      uv0MeshCount: 0,
      uv1MeshCount: 0,
      paintMapCount: 0,
      decodedPaintMapCount: 0
    };
    for (const entity of hulls) {
      const group = this.nativeVehicleGroups.get(entity.name);
      group?.traverse((node) => {
        if (!node.isMesh || !node.geometry) return;
        vehicleStats.meshCount++;
        if (node.geometry.attributes?.uv) vehicleStats.uv0MeshCount++;
        if (node.geometry.attributes?.uv1) vehicleStats.uv1MeshCount++;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          const map = material?.map;
          if (!map) continue;
          vehicleStats.paintMapCount++;
          const image = map.image || map.source?.data;
          if (Number(image?.width || image?.videoWidth || image?.naturalWidth || 0) > 0) {
            vehicleStats.decodedPaintMapCount++;
          }
        }
      });
    }
    const glError = this.gl.getError();
    const errorNames = {
      [this.gl.INVALID_ENUM]: "INVALID_ENUM",
      [this.gl.INVALID_VALUE]: "INVALID_VALUE",
      [this.gl.INVALID_OPERATION]: "INVALID_OPERATION",
      [this.gl.OUT_OF_MEMORY]: "OUT_OF_MEMORY",
      [this.gl.CONTEXT_LOST_WEBGL]: "CONTEXT_LOST_WEBGL"
    };
    emitDiagnostic({
      stage: renderError ? "threw" : "rendered",
      reason: renderError,
      hullCount: hulls.length,
      groupCount: this.nativeVehicleGroups.size,
      vehicleEntityCount: vehicleEntities.length,
      vehicleEntityNames: vehicleEntities.slice(0, 10).map((entity) => String(entity.name).slice(0, 72)),
      hullNames: hulls.slice(0, 6).map((entity) => String(entity.name).slice(0, 72)),
      canvasWidth: this.canvas.width,
      canvasHeight: this.canvas.height,
      drawingBufferWidth: this.gl.drawingBufferWidth,
      drawingBufferHeight: this.gl.drawingBufferHeight,
      contextLost: Boolean(this.gl.isContextLost?.()),
      ...vehicleStats,
      drawCalls: Number(renderer.info?.render?.calls) || 0,
      triangles: Number(renderer.info?.render?.triangles) || 0,
      gpuTextureCount: Number(renderer.info?.memory?.textures) || 0,
      glError,
      glErrorName: errorNames[glError] || (glError === this.gl.NO_ERROR ? "none" : "unknown")
    });
  }
  draw(mesh, vp, model, color, material = 'plastic', texture = null, pbr = null) {
    const gl = this.gl;
    const p = this.program;
    const stride = mesh.strideBytes || 24;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    if (mesh.hasUv) {
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
    } else {
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib2f(2, 0, 0);
    }
    if (mesh.hasTangent) {
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
    } else {
      gl.disableVertexAttribArray(3);
      gl.vertexAttrib4f(3, 1, 0, 0, 1);
    }

    gl.uniformMatrix4fv(p.vp, false, vp);
    gl.uniformMatrix4fv(p.model, false, model);
    const sx = Math.hypot(model[0], model[1], model[2]) || 1;
    const sy = Math.hypot(model[4], model[5], model[6]) || 1;
    const sz = Math.hypot(model[8], model[9], model[10]) || 1;
    const normalMatrix = new Float32Array([
      model[0] / (sx * sx), model[1] / (sx * sx), model[2] / (sx * sx),
      model[4] / (sy * sy), model[5] / (sy * sy), model[6] / (sy * sy),
      model[8] / (sz * sz), model[9] / (sz * sz), model[10] / (sz * sz)
    ]);
    gl.uniformMatrix3fv(p.normal,false,normalMatrix);
    gl.uniform4fv(p.color, color);
    gl.uniform3fv(p.camera, this.currentRenderCamera || [0, 0, 0]);

    const materialCode = material === 'smoothplastic' ? 1 : material === 'metal' ? 2 : material === 'neon' ? 3
      : material === 'skin' ? 4 : material === 'fabric' ? 5 : material === 'hair' ? 6 : 0;
    gl.uniform1f(p.material, materialCode);
    gl.uniform1f(p.vehiclePbr, pbr ? 1 : 0);

    if (pbr) {
      const bindTexture = (unit, tex, samplerLocation, hasLocation) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        let validTexture = null;
        if (tex) {
          try {
            if (gl.isTexture(tex)) validTexture = tex;
          } catch { /* ignore stale or foreign-context texture handles */ }
        }
        gl.bindTexture(gl.TEXTURE_2D, validTexture);
        gl.uniform1i(samplerLocation, unit);
        gl.uniform1f(hasLocation, validTexture ? 1 : 0);
      };
      bindTexture(0, pbr.baseColor, p.texture, p.hasTexture);
      bindTexture(1, pbr.metallicRoughness, p.metallicRoughnessTexture, p.hasMetallicRoughnessTexture);
      bindTexture(2, pbr.normal, p.normalTexture, p.hasNormalTexture);
      bindTexture(3, pbr.emissive, p.emissiveTexture, p.hasEmissiveTexture);
      bindTexture(4, pbr.occlusion, p.occlusionTexture, p.hasOcclusionTexture);
      gl.uniform1f(p.baseColorSrgb, pbr.baseColorSrgb ? 1 : 0);
      gl.uniform1f(p.emissiveSrgb, pbr.emissiveSrgb ? 1 : 0);
      gl.uniform1f(p.metalnessFactor, pbr.metalness);
      gl.uniform1f(p.roughnessFactor, pbr.roughness);
      gl.uniform2fv(p.normalScale, pbr.normalScale);
      gl.uniform3fv(p.emissiveFactor, pbr.emissive);
      gl.uniform1f(p.occlusionStrength, pbr.occlusionStrength);
      gl.uniform1f(p.alphaCutoff, pbr.alphaCutoff);
      if (pbr.transparent) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(pbr.depthWrite);
      } else {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
    } else {
      gl.activeTexture(gl.TEXTURE0);
      let validTexture = null;
      if (texture) {
        try {
          if (gl.isTexture(texture)) validTexture = texture;
        } catch { /* ignore stale or foreign-context texture handles */ }
      }
      gl.bindTexture(gl.TEXTURE_2D, validTexture);
      gl.uniform1i(p.texture, 0);
      gl.uniform1f(p.hasTexture, validTexture ? 1 : 0);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }

    gl.drawArrays(mesh.mode, 0, mesh.count);
    if (pbr?.transparent) {
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.activeTexture(gl.TEXTURE0);
  }
  modelFor(position, rotation, dimensions) {
    let m=translate(position[0],position[1],position[2]);
    m=multiply(mat4(),m,rotateY(rotation[1]||0));
    m=multiply(mat4(),m,rotateX(rotation[0]||0));
    m=multiply(mat4(),m,rotateZ(rotation[2]||0));
    return multiply(mat4(),m,scale(dimensions[0],dimensions[1],dimensions[2]));
  }
  setCameraDistance(distance) {
    const value = Number(distance);
    this.cameraDistance = Math.max(MIN_CAMERA_DISTANCE, Math.min(16, Number.isFinite(value) ? value : 7.2));
    return this.cameraDistance;
  }
  isZoomedFirstPerson() {
    return !this.forceFirstPerson && this.cameraDistance <= FIRST_PERSON_ZOOM_DISTANCE;
  }
  zoomBy(amount) {
    const change = Math.max(-8, Math.min(8, Number(amount) || 0));
    if (this.forceFirstPerson) {
      this.fieldOfView = Math.max(50, Math.min(88, this.fieldOfView + change * 8));
      return this.fieldOfView;
    }
    this.cameraDistance = Math.max(MIN_CAMERA_DISTANCE, Math.min(16, this.cameraDistance + change));
    return this.cameraDistance;
  }
  setCameraMode(firstPerson) {
    this.forceFirstPerson = firstPerson === true;
    this.firstPersonMode = this.forceFirstPerson;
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
    this.fieldOfView = 76;
    this.forceFirstPerson = false;
    this.firstPersonMode = false;
  }
  invalidateTerrain(terrain) {
    const cached = terrain && this.terrainCache.get(terrain);
    if (cached?.buffer) this.gl.deleteBuffer(cached.buffer);
    if (terrain) this.terrainCache.delete(terrain);
  }
  ensurePortalTarget(id) {
    const old=this.portalTargets.get(id); if(old) return old;
    const gl=this.gl,width=256,height=312;
    const framebuffer=gl.createFramebuffer(),texture=gl.createTexture(),depth=gl.createRenderbuffer();
    if(!framebuffer||!texture||!depth) return null;
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
    gl.bindRenderbuffer(gl.RENDERBUFFER,depth); gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,width,height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);
    const complete=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER,null); gl.bindTexture(gl.TEXTURE_2D,null); gl.bindRenderbuffer(gl.RENDERBUFFER,null);
    if(!complete){gl.deleteFramebuffer(framebuffer);gl.deleteTexture(texture);gl.deleteRenderbuffer(depth);return null;}
    const target={framebuffer,texture,depth,width,height}; this.portalTargets.set(id,target); return target;
  }
  renderScenePass(scene,player,remotePlayers,eye,target,width,height,options,motionOverrides,framebuffer=null,skipPortalSurfaces=false,skipPortalSurfaceIds=null,cameraOverride=null) {
    const gl=this.gl;
    const viewport=cameraOverride?.viewport || {x:0,y:0,width,height};
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer); gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
    const clear=options.clearColor||[.47,.68,.82,1]; gl.clearColor(clear[0],clear[1],clear[2],clear[3]??1);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT); gl.useProgram(this.program.handle);
    // Build camera up from the view direction instead of forcing world-up.
    // A fixed [0,1,0] becomes nearly parallel to the view when looking steeply
    // upward, making the view matrix unstable and causing a sudden camera snap.
    const dx = target[0] - eye[0];
    const dy = target[1] - eye[1];
    const dz = target[2] - eye[2];
    const viewLength = Math.max(1e-6, Math.hypot(dx, dy, dz));
    const forward = [dx / viewLength, dy / viewLength, dz / viewLength];
    const horizontal = Math.hypot(forward[0], forward[2]);
    const safeHorizontal = Math.max(horizontal, 1e-4);
    const right = [-forward[2] / safeHorizontal, 0, forward[0] / safeHorizontal];
    const cameraUp = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0]
    ];
    const view=cameraOverride?.viewMatrix || lookAt(mat4(),eye,target,cameraUp);
    const proj=cameraOverride?.projectionMatrix || perspective(mat4(),(options.fieldOfView??62)*Math.PI/180,width/Math.max(1,height),.08,600);
    const vp=cameraOverride?.viewProjection || multiply(mat4(),proj,view);
    const renderCamera=cameraOverride?.eye || eye; this.currentRenderCamera = renderCamera; gl.uniform3fv(this.program.camera,renderCamera);
    if(options.sceneVisible!==false){
      this.draw(this.grid,vp,identity(mat4()),[.19,.28,.35,.55]);
      if(scene.terrain?.enabled){
        let cached=this.terrainCache.get(scene.terrain);
        if(!cached){cached=createMesh(gl,terrainData(scene.terrain));this.terrainCache.set(scene.terrain,cached);}
        this.draw(cached,vp,identity(mat4()),entityColor('Terrain',scene.terrain.color||'#4f956b'));
      }
      for(const entity of scene.entities){
        if(!entity.active||(entity.name==='Spawn'||entity.name.startsWith('Spawn '))||entity.name.startsWith('Player ')) continue;
        const isVehicleEntity = entity.name.startsWith('Vehicle:') || entity.name.startsWith('Nexus hover shuttle');
        const isVehicleHull = entity.name.endsWith(':hull') || entity.name === 'Nexus hover shuttle hull';
        const vehicleKey = entity.name.startsWith('Vehicle:portal-pulse-courier')
          ? 'portal-pulse-courier'
          : entity.name.startsWith('Nexus hover shuttle')
            ? 'nexus-shuttle'
            : 'nexus-drift-skiff';
        const vehicleParts = isVehicleEntity ? this.vehicleModels.get(vehicleKey) : null;
        if (isVehicleEntity) {
          // Vehicle scene definitions still carry legacy primitive pieces for
          // physics/boarding compatibility. Never render those as the visible
          // car: that was the source of the stacked-box appearance. The GLB is
          // the sole visual representation; a failed load remains hidden and
          // reports through portal:vehicle-model-status.
          if (isVehicleHull && vehicleParts) {
            const anchor = [...entity.position];
            anchor[1] -= (Number(entity.scale?.[1]) || 0.62) * 0.5;
            const vehicleMatrix = this.modelFor(anchor, entity.rotation, [1, 1, 1]);
            for (const part of vehicleParts) this.draw(part.mesh, vp, vehicleMatrix, part.color, part.material, part.texture, part.pbr);
          }
          continue;
        }
        const mesh=entity.shape==='sphere'?this.avatarSphere:entity.shape==='cylinder'?this.cylinder:entity.shape==='wedge'?this.wedge:this.cube;
        this.draw(mesh,vp,this.modelFor(entity.position,entity.rotation,entity.scale),entityColor(entity.name,entity.color),entity.material);
      }
      for(const visual of (scene.portalVisuals||[])){
        if(visual.portalSurface&&(skipPortalSurfaces||skipPortalSurfaceIds?.has(visual.portalId))) continue;
        this.draw(this.cube,vp,this.modelFor(visual.position,visual.rotation,visual.scale),entityColor(visual.name,visual.color),visual.material);
      }
    }
    if (options.showLocalAvatar !== false
      && (!options.realistic3DAvatars || skipPortalSurfaces || !this.realisticAvatarKeys.has('local'))) {
      this.drawAvatar(vp,player,0,'local',1/60,motionOverrides?.get('local'));
    }
    for(const remote of remotePlayers){
      if(remote?.alive===false) continue;
      if(remote?.position?.length===3&&remote.position.every(Number.isFinite)){
        const key=remote.playerId??remote.id??remote.name??remote.colorIndex??'remote';
        if (!options.realistic3DAvatars || skipPortalSurfaces || !this.realisticAvatarKeys.has('remote:' + key)) {
          this.drawAvatar(vp,remote,(remote.colorIndex??1)+1,'remote:'+key,1/60,motionOverrides?.get('remote:'+key));
        }
      }
    }
    // Camera-anchored controller hands for phone VR; true 6DoF poses are not
    // exposed by the iPhone browser Gamepad API.
    if (options.phoneJoyConHands && !this.phoneHandGroups && !skipPortalSurfaces) {
      const fx=target[0]-eye[0], fy=target[1]-eye[1], fz=target[2]-eye[2];
      const fl=Math.hypot(fx,fy,fz)||1;
      const forward=[fx/fl,fy/fl,fz/fl];
      const right=[-forward[2],0,forward[0]];
      const rl=Math.hypot(right[0],right[2])||1;
      right[0]/=rl; right[2]/=rl;
      const up=[
        right[1]*forward[2]-right[2]*forward[1],
        right[2]*forward[0]-right[0]*forward[2],
        right[0]*forward[1]-right[1]*forward[0]
      ];
      for (const [side,hand] of Object.entries(options.phoneJoyConHands)) {
        if (!hand) continue;
        const center=[
          eye[0]+forward[0]*.62+right[0]*(hand.x||0)+up[0]*(hand.y||0),
          eye[1]+forward[1]*.62+right[1]*(hand.x||0)+up[1]*(hand.y||0),
          eye[2]+forward[2]*.62+right[2]*(hand.x||0)+up[2]*(hand.y||0)
        ];
        const tint=hand.grab
          ? (side==='left'?[.68,.48,1,1]:[.35,.96,.9,1])
          : (side==='left'?[.48,.35,1,1]:[.22,.82,.94,1]);
        const palmScale=hand.grab?[.075,.075,.075]:[.085,.105,.075];
        this.draw(this.avatarSphere,vp,this.modelFor(center,[0,0,0],palmScale),tint,'smoothplastic');
        for(let finger=0;finger<3;finger++){
          const spread=(finger-1)*.045;
          const fingertip=[
            center[0]+right[0]*spread+up[0]*.035,
            center[1]+right[1]*spread+up[1]*.035,
            center[2]+right[2]*spread+up[2]*.035
          ];
          this.draw(this.avatarSphere,vp,this.modelFor(fingertip,[0,0,0],[.025,.045,.026]),tint,'smoothplastic');
        }
      }
    }
    return vp;
  }
  drawPortalSurface(visual,texture,viewProjection){
    const gl=this.gl,p=this.portalProgram; gl.useProgram(p.handle); gl.bindBuffer(gl.ARRAY_BUFFER,this.portalQuad.buffer);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,20,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,2,gl.FLOAT,false,20,12);
    gl.uniformMatrix4fv(p.viewProjection,false,viewProjection);
    gl.uniformMatrix4fv(p.model,false,this.modelFor(visual.position,visual.rotation,[2.35,2.85,1]));
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(p.texture,0);
    gl.drawArrays(gl.TRIANGLES,0,this.portalQuad.count);
  }
  render(scene,player,dt,remotePlayers=[],options={}){
    this.resize();
    const gl=this.gl,w=this.canvas.width,h=this.canvas.height;
    const delta=Math.max(1/240,Math.min(dt||1/60,.05));
    const forcedFirstPerson = options.firstPerson === true || this.forceFirstPerson;
    const firstPerson = forcedFirstPerson || this.cameraDistance <= FIRST_PERSON_ZOOM_DISTANCE;
    this.firstPersonMode = firstPerson;
    if (!forcedFirstPerson) {
      this.cameraDistanceCurrent += (this.cameraDistance - this.cameraDistanceCurrent) * (1 - Math.exp(-12 * delta));
    }
    const desiredYaw=Number(player.yaw)||0;
    const desiredPitch=Math.max(-1.25,Math.min(1.25,Number(player.pitch)||0));
    const angleFollow=1-Math.exp(-55*delta);
    if(!this.cameraAngles)this.cameraAngles=[desiredYaw,desiredPitch];
    else{
      const yawDelta=Math.atan2(Math.sin(desiredYaw-this.cameraAngles[0]),Math.cos(desiredYaw-this.cameraAngles[0]));
      this.cameraAngles[0]+=yawDelta*angleFollow;
      this.cameraAngles[1]+=(desiredPitch-this.cameraAngles[1])*angleFollow;
    }
    const yaw=this.cameraAngles[0],pitch=this.cameraAngles[1];
    const walkBob=player.grounded?Math.sin(Number(player.walkPhase)||0)*.009:0;
    const target=[player.position[0],player.position[1]+(options.targetHeight??.82),player.position[2]];
    let desiredEye;
    let cameraForward;
    if(firstPerson){
      cameraForward=[Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];
      desiredEye=[player.position[0],player.position[1]+(options.eyeHeight??.76)+walkBob,player.position[2]];
    }else{
      const orbitPitch=Math.max(-1.0,Math.min(.65,pitch-.18));
      cameraForward=[Math.sin(yaw)*Math.cos(orbitPitch),Math.sin(orbitPitch),-Math.cos(yaw)*Math.cos(orbitPitch)];
      desiredEye=[
        target[0]-cameraForward[0]*this.cameraDistanceCurrent,
        target[1]-cameraForward[1]*this.cameraDistanceCurrent,
        target[2]-cameraForward[2]*this.cameraDistanceCurrent
      ];
    }
    if(!this.cameraEye){
      this.cameraEye=[...desiredEye];
      this.cameraVelocity=[0,0,0];
    }else{
      smoothDampVector(this.cameraEye,desiredEye,this.cameraVelocity,options.smoothTime??.035,delta);
    }
    this.cameraTarget=firstPerson?[
      this.cameraEye[0]+cameraForward[0]*12,
      this.cameraEye[1]+cameraForward[1]*12,
      this.cameraEye[2]+cameraForward[2]*12
    ]:[...target];
    const renderOptions={...options,showLocalAvatar:!firstPerson,fieldOfView:options.fieldOfView??this.fieldOfView,realistic3DAvatars:true};
    const motions=new Map();
    motions.set('local',this.avatarMotionFor('local',player,delta));
    for(const remote of remotePlayers){
      if(!remote||remote?.position?.length!==3||!remote.position.every(Number.isFinite))continue;
      const key=remote.playerId??remote.id??remote.name??remote.colorIndex??'remote';
      motions.set('remote:'+key,this.avatarMotionFor('remote:'+key,remote,delta));
    }
    const portalViews=(scene.portalVisuals||[])
      .filter(v=>v.portalSurface&&v.portalId&&v.portalSource&&v.portalTarget)
      .map(visual=>({visual,distance:Math.hypot(visual.position[0]-this.cameraEye[0],visual.position[1]-this.cameraEye[1],visual.position[2]-this.cameraEye[2])}))
      .filter(entry=>entry.distance<120).sort((a,b)=>a.distance-b.distance).slice(0,8)
      .map(({visual})=>({visual,target:this.ensurePortalTarget(visual.portalId)})).filter(entry=>Boolean(entry.target));
    this.prepareRealisticAvatarVisibility(player, remotePlayers, this.cameraEye, renderOptions);
    const portalIds=new Set(portalViews.map(entry=>entry.visual.portalId));
    const mainVP=this.renderScenePass(scene,player,remotePlayers,this.cameraEye,this.cameraTarget,w,h,renderOptions,motions,null,false,portalIds);
    for(const {visual,target} of portalViews){
      const virtualEye=transformPortalPoint(this.cameraEye,visual.portalSource,visual.portalTarget);
      const virtualLook=transformPortalPoint(this.cameraTarget,visual.portalSource,visual.portalTarget);
      this.renderScenePass(scene,player,remotePlayers,virtualEye,virtualLook,target.width,target.height,renderOptions,motions,target.framebuffer,true);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,w,h);
      this.drawPortalSurface(visual,target.texture,mainVP);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,w,h);
    if (this.nativeVehicleRenderer) {
      this.renderNativeVehicleModels(scene, this.cameraEye, this.cameraTarget, w, h, renderOptions.fieldOfView, renderOptions.phoneJoyConHands || null, {
        player, remotePlayers, motions, showLocalAvatar: renderOptions.showLocalAvatar
      }, delta);
    }
  }

    async prepareXR() {
    if (typeof this.gl.makeXRCompatible === "function") await this.gl.makeXRCompatible();
  }
  renderXRFrame(scene,player,dt,remotePlayers=[],options={},xrFrame,referenceSpace,origin={}) {
    if (!xrFrame || !referenceSpace) return;
    const session=xrFrame.session;
    const layer=session?.renderState?.baseLayer;
    const viewerPose=xrFrame.getViewerPose(referenceSpace);
    if (!layer || !viewerPose) return;

    const gl=this.gl;
    const originPosition=origin.position || player.position;
    const originYaw=Number(origin.yaw) || 0;
    const originY=Number.isFinite(Number(origin.originY))
      ? Number(origin.originY)
      : (Number(player.position[1]) || .9) - .9;
    const worldFromReference=multiply(
      mat4(),
      translate(originPosition[0],originY,originPosition[2]),
      rotateY(-originYaw)
    );
    const worldToReference=multiply(
      mat4(),
      rotateY(originYaw),
      translate(-originPosition[0],-originY,-originPosition[2])
    );

    const motions=new Map();
    for(const remote of remotePlayers){
      if(!remote || remote?.position?.length!==3 || !remote.position.every(Number.isFinite)) continue;
      const key=remote.playerId??remote.id??remote.name??remote.colorIndex??'remote';
      motions.set('remote:'+key,this.avatarMotionFor('remote:'+key,remote,dt));
    }
    const renderOptions={...options,showLocalAvatar:false};
    const portalCandidates=(scene.portalVisuals||[])
      .filter(v=>v.portalSurface&&v.portalId&&v.portalSource&&v.portalTarget)
      .map(visual=>({visual,distance:Math.hypot(
        visual.position[0]-player.position[0],
        visual.position[1]-player.position[1],
        visual.position[2]-player.position[2]
      )}))
      .filter(entry=>entry.distance<100)
      .sort((a,b)=>a.distance-b.distance)
      .slice(0,2)
      .map(({visual})=>({visual,target:this.ensurePortalTarget(visual.portalId)}))
      .filter(entry=>Boolean(entry.target));
    const portalIds=new Set(portalCandidates.map(entry=>entry.visual.portalId));

    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
      for(const view of viewerPose.views){
        const viewport=layer.getViewport(view);
        if(!viewport) continue;
        gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
        gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(viewport.x,viewport.y,viewport.width,viewport.height);

        const projectionMatrix=new Float32Array(view.projectionMatrix);
        const viewMatrix=multiply(
          mat4(),
          new Float32Array(view.transform.inverse.matrix),
          worldToReference
        );
        const eyeLocal=view.transform.position;
        const c=Math.cos(originYaw), s=Math.sin(originYaw);
        const eye=[
          originPosition[0]+c*eyeLocal.x-s*eyeLocal.z,
          originY+eyeLocal.y,
          originPosition[2]+s*eyeLocal.x+c*eyeLocal.z
        ];
        const viewProjection=multiply(mat4(),projectionMatrix,viewMatrix);
        const mainVP=this.renderScenePass(
          scene,player,remotePlayers,eye,[eye[0],eye[1],eye[2]-1],
          viewport.width,viewport.height,renderOptions,motions,
          layer.framebuffer,false,portalIds,
          {viewMatrix,projectionMatrix,viewProjection,eye,viewport}
        );

        for(const {visual,target} of portalCandidates){
          const virtualEye=transformPortalPoint(eye,visual.portalSource,visual.portalTarget);
          const forward=[eye[0],eye[1],eye[2]-1];
          const virtualLook=transformPortalPoint(forward,visual.portalSource,visual.portalTarget);
          const portalView=lookAt(mat4(),virtualEye,virtualLook,[0,1,0]);
          const portalVP=multiply(mat4(),projectionMatrix,portalView);
          gl.disable(gl.SCISSOR_TEST);
          this.renderScenePass(
            scene,player,remotePlayers,virtualEye,virtualLook,
            target.width,target.height,renderOptions,motions,
            target.framebuffer,true,null,
            {viewMatrix:portalView,projectionMatrix,viewProjection:portalVP,eye:virtualEye}
          );
          gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
          gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(viewport.x,viewport.y,viewport.width,viewport.height);
          this.drawPortalSurface(visual,target.texture,mainVP);
        }

        for(const source of (session.inputSources||[])){
          if(!source.targetRaySpace) continue;
          const controllerPose=xrFrame.getPose(source.targetRaySpace,referenceSpace);
          if(!controllerPose?.transform?.matrix) continue;
          const controllerWorld=multiply(
            mat4(),
            worldFromReference,
            new Float32Array(controllerPose.transform.matrix)
          );
          const body=multiply(mat4(),controllerWorld,scale(.115,.09,.22));
          const beam=multiply(
            mat4(),
            controllerWorld,
            multiply(mat4(),translate(0,0,-.38),scale(.012,.012,.54))
          );
          const color=source.handedness==='left'?[.48,.35,1,1]:[.22,.82,.94,1];
          this.draw(this.cube,mainVP,body,color,'smoothplastic');
          this.draw(this.cube,mainVP,beam,[color[0],color[1],color[2],.72],'neon');
        }
      }
      gl.flush();
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0,0,this.canvas.width,this.canvas.height);
    }
  }
  renderNativeAvatarPreview(avatar, yaw, width, height, dt = 1 / 60) {
    const THREE = this.nativeThree;
    const renderer = this.nativeVehicleRenderer;
    if (!THREE || !renderer || !this.nativeAvatarModelsReady || !this.cloneSkinnedModel) return false;
    if (!this.nativeAvatarPreviewScene) {
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xe4edff, 0x303144, 1.8));
      const keyLight = new THREE.DirectionalLight(0xffeddb, 2.5);
      keyLight.position.set(-4, 7, 5);
      scene.add(keyLight);
      const fillLight = new THREE.DirectionalLight(0x9bc7ff, 1.0);
      fillLight.position.set(5, 3, -4);
      scene.add(fillLight);
      const platform = new THREE.Mesh(
        new THREE.CylinderGeometry(.37, .39, .07, 56),
        new THREE.MeshStandardMaterial({ color: 0x151d31, roughness: .64, metalness: .16 })
      );
      platform.position.y = -.035;
      scene.add(platform);
      const trim = new THREE.Mesh(
        new THREE.TorusGeometry(.37, .008, 8, 56),
        new THREE.MeshStandardMaterial({
          color: 0x7564e9, emissive: 0x28204f, roughness: .42, metalness: .55
        })
      );
      trim.rotation.x = Math.PI / 2;
      trim.position.y = .005;
      scene.add(trim);
      this.nativeAvatarPreviewScene = scene;
      this.nativeAvatarPreviewCamera = new THREE.PerspectiveCamera(34, 1, .08, 60);
    }

    let variant = this.avatarTemplateKey({ avatar: avatar || {} }, 'local');
    if (!this.nativeAvatarTemplates.has(variant)) variant = this.realisticAvatarVariant({ avatar: avatar || {} }, 'local');
    if (!this.nativeAvatarTemplates.has(variant)) variant = variant === 'man' ? 'woman' : 'man';
    if (!this.nativeAvatarTemplates.has(variant)) return false;
    const accessoryKey = variant.startsWith('model:')
      ? 'accessory-none' : String(avatar?.accessory || 'accessory-none');
    let previewGroup = this.nativeAvatarPreviewGroup;
    if (previewGroup && (previewGroup.userData.portalAvatarVariant !== variant
      || previewGroup.userData.portalAccessoryKey !== accessoryKey)) {
      previewGroup.userData.mixer?.stopAllAction?.();
      this.nativeAvatarPreviewScene.remove(previewGroup);
      previewGroup = null;
      this.nativeAvatarPreviewGroup = null;
    }
    if (!previewGroup) {
      previewGroup = this.createNativeAvatarGroup(
        'avatar-editor-preview', { avatar: avatar || {} }, variant,
        accessoryKey, THREE, this.cloneSkinnedModel
      );
      if (!previewGroup) return false;
      this.nativeAvatarPreviewScene.add(previewGroup);
      this.nativeAvatarPreviewGroup = previewGroup;
    }
    previewGroup.position.set(0, 0, 0);
    previewGroup.rotation.set(0, Number(yaw) || 0, 0);
    const previewData = previewGroup.userData;
    if (previewData.headBone) {
      const rest = previewData.restPose.find((bone) => bone.bone === previewData.headBone)?.quaternion;
      if (rest) {
        previewData.headBone.quaternion.copy(rest);
        previewData.headBone.rotateY(.018);
      }
    }

    previewData.mixer?.update(Math.max(1 / 240, Math.min(Number(dt) || 1 / 60, .05)));
    const camera = this.nativeAvatarPreviewCamera;
    camera.aspect = width / Math.max(1, height);
    camera.position.set(.9, 1.12, 3.8);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, .75, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    renderer.resetState();
    renderer.autoClear = false;
    renderer.setPixelRatio(1);
    renderer.setViewport(0, 0, width, height);
    renderer.setScissorTest(false);
    renderer.render(this.nativeAvatarPreviewScene, camera);
    return true;
  }
  renderAvatarPreview(avatar, yaw = 0, dt = 1 / 60) {
    this.resize();
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;
    const delta = Math.max(1/240,Math.min(Number(dt)||1/60,.05));
    gl.clearColor(.105,.125,.19,1);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program.handle);

    const target = [0,.12,0];
    const eye = [1.05,.92,3.05];
    const view = lookAt(mat4(),eye,target,[0,1,0]);
    const projection = perspective(mat4(),34*Math.PI/180,width/Math.max(1,height),.08,60);
    const vp = multiply(mat4(),projection,view);
    gl.uniform3fv(this.program.camera,eye);

    const realisticPreview = this.renderNativeAvatarPreview(avatar || {}, yaw, width, height, delta);
    if (!realisticPreview) {
      // Retain the original avatar builder for unsupported/custom parts and
      // while the external CC0 GLBs are still loading.
      this.draw(this.avatarSphere || this.cube,vp,
        this.modelFor([0,-.875,0],[0,0,0],[.66,.035,.43]),[.075,.09,.14,1]);
      this.drawAvatar(vp,{
        position:[0,0,0],facingYaw:Number(yaw)||0,yaw:Number(yaw)||0,
        grounded:true,avatar:avatar||{}
      },0,'avatar-editor-preview',delta);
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
        position: [...position], phase: 0, time: 0, walk: 0, air: airTarget,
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
    motion.position = [...position];
    return motion;
  }
  drawAvatar(vp,player,paletteIndex = 0, motionKey = 'local', dt = 1 / 60, motionOverride = null) {
    const p = player.position;
    const yaw = player.facingYaw ?? player.yaw ?? 0;
    const motion = motionOverride || this.avatarMotionFor(motionKey, player, dt);
    const walk = motion.walk * (1 - motion.air * .94);
    const air = motion.air;
    const flying = player.flying === true;
    const phase = motion.phase;
    const stride = Math.sin(phase) * walk;
    const idleSway = Math.sin(motion.time * 1.25);
    const breathing = Math.sin(motion.time * 2.15) * .004 * (1 - walk) * (1 - air);
    const bodyBob = walk * (.010 + Math.abs(Math.sin(phase * 2)) * .014)
      + idleSway * .0025 * (1 - walk) * (1 - air) - motion.landing * .024 + breathing;
    const bodyPitch = -stride * .048 + air * .025 - motion.landing * .045;
    const headTilt = idleSway * .018 * (1 - walk) * (1 - air) - stride * .016 - air * .025;

    const avatar = player.avatar || {};
    const hairId = avatar.hair || 'hair-short';
    const faceId = avatar.face || 'face-classic';
    const torsoId = avatar.torso || 'torso-portal-tee';
    const pantsId = avatar.pants || 'pants-classic';
    const accessory = avatar.accessory || 'accessory-none';
    const decodeCustomItem = id => {
      const match = typeof id === 'string'
        ? id.match(/^ugc_(face|hair|torso|pants|accessory)_([a-z]+)_([0-9a-f]{6})_([0-9a-f]{6})_[0-9a-f]{8}$/i)
        : null;
      return match ? { category:match[1].toLowerCase(),style:match[2].toLowerCase(),color:'#'+match[3],secondaryColor:'#'+match[4] } : null;
    };
    const customParts = {
      face:decodeCustomItem(faceId), hair:decodeCustomItem(hairId),
      torso:decodeCustomItem(torsoId), pants:decodeCustomItem(pantsId),
      accessory:decodeCustomItem(accessory)
    };
    const geometryFor = category => {
      const itemId = avatar[category];
      const inlineParts = avatar.customItems?.[category];
      const catalogParts = this.avatarItemById.get(itemId)?.customGeometry;
      return Array.isArray(inlineParts) ? inlineParts : catalogParts;
    };
    const faceStyle = customParts.face?.style || ({'face-classic':'smile','face-wink':'wink','face-cool':'cool','face-sleepy':'sleepy'}[faceId] || 'smile');
    const hairStyle = customParts.hair?.style || ({'hair-short':'short','hair-swept':'swept','hair-swept-starter':'swept','hair-spiky':'spiky','hair-curly':'curly'}[hairId] || 'short');
    const torsoStyle = customParts.torso?.style || ({'torso-portal-tee':'tee','torso-sky-tee':'tee','torso-hoodie':'hoodie','torso-bomber':'bomber'}[torsoId] || 'tee');
    const pantsStyle = customParts.pants?.style || ({'pants-classic':'classic','pants-olive-starter':'classic','pants-cargo':'cargo','pants-track':'track'}[pantsId] || 'classic');
    const accessoryStyle = customParts.accessory?.style || ({'accessory-cap':'cap','accessory-headphones':'headphones','accessory-halo':'halo','accessory-headband':'headband'}[accessory] || 'none');
    const color = (hex, fallback = [.5,.5,.5,1]) => {
      if (!/^#[0-9a-f]{6}$/i.test(String(hex || ''))) return fallback;
      return [1,3,5].map(offset => parseInt(hex.slice(offset,offset+2),16) / 255).concat(1);
    };
    const hairColors = {
      'hair-short':'#30263B','hair-swept':'#49352E','hair-spiky':'#25213A',
      'hair-curly':'#6A4030','hair-swept-starter':'#49352E'
    };
    const shirtColors = {
      'torso-portal-tee':'#735BEE','torso-hoodie':'#239AB3',
      'torso-bomber':'#292540','torso-sky-tee':'#239AB3'
    };
    const pantColors = {
      'pants-classic':'#29344D','pants-cargo':'#53634E',
      'pants-track':'#252A3D','pants-olive-starter':'#53634E'
    };
    const accentColors = {
      'torso-portal-tee':'#5ADCEB','torso-hoodie':'#B1F4F4',
      'torso-bomber':'#72F4FF','torso-sky-tee':'#B1F4F4',
      'pants-cargo':'#8D9A73','pants-track':'#B9AAFF'
    };
    const skin = color(customParts.face?.color || (faceStyle === 'sleepy' ? '#E5B58E' : '#D9A780'));
    const hair = color(customParts.hair?.color || hairColors[hairId] || '#30263B');
    const shirt = color(customParts.torso?.color || shirtColors[torsoId] || '#735BEE');
    const pants = color(customParts.pants?.color || pantColors[pantsId] || '#29344D');
    const accent = color(customParts.torso?.secondaryColor || customParts.pants?.secondaryColor || accentColors[torsoId] || accentColors[pantsId] || '#5ADCEB');
    const accessoryPaint = color(customParts.accessory?.color || '#5ADCEB');
    const accessoryAccent = color(customParts.accessory?.secondaryColor || '#25213A');
    const skinShadow = [.65,.40,.29,1];
    const dark = [.055,.065,.09,1];
    const white = [.98,.98,1,1];
    const longSleeves = torsoStyle === 'hoodie' || torsoStyle === 'bomber';

    const rotate = (x,z) => [
      x * Math.cos(yaw) + z * Math.sin(yaw),
      -x * Math.sin(yaw) + z * Math.cos(yaw)
    ];
    const rotateAroundX = (point,pivot,angle) => {
      const dy = point[1]-pivot[1], dz = point[2]-pivot[2];
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      return [point[0],pivot[1]+dy*cosine-dz*sine,pivot[2]+dy*sine+dz*cosine];
    };
    const torsoPivot = [0,.245,0];
    const headPivot = [0,.785,.005];
    const torsoPoint = offset => rotateAroundX(offset,torsoPivot,bodyPitch);
    const headPoint = offset => torsoPoint(rotateAroundX(offset,headPivot,headTilt));
    const worldPosition = offset => {
      const [x,z] = rotate(offset[0],offset[2]);
      return [p[0] + x,p[1] + offset[1] + bodyBob,p[2] + z];
    };
    const drawPart = (mesh,offset,size,paint,rotationX=0,rotationZ=0,rotationY=0,material=null) => {
      const pos = worldPosition(offset);
      const surfaceMaterial = material || (paint === skin || paint === skinShadow ? 'skin'
        : paint === hair ? 'hair' : paint === shirt || paint === pants ? 'fabric' : 'plastic');
      this.draw(mesh,vp,this.modelFor(pos,[rotationX,yaw+rotationY,rotationZ],size),paint,surfaceMaterial);
    };
    const part = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      drawPart(this.avatarBeveledPart || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ,0,material);
    // Always use the shared UV sphere. There is deliberately no cuboid fallback for the head.
    const spherePart = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      drawPart(this.avatarSphere || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ,0,material);
    const spike = (offset,size,paint,rotationX=0,rotationZ=0) =>
      drawPart(this.avatarHairSpike || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ);
    const torsoPart = (mesh,offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      drawPart(mesh,torsoPoint(offset),size,paint,bodyPitch+rotationX,rotationZ,0,material);
    const torsoBlockPart = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      torsoPart(this.avatarBeveledPart || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ,material);
    const torsoSpherePart = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      torsoPart(this.avatarSphere || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ,material);
    const headPart = (offset,size,paint,rotationX=0,rotationZ=0) =>
      drawPart(this.avatarHead || this.avatarSphere,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ);
    const headSpherePart = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      drawPart(this.avatarSphere || this.avatarPart || this.cube,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ,0,material);
    const drawHeadMesh = (mesh,offset,size,paint,rotationX=0,rotationZ=0,rotationY=0,material=null) =>
      drawPart(mesh,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ,rotationY,material);
    const headBlockPart = (offset,size,paint,rotationX=0,rotationZ=0,material=null) =>
      drawHeadMesh(this.avatarBeveledPart || this.avatarPart || this.cube,offset,size,paint,rotationX,rotationZ,0,material);
    const headHairCap = (offset,size,paint) =>
      drawPart(this.avatarHairCap || this.avatarPart || this.cube,headPoint(offset),size,paint,bodyPitch+headTilt);
    const headSpike = (offset,size,paint,rotationX=0,rotationZ=0) =>
      drawPart(this.avatarHairSpike || this.avatarPart || this.cube,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ);
    const headHairLock = (offset,size,rotationZ=0) =>
      drawPart(this.avatarHairLock || this.avatarSphere || this.avatarPart || this.cube,headPoint(offset),size,hair,bodyPitch+headTilt,rotationZ);
    const segmentBetween = (start,end,width,depth,paint,material='fabric') => {
      const startWorld = worldPosition(start), endWorld = worldPosition(end);
      const delta = [endWorld[0]-startWorld[0],endWorld[1]-startWorld[1],endWorld[2]-startWorld[2]];
      const length = Math.hypot(...delta);
      if (length < .0001) return end;
      const axisY = delta.map(value=>value/length);
      const reference = Math.abs(axisY[1]) > .94 ? [0,0,1] : [0,1,0];
      let axisX = [
        reference[1]*axisY[2]-reference[2]*axisY[1],
        reference[2]*axisY[0]-reference[0]*axisY[2],
        reference[0]*axisY[1]-reference[1]*axisY[0]
      ];
      const axisXLength = Math.hypot(...axisX) || 1;
      axisX = axisX.map(value=>value/axisXLength);
      const axisZ = [
        axisX[1]*axisY[2]-axisX[2]*axisY[1],
        axisX[2]*axisY[0]-axisX[0]*axisY[2],
        axisX[0]*axisY[1]-axisX[1]*axisY[0]
      ];
      const model = identity(mat4());
      model[0]=axisX[0]*width; model[1]=axisX[1]*width; model[2]=axisX[2]*width;
      model[4]=axisY[0]*length; model[5]=axisY[1]*length; model[6]=axisY[2]*length;
      model[8]=axisZ[0]*depth; model[9]=axisZ[1]*depth; model[10]=axisZ[2]*depth;
      model[12]=(startWorld[0]+endWorld[0])*.5;
      model[13]=(startWorld[1]+endWorld[1])*.5;
      model[14]=(startWorld[2]+endWorld[2])*.5;
      const surfaceMaterial = material || (paint===skin || paint===skinShadow ? 'skin' : paint===hair ? 'hair' : 'fabric');
      this.draw(this.avatarCapsule || this.avatarBeveledPart || this.cube,vp,model,paint,surfaceMaterial);
      return end;
    };
    const armPoint = (origin,length,raise,swing,side) => [
      origin[0] + side*Math.sin(raise)*length,
      origin[1] - Math.cos(raise)*Math.cos(swing)*length,
      origin[2] + Math.cos(raise)*Math.sin(swing)*length
    ];
    const segment = (anchor,length,angle,width,depth,paint) => {
      const end = [
        anchor[0],
        anchor[1] - Math.cos(angle) * length,
        anchor[2] + Math.sin(angle) * length
      ];
      const center = [
        (anchor[0] + end[0]) * .5,
        (anchor[1] + end[1]) * .5,
        (anchor[2] + end[2]) * .5
      ];
      drawPart(this.avatarCapsule || this.avatarBeveledPart || this.cube,center,[width,length,depth],paint,-angle);
      return end;
    };

    // Continuous tapered profiles replace the stacked blocks without changing
    // the familiar R15 joints, movement anchors or gameplay proportions.
    torsoSpherePart([0,.535,0],[.145,.17,.135],skin,0,0,'skin');
    headPart([0,.785,.005],[.50,.50,.45],skin);
    for (const side of [-1,1]) {
      headSpherePart([side*.235,.785,.006],[.067,.105,.070],skin,0,0,'skin');
      headSpherePart([side*.248,.785,.052],[.020,.060,.015],skinShadow,0,0,'skin');
    }
    const landingSquash = Math.max(0,Math.min(1,motion.landing));
    drawPart(this.avatarPelvis || this.avatarSphere,[0,-.13,0],[.55,.30*(1-landingSquash*.055),.34*(1+landingSquash*.015)],pants,0,0,0,'fabric');
    drawPart(this.avatarTorso || this.avatarBeveledPart,[0,.245,0],[.60,.64*(1-landingSquash*.045),.36*(1+landingSquash*.018)],shirt,bodyPitch,0,0,'fabric');

    // Shoulder pivots sit on the sloped shoulder seam of the reshaped torso.
    // Arm lift uses an outward/upward shoulder arc; the forearm follows its own
    // elbow angle, so jump and flight poses no longer swing both arms through the chest.
    for (const side of [-1,1]) {
      const sidePhase = side === -1 ? 0 : Math.PI;
      const swing = Math.sin(phase + sidePhase);
      const idle = Math.sin(motion.time*1.1 + (side===-1?0:Math.PI)) * .025 * (1-walk) * (1-air);
      const armSwing = -swing*.40*walk + idle;
      const liftTarget = flying ? 1.52 : 2.62 + Math.max(0,Math.min(8,motion.verticalSpeed))*.014;
      const armRaise = air*liftTarget + motion.landing*.035;
      const elbowBend = Math.min(.62,.10 + walk*.10 + air*.28 + motion.landing*.12);
      const forearmRaise = Math.min(Math.PI-.07,armRaise + elbowBend*.78);
      const forearmSwing = armSwing*.60;
      const shoulderLocal = [side*.285,.405,0];
      const elbowLocal = armPoint(shoulderLocal,.285,armRaise,armSwing,side);
      const wristLocal = armPoint(elbowLocal,.255,forearmRaise,forearmSwing,side);
      const shoulder = torsoPoint(shoulderLocal);
      const elbow = torsoPoint(elbowLocal);
      const wrist = torsoPoint(wristLocal);

      torsoSpherePart(shoulderLocal,[.15,.16,.15],shirt,0,0,'fabric');
      segmentBetween(shoulder,elbow,.155,.16,shirt,'fabric');
      spherePart(elbow,[.128,.128,.132],longSleeves?shirt:skin,0,0,longSleeves?'fabric':'skin');
      segmentBetween(elbow,wrist,.138,.145,longSleeves?shirt:skin,longSleeves?'fabric':'skin');

      const palmTipLocal = armPoint(wristLocal,.070,forearmRaise,forearmSwing,side);
      const palmCenterLocal = [(wristLocal[0]+palmTipLocal[0])*.5,
        (wristLocal[1]+palmTipLocal[1])*.5,(wristLocal[2]+palmTipLocal[2])*.5];
      const palmCenter = torsoPoint(palmCenterLocal);
      const palmTip = torsoPoint(palmTipLocal);
      if (longSleeves) {
        const cuffCenter = [(wrist[0]+palmTip[0])*.5,(wrist[1]+palmTip[1])*.5,(wrist[2]+palmTip[2])*.5];
        spherePart(cuffCenter,[.148,.045,.15],accent,0,0,'fabric');
      }
      spherePart(palmCenter,[.105,.105,.092],skin,0,0,'skin');
      const thumbLocal = [
        palmTipLocal[0]+side*.047,
        palmTipLocal[1]-.006,
        palmTipLocal[2]+.012
      ];
      const thumbEndLocal = [
        thumbLocal[0]+side*.035,
        thumbLocal[1]-.018,
        thumbLocal[2]+.045
      ];
      segmentBetween(torsoPoint(thumbLocal),torsoPoint(thumbEndLocal),.035,.035,skin,'skin');
      for (const [fingerOffset,fingerLength] of [[-.037,.055],[-.012,.067],[.013,.064],[.037,.050]]) {
        const fingerStartLocal=[palmTipLocal[0]+fingerOffset,palmTipLocal[1],palmTipLocal[2]+.006];
        const fingerEndLocal=armPoint(fingerStartLocal,fingerLength,forearmRaise,forearmSwing,side);
        segmentBetween(torsoPoint(fingerStartLocal),torsoPoint(fingerEndLocal),.021,.021,skin,'skin');
      }
    }

    // R15 legs have clear knee joints and short, square feet.
    for (const side of [-1,1]) {
      const hip = [side*.135,-.145,0];
      const sidePhase = side === -1 ? 0 : Math.PI;
      const swing = Math.sin(phase + sidePhase);
      const walkAngle = swing * .46 * walk;
      const jumpAngle = side === -1 ? .17 : -.20;
      const upperAngle = walkAngle * (1-air) + jumpAngle * air;
      const kneeBend = Math.max(0,Math.sin(phase+sidePhase+.7))*.32*walk + (flying?.20:.40)*air;
      const knee = segment(hip,.335,upperAngle,.225,.235,pants);
      spherePart(knee,[.185,.13,.19],pants,-upperAngle+kneeBend,0,'fabric');
      const lowerAngle = upperAngle-kneeBend;
      const ankle = segment(knee,.315,lowerAngle,.205,.215,pants);
      spherePart([ankle[0],ankle[1]-.045,ankle[2]+.055],[.235,.115,.31],dark,-lowerAngle*.35,0,'smoothplastic');
      part([ankle[0],ankle[1]-.105,ankle[2]+.055],[.235,.032,.30],[.16,.18,.24,1],-lowerAngle*.35);
      // A rounded toe cap, tongue and restrained lace details finish each shoe.
      spherePart([ankle[0],ankle[1]-.018,ankle[2]+.155],[.155,.055,.105],[.28,.32,.42,1],-lowerAngle*.25,0,'smoothplastic');
      part([ankle[0],ankle[1]+.018,ankle[2]+.105],[.088,.022,.075],[.72,.76,.84,1],-lowerAngle*.25);
      part([ankle[0],ankle[1]+.031,ankle[2]+.118],[.070,.008,.018],[.88,.89,.94,1],-lowerAngle*.25);
    }

    // Shirt details share the torso pivot, so the collar, seams and badge move
    // exactly with the fabric instead of hovering while the chest leans.
    if (torsoStyle === 'hoodie') {
      torsoBlockPart([0,.12,.171],[.28,.085,.025],accent);
      torsoBlockPart([-.045,.315,.174],[.018,.14,.018],accent);
      torsoBlockPart([.045,.315,.174],[.018,.14,.018],accent);
      torsoBlockPart([0,.43,.17],[.24,.055,.025],shirt);
    } else if (torsoStyle === 'bomber') {
      torsoBlockPart([0,.305,.178],[.018,.32,.022],accent);
      torsoBlockPart([-.20,.39,.16],[.055,.065,.025],accent);
      torsoBlockPart([.20,.39,.16],[.055,.065,.025],accent);
      torsoBlockPart([0,.12,.17],[.29,.025,.02],accent);
    } else {
      torsoBlockPart([-.19,.34,.173],[.055,.065,.018],accent);
      torsoBlockPart([-.19,.34,.185],[.02,.04,.01],dark);
    }
    torsoBlockPart([0,.485,.164],[.205,.034,.027],accent);
    torsoBlockPart([-.224,.443,.139],[.095,.012,.018],accent);
    torsoBlockPart([.224,.443,.139],[.095,.012,.018],accent);

    if (pantsStyle === 'cargo') {
      part([-.155,-.34,.126],[.09,.12,.022],accent);
      part([.155,-.34,.126],[.09,.12,.022],accent);
      part([-.155,-.34,.14],[.065,.02,.012],dark);
      part([.155,-.34,.14],[.065,.02,.012],dark);
    } else if (pantsStyle === 'track') {
      part([-.18,-.34,.13],[.022,.35,.018],accent);
      part([.18,-.34,.13],[.022,.35,.018],accent);
    }

    // Hairline follows the forehead and temples; broad swept locks create a proper fringe.
    const hairSphere = (offset,size,rotationZ=0) =>
      headSpherePart(offset,size,hair,0,rotationZ,'hair');
    const hairSpike = (offset,size,rotationX=0,rotationZ=0) =>
      headSpike(offset,size,hair,rotationX,rotationZ);
    const hairCap = (offset,size,paint) => headHairCap(offset,size,paint);
    const hairLock = (offset,size,rotationZ=0) => headHairLock(offset,size,rotationZ);
    hairCap([0,1.015,-.012],[.515,.30,.49],hair);

      if (hairStyle === 'swept') {
      // A single thick diagonal fringe, with a second lock layered over its tip.
      hairLock([-.035,.925,.285],[.43,.245,.12],-.20);
      hairLock([.105,.895,.300],[.24,.19,.105],.22);
      hairSphere([-.205,.925,.025],[.085,.17,.12],-.12);
    } else if (hairStyle === 'spiky') {
      hairSphere([0,.985,.282],[.33,.10,.12]);
      hairSpike([-.145,1.145,-.025],[.13,.235,.13],-.08,-.28);
      hairSpike([-.035,1.17,-.02],[.13,.27,.13],-.05,-.08);
      hairSpike([.075,1.16,-.02],[.13,.25,.13],.03,.10);
      hairSpike([.17,1.13,-.025],[.12,.205,.12],.08,.26);
    } else if (hairStyle === 'curly') {
      // Curls cluster on the crown and wrap forward as one continuous hairstyle.
      for (const curl of [
        [-.205,1.12,-.02],[-.145,1.17,-.015],[-.055,1.185,-.02],
        [.055,1.185,-.02],[.145,1.17,-.015],[.205,1.12,-.02],
        [-.19,1.12,.205],[.19,1.12,.205]
      ]) hairSphere(curl,[.135,.145,.14]);
      hairSphere([0,1.095,.285],[.245,.12,.14]);
    } else {
      // Short textured bangs: wide overlapping locks, not bead-like side pieces.
      hairLock([-.085,.935,.235],[.35,.235,.14],-.15);
      hairLock([.105,.925,.240],[.29,.215,.14],.16);
      hairLock([.015,.965,.232],[.20,.16,.13],.02);
    }

    // Facial details follow the sculpted jaw and cheek profile, not a perfect sphere.
    // Smaller eyes, shaped brows and one continuous mouth line avoid the toy-mask look.
    const faceZ = (x,y,lift=.004) => {
      const localY = Math.max(-.49,Math.min(.49,(y-.785)/.50));
      let lower = HUMAN_HEAD_PROFILE[0], upper = HUMAN_HEAD_PROFILE[HUMAN_HEAD_PROFILE.length-1];
      for (let index=0; index<HUMAN_HEAD_PROFILE.length-1; index++) {
        if (localY >= HUMAN_HEAD_PROFILE[index][0] && localY <= HUMAN_HEAD_PROFILE[index+1][0]) {
          lower = HUMAN_HEAD_PROFILE[index]; upper = HUMAN_HEAD_PROFILE[index+1]; break;
        }
      }
      const amount = (localY-lower[0]) / (upper[0]-lower[0] || 1);
      const rx = lower[1] + (upper[1]-lower[1]) * amount;
      const rz = lower[2] + (upper[2]-lower[2]) * amount;
      const localX = x / .50;
      const sideRatio = localX / Math.max(.025,rx);
      const surface = rz * Math.sqrt(Math.max(.015,1-sideRatio*sideRatio)) * .45;
      return .005 + surface + lift;
    };
    const eyeY = .812;
    const blinkAmount = Math.pow(Math.max(0,Math.cos(motion.time * .69 + .7)),28);
    const eyeOpen = Math.max(.12,1-blinkAmount*.94);
    const eyeWhite = [.965,.972,.985,1];
    const irisColor = [.28,.19,.145,1];
    const eyeHighlight = [1,1,1,1];
    const drawEye = eyeX => {
      headSpherePart([eyeX,eyeY,faceZ(eyeX,eyeY,.006)],[.046,.034*eyeOpen,.014],eyeWhite);
      headSpherePart([eyeX-.003,eyeY,faceZ(eyeX,eyeY,.022)],[.019,.024*eyeOpen,.009],irisColor);
      headSpherePart([eyeX-.006,eyeY,faceZ(eyeX,eyeY,.032)],[.009,.016*eyeOpen,.006],dark);
      headSpherePart([eyeX-.011,eyeY+.010,faceZ(eyeX-.011,eyeY+.010,.039)],[.005,.006,.003],eyeHighlight);
      drawHeadMesh(this.avatarBrowCurve || this.avatarSmileCurve || this.avatarSphere,
        [eyeX,.868,faceZ(eyeX,.868,.007)],[.087,.026,.010],hair,0,0,0,'hair');
    };
    if (faceStyle === 'cool') {
      for (const eyeX of [-.102,.102]) {
        headSpherePart([eyeX,.813,faceZ(eyeX,.813,.012)],[.086,.052,.018],dark);
        headSpherePart([eyeX,.813,faceZ(eyeX,.813,.024)],[.068,.036,.009],accessoryAccent);
      }
      headBlockPart([0,.813,faceZ(0,.813,.020)],[.045,.014,.012],dark);
    } else if (faceStyle === 'sleepy') {
      for (const eyeX of [-.102,.102]) {
        headSpherePart([eyeX,.812,faceZ(eyeX,.812,.010)],[.050,.018,.012],dark);
        drawHeadMesh(this.avatarBrowCurve || this.avatarSmileCurve,[eyeX,.867,faceZ(eyeX,.867,.008)],
          [.084,.020,.008],hair,0,0,0,'hair');
      }
    } else if (faceStyle === 'wink') {
      drawEye(-.102);
      drawHeadMesh(this.avatarSmileCurve || this.avatarBrowCurve,[.102,.812,faceZ(.102,.812,.010)],
        [.085,.025,.009],dark,0,0,0,'hair');
      drawHeadMesh(this.avatarBrowCurve || this.avatarSmileCurve,[.102,.868,faceZ(.102,.868,.008)],
        [.087,.026,.010],hair,0,0,0,'hair');
    } else {
      drawEye(-.102);
      drawEye(.102);
    }
    // A soft nose bridge and tip add depth without an exaggerated cartoon button nose.
    headSpherePart([0,.754,faceZ(0,.754,.010)],[.025,.046,.022],skin,0,0,'skin');
    headSpherePart([0,.733,faceZ(0,.733,.014)],[.030,.020,.020],skin,0,0,'skin');
    drawHeadMesh(this.avatarSmileCurve || this.avatarBrowCurve || this.avatarSphere,
      [0,.689,faceZ(0,.689,.008)],[.14,.058,.014],dark,0,0,0,'hair');

    // Accessories are mounted above the fitted hair rather than through the skull.
    if (accessoryStyle === 'headband') {
      headBlockPart([0,1.075,-.01],[.535,.035,.49],accessoryPaint);
      headBlockPart([0,1.075,.235],[.535,.035,.018],accessoryAccent);
    } else if (accessoryStyle === 'cap') {
      headHairCap([0,1.055,-.012],[.575,.34,.545],accessoryPaint);
      headBlockPart([0,1.005,.265],[.49,.035,.20],accessoryAccent);
      headBlockPart([0,.990,.275],[.28,.014,.06],accessoryPaint);
    } else if (accessoryStyle === 'headphones') {
      headBlockPart([-.255,.78,0],[.062,.22,.23],dark);
      headBlockPart([.255,.78,0],[.062,.22,.23],dark);
      headSpherePart([-.265,.78,.014],[.072,.14,.17],accessoryPaint);
      headSpherePart([.265,.78,.014],[.072,.14,.17],accessoryPaint);
      headBlockPart([0,1.025,-.012],[.39,.035,.15],accessoryAccent);
    } else if (accessoryStyle === 'halo') {
      // One continuous horizontal ring floating above every hairstyle.
      // No crossbars, spokes, or angular extensions.
      drawHeadMesh(
        this.avatarHaloRing || this.avatarSphere || this.avatarPart || this.cube,
        [0,1.375,0],
        [.68,.45,.60],
        accessoryPaint
      );
    }

    // Creator-made geometry is additive: it sits on top of the standard R15
    // head, hair, clothes and accessories. A single added shape must never
    // remove the character's normal face or body styling.
    const drawCustomGeometry = (category, anchor, attachment='root') => {
      const pieces = geometryFor(category);
      if (!Array.isArray(pieces)) return;
      const meshes = {
        box:this.avatarPart || this.cube,
        sphere:this.avatarSphere || this.cube,
        cylinder:this.cylinder || this.cube,
        wedge:this.wedge || this.cube
      };
      for (const piece of pieces.slice(0,24)) {
        if (!piece || !meshes[piece.type]
          || !Array.isArray(piece.position) || piece.position.length !== 3
          || !Array.isArray(piece.rotation) || piece.rotation.length !== 3
          || !Array.isArray(piece.scale) || piece.scale.length !== 3) continue;
        const position = piece.position.map(Number);
        const rotation = piece.rotation.map((value) => Number(value) * Math.PI / 180);
        const dimensions = piece.scale.map((value) => Number(value));
        if (![...position,...rotation,...dimensions].every(Number.isFinite)
          || dimensions.some((value) => value < .025 || value > .75)) continue;
        const offset = [
          anchor[0] + position[0],
          anchor[1] + position[1],
          anchor[2] + position[2]
        ];
        const attachedOffset = attachment === 'head' ? headPoint(offset)
          : attachment === 'torso' ? torsoPoint(offset) : offset;
        const parentPitch = attachment === 'head' ? bodyPitch+headTilt
          : attachment === 'torso' ? bodyPitch : 0;
        drawPart(meshes[piece.type],attachedOffset,dimensions,color(piece.color),rotation[0]+parentPitch,rotation[2],rotation[1],piece.material || 'plastic');
      }
    };
    drawCustomGeometry('face',[0,.785,.252],'head');
    drawCustomGeometry('hair',[0,1.005,0],'head');
    drawCustomGeometry('torso',[0,.20,.16],'torso');
    drawCustomGeometry('pants',[0,-.34,.12]);
    drawCustomGeometry('accessory',[0,1.10,0],'head');

  }
}