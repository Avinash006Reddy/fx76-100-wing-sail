/**
 * Gerstner Ocean Shaders for Wortmann FX 76-100 Wing Sail Simulator
 * - Vertex: 8 layered multi-directional Gerstner waves with exact analytical
 *   tangents, bitangents, surface normals, and Jacobian crest folding.
 * - Fragment: Procedural FBM micro-ripples, Schlick Fresnel, Subsurface Scattering,
 *   GGX specular sun glints, Jacobian+FBM crest foam, and horizon-matched fog.
 */

export const oceanVertexShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uShipSpeed;
  uniform float uWindSpeed;
  uniform float uWindDir;
  uniform float uWaveHeight;
  uniform float uChoppiness;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vBitangent;
  varying float vWaveHeight;
  varying float vJacobian;

  const float PI = 3.14159265359;
  const float G = 9.81;

  vec3 gerstnerWave(
    vec2 dir,
    float steep,
    float wavelen,
    float ampScale,
    vec2 p,
    inout vec3 tangent,
    inout vec3 binormal,
    inout float jxx,
    inout float jzz,
    inout float jxz
  ) {
    float k = 2.0 * PI / wavelen;
    float c = sqrt(G / k);
    vec2 d = normalize(dir);
    float f = k * (dot(d, p) - c * uTime);
    float a = (steep / k) * ampScale;
    float q = clamp(steep * ampScale, 0.0, 0.92);

    float cosF = cos(f);
    float sinF = sin(f);

    tangent += vec3(
      -d.x * d.x * (q * sinF),
      d.x * (q * cosF),
      -d.x * d.y * (q * sinF)
    );

    binormal += vec3(
      -d.x * d.y * (q * sinF),
      d.y * (q * cosF),
      -d.y * d.y * (q * sinF)
    );

    jxx -= d.x * d.x * q * sinF;
    jzz -= d.y * d.y * q * sinF;
    jxz -= d.x * d.y * q * sinF;

    return vec3(
      d.x * (a * cosF),
      a * sinF,
      d.y * (a * cosF)
    );
  }

  vec2 rotateDir(vec2 v, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
  }

  void main() {
    vec4 worldBase = modelMatrix * vec4(position, 1.0);
    // Scroll wave phase coordinate along +Z as the ship sails forward (-Z)
    vec2 p = worldBase.xz - vec2(0.0, uTime * uShipSpeed * 0.45);

    float windFactor = clamp(0.32 + uWindSpeed * 0.055, 0.30, 1.6);
    float ampGlobal = uWaveHeight * windFactor;
    float chopGlobal = uChoppiness * clamp(0.45 + uWindSpeed * 0.04, 0.45, 1.3);

    vec2 windVec = vec2(sin(uWindDir), -cos(uWindDir));

    vec3 gridPoint = worldBase.xyz;
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);
    float jxx = 1.0;
    float jzz = 1.0;
    float jxz = 0.0;

    gridPoint += gerstnerWave(rotateDir(windVec,  0.00), 0.14 * chopGlobal, 84.0, ampGlobal,        p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec,  0.24), 0.13 * chopGlobal, 52.0, ampGlobal * 0.92, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec, -0.31), 0.12 * chopGlobal, 35.0, ampGlobal * 0.84, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec,  0.52), 0.11 * chopGlobal, 23.0, ampGlobal * 0.72, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec, -0.62), 0.10 * chopGlobal, 15.0, ampGlobal * 0.62, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec,  0.85), 0.09 * chopGlobal, 10.0, ampGlobal * 0.50, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec, -1.05), 0.08 * chopGlobal,  6.5, ampGlobal * 0.42, p, tangent, binormal, jxx, jzz, jxz);
    gridPoint += gerstnerWave(rotateDir(windVec,  0.14), 0.07 * chopGlobal,  4.0, ampGlobal * 0.36, p, tangent, binormal, jxx, jzz, jxz);

    float dist = length(gridPoint.xz - cameraPosition.xz);
    float horizonFade = 1.0 - smoothstep(350.0, 850.0, dist);
    gridPoint.y *= horizonFade;

    vec3 normal = normalize(cross(binormal, tangent));
    normal = normalize(mix(vec3(0.0, 1.0, 0.0), normal, horizonFade));

    vWorldPos = gridPoint;
    vNormal = normal;
    vTangent = normalize(tangent);
    vBitangent = normalize(binormal);
    vWaveHeight = gridPoint.y;
    vJacobian = jxx * jzz - jxz * jxz;

    gl_Position = projectionMatrix * viewMatrix * vec4(gridPoint, 1.0);
  }
`;

export const oceanFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uShipSpeed;
  uniform float uWindSpeed;
  uniform float uWindDir;
  uniform float uFoamIntensity;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenithColor;
  uniform vec3 uSkyHorizonColor;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vTangent;
  varying vec3 vBitangent;
  varying float vWaveHeight;
  varying float vJacobian;

  const float PI = 3.14159265359;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * valueNoise(p);
      p = rot * p * 2.05;
      a *= 0.5;
    }
    return v;
  }

  vec3 computeMicroRippleNormal(vec2 worldXZ, float dist) {
    vec2 windDir = vec2(sin(uWindDir), -cos(uWindDir));
    float windTurbulence = clamp(0.35 + uWindSpeed * 0.06, 0.3, 1.6);

    vec2 uv1 = worldXZ * 0.45 - windDir * uTime * 0.65;
    vec2 uv2 = worldXZ * 1.2 + vec2(-windDir.y, windDir.x) * uTime * 0.42;

    float eps = 0.08;
    float h0 = fbm(uv1) * 0.65 + fbm(uv2) * 0.35;
    float hx = fbm(uv1 + vec2(eps, 0.0)) * 0.65 + fbm(uv2 + vec2(eps, 0.0)) * 0.35;
    float hz = fbm(uv1 + vec2(0.0, eps)) * 0.65 + fbm(uv2 + vec2(0.0, eps)) * 0.35;

    float detailFade = 1.0 - smoothstep(35.0, 260.0, dist);
    float strength = 0.24 * windTurbulence * detailFade;

    vec3 tNormal = normalize(vec3((h0 - hx) * strength / eps, 1.0, (h0 - hz) * strength / eps));
    return normalize(
      vTangent * tNormal.x +
      vNormal * tNormal.y +
      vBitangent * tNormal.z
    );
  }

  vec3 sampleSkyReflection(vec3 reflDir) {
    float y = clamp(reflDir.y, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizonColor, uSkyZenithColor, pow(y, 0.52));

    float sunDot = max(dot(reflDir, uSunDir), 0.0);
    sky += uSunColor * pow(sunDot, 12.0) * 0.25;
    sky += uSunColor * pow(sunDot, 220.0) * 0.95;
    return sky;
  }

  float ggxSpecular(vec3 N, vec3 V, vec3 L, float roughness) {
    vec3 H = normalize(V + L);
    float NdotH = max(dot(N, H), 0.0);
    float NdotL = max(dot(N, L), 0.0);
    float NdotV = max(dot(N, V), 0.001);

    float a = roughness * roughness;
    float a2 = a * a;
    float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * denom * denom + 1e-5);

    float k = (roughness + 1.0);
    k = (k * k) / 8.0;
    float G1V = NdotV / (NdotV * (1.0 - k) + k);
    float G1L = NdotL / (NdotL * (1.0 - k) + k);

    return (D * G1V * G1L) / (4.0 * NdotV * max(NdotL, 0.001) + 1e-4);
  }

  void main() {
    vec3 toFrag = vWorldPos - cameraPosition;
    float dist = length(toFrag);
    vec3 V = -toFrag / max(dist, 0.0001);

    vec2 scrolledXZ = vWorldPos.xz - vec2(0.0, uTime * uShipSpeed * 0.45);
    vec3 N = computeMicroRippleNormal(scrolledXZ, dist);

    float NdotV = max(dot(N, V), 0.0);
    float fresnel = 0.06 + 0.94 * pow(1.0 - NdotV, 4.5);

    vec3 reflDir = reflect(-V, N);
    reflDir.y = abs(reflDir.y);
    vec3 skyRefl = sampleSkyReflection(reflDir);

    float sunHeight = clamp(uSunDir.y * 2.2 + 0.35, 0.25, 1.0);
    vec3 deepCol = uDeepColor * sunHeight;

    // Combine wave-crest height + slope sunlit scattering so top-down view shows rich ocean relief
    float crestMask = smoothstep(-0.45, 1.25, vWaveHeight);
    float backLight = pow(max(dot(V, -uSunDir + N * 0.5), 0.0), 2.5);
    float slopeLight = max(dot(N, uSunDir), 0.0);
    float sssFactor = clamp(crestMask * (0.38 + backLight * 0.85) + slopeLight * 0.25, 0.0, 1.0);
    vec3 waterBody = mix(deepCol, uShallowColor * sunHeight, sssFactor * 0.78);

    float wrapDiff = max(dot(N, uSunDir) * 0.5 + 0.5, 0.0);
    waterBody += uShallowColor * wrapDiff * 0.22 * sunHeight;

    vec3 color = mix(waterBody, skyRefl, clamp(fresnel, 0.0, 0.95));

    float ggxTight = ggxSpecular(N, V, uSunDir, 0.065);
    float ggxBroad = ggxSpecular(N, V, uSunDir, 0.26);
    float sunVis = smoothstep(-0.04, 0.12, uSunDir.y);
    color += uSunColor * (ggxTight * 0.65 + ggxBroad * 0.18) * sunVis;

    float foldFactor = clamp(1.0 - vJacobian, 0.0, 1.5);
    float heightFactor = smoothstep(0.35, 1.8, vWaveHeight);
    float foamNoise = fbm(scrolledXZ * 0.55 + vec2(uTime * 0.15, -uTime * 0.12));
    float foamDetail = fbm(scrolledXZ * 2.1 - vec2(uTime * 0.22, uTime * 0.18));

    float foamRaw = (foldFactor * 0.65 + heightFactor * 0.55) * (0.55 + 0.65 * foamNoise);
    float foamMask = smoothstep(0.50, 0.90, foamRaw * uFoamIntensity) * smoothstep(0.25, 0.72, foamDetail);
    foamMask *= (1.0 - smoothstep(120.0, 420.0, dist));

    vec3 foamColor = mix(vec3(0.75, 0.85, 0.92), vec3(0.97, 0.99, 1.0), sunHeight);
    color = mix(color, foamColor, clamp(foamMask, 0.0, 0.92));

    float fogFactor = 1.0 - exp(-pow(dist * 0.0018, 2.0));
    color = mix(color, uSkyHorizonColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, 1.0);
  }
`;
