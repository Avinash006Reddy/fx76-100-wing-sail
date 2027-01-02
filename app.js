(() => {
  "use strict";

  const AIR_DENSITY = 1.225; // kg/m^3 (matches FX76-100.xlsx Power Potential)
  const KINEMATIC_VISCOSITY = 1.4607e-5; // m^2/s at sea-level standard air

  const state = {
    speed: 10.0,
    aoa: 9.0,
    awa: 90,
    chord: 1.0,
    span: 10.0,
    shipSpeed: 6.0,
    autoTack: true,
    draggingWind: false,
    cfd: [],
    gis: [],
    coords: [],
    speedGrid: new Map(),
    speeds: [],
    particles: []
  };

  // ---------- CSV Parsing & Dataset Loading ----------
  function parseCSV(text) {
    const lines = text.trim().split(/\r?\n/);
    const headers = lines[0].split(",").map(h => h.trim());
    return lines.slice(1).filter(Boolean).map(line => {
      const vals = line.split(",");
      const row = {};
      headers.forEach((h, i) => { row[h] = Number(vals[i]); });
      return row;
    });
  }

  async function loadDatasets() {
    const embedded = window.FX76_EMBEDDED_DATA;
    let cfd = embedded ? embedded.cfd : [];
    let gis = embedded ? embedded.gis : [];
    let coords = embedded ? embedded.coords : [];

    if (location.protocol !== "file:") {
      try {
        const [r1, r2, r3] = await Promise.all([
          fetch("fx76_100_cfd_data.csv"),
          fetch("fx76_100_grid_independence.csv"),
          fetch("fx76_100_coords.csv")
        ]);
        if (r1.ok && r2.ok && r3.ok) {
          cfd = parseCSV(await r1.text()).map(r => ({
            s: r.speed_ms, a: r.aoa_deg, cl: r.cl, cd: r.cd, ld: r.l_d
          }));
          gis = parseCSV(await r2.text()).map(r => ({
            cells: r.cells_k, a: r.aoa_deg, cl: r.cl, cd: r.cd, ld: r.l_d
          }));
          coords = parseCSV(await r3.text()).map(r => [r.x_c, r.y_c]);
        }
      } catch (_) {
        // Fallback to embedded dataset silently
      }
    }

    state.cfd = cfd;
    state.gis = gis;
    state.coords = coords;

    state.speedGrid.clear();
    for (const row of cfd) {
      if (!state.speedGrid.has(row.s)) state.speedGrid.set(row.s, []);
      state.speedGrid.get(row.s).push(row);
    }
    state.speeds = [...state.speedGrid.keys()].sort((a, b) => a - b);
    for (const arr of state.speedGrid.values()) arr.sort((a, b) => a.a - b.a);
  }

  // ---------- Direct CFD Bilinear Interpolation ----------
  function interp1DAtSpeed(speed, aoa) {
    const arr = state.speedGrid.get(speed);
    const clamped = Math.max(0, Math.min(15, aoa));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(15, i0 + 1);
    const t = clamped - i0;
    const p0 = arr[i0];
    const p1 = arr[i1];
    const cl = p0.cl + t * (p1.cl - p0.cl);
    const cd = p0.cd + t * (p1.cd - p0.cd);
    return { cl, cd, ld: cd > 0 ? cl / cd : 0 };
  }

  function interpCFD(speed, aoa) {
    const sClamped = Math.max(6, Math.min(15, speed));
    const s0 = Math.floor(sClamped);
    const s1 = Math.min(15, s0 + 1);
    const ts = sClamped - s0;
    const r0 = interp1DAtSpeed(s0, aoa);
    const r1 = interp1DAtSpeed(s1, aoa);
    const cl = r0.cl + ts * (r1.cl - r0.cl);
    const cd = r0.cd + ts * (r1.cd - r0.cd);
    return { cl, cd, ld: cd > 0 ? cl / cd : 0 };
  }

  /**
   * Computes aerodynamic & WASP propulsion values directly from CFD CL/CD.
   * Matches FX76-100.xlsx Performance Coefficients & Power Potential formulas.
   */
  function computeAero(speed, aoa, awaDeg, chord, span, shipSpeed, autoTack) {
    const { cl, cd, ld } = interpCFD(speed, aoa);

    const normAwa = ((awaDeg % 360) + 360) % 360;
    const isPortWind = normAwa > 180;
    const tack = (autoTack && isPortWind) ? -1 : 1;
    const betaEffDeg = (autoTack && isPortWind) ? (360 - normAwa) : normAwa;
    const betaRad = (betaEffDeg * Math.PI) / 180;

    const ct = cl * Math.sin(betaRad) - cd * Math.cos(betaRad);
    const csRaw = cl * Math.cos(betaRad) + cd * Math.sin(betaRad);
    const cs = (autoTack && isPortWind) ? -csRaw : csRaw;

    const area = span * chord;
    const q = 0.5 * AIR_DENSITY * speed * speed;

    const liftN = q * area * cl;
    const dragN = q * area * cd;
    const thrustN = q * area * ct;
    const sideForceN = q * area * cs;
    const powerKW = (thrustN * shipSpeed) / 1000;
    const re = (speed * chord) / KINEMATIC_VISCOSITY;

    return {
      cl, cd, ld, ct, cs,
      liftN, dragN, thrustN, sideForceN, powerKW,
      span, area, re, tack, normAwa
    };
  }

  function optimizeAoA() {
    let bestAoA = 0;
    let bestCT = -Infinity;
    for (let a = 0; a <= 15.001; a += 0.1) {
      const res = computeAero(
        state.speed, a, state.awa,
        state.chord, state.span, state.shipSpeed, state.autoTack
      );
      if (res.ct > bestCT) {
        bestCT = res.ct;
        bestAoA = Number(a.toFixed(1));
      }
    }
    state.aoa = bestAoA;
    document.getElementById("inputAoA").value = bestAoA;
    updateAll();
  }

  // ---------- HiDPI Canvas Helper ----------
  function prepCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, Math.round(rect.width));
    const h = Math.max(10, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawArrow(ctx, x1, y1, x2, y2, color, width = 2.5, head = 9, label = "") {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 3) return;
    const ang = Math.atan2(dy, dx);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2 - Math.cos(ang) * (head * 0.55), y2 - Math.sin(ang) * (head * 0.55));
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
    ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    if (label) {
      ctx.font = "700 11px Inter, Segoe UI, sans-serif";
      const lx = x2 + Math.cos(ang) * 12;
      const ly = y2 + Math.sin(ang) * 12;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, lx, ly);
    }
    ctx.restore();
  }

  // ---------- Real 3D WebGL Ocean Shader ----------
  const oceanGL = {
    gl: null,
    prog: null,
    uRes: null,
    uTime: null,
    uShipSpeed: null,
    uWindSpeed: null,
    ready: false
  };

  function initOceanGL() {
    const canvas = document.getElementById("oceanCanvas");
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: false });
    if (!gl) return;

    const vsSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const fsSrc = `
      precision highp float;
      varying vec2 vUv;
      uniform vec2 uRes;
      uniform float uTime;
      uniform float uShipSpeed;
      uniform float uWindSpeed;

      const mat2 OCT_ROT = mat2(1.6, 1.2, -1.2, 1.6);

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float seaOctave(vec2 uv, float choppy) {
        uv += noise(uv);
        vec2 wv = 1.0 - abs(sin(uv));
        vec2 swv = abs(cos(uv));
        wv = mix(wv, swv, wv);
        return pow(1.0 - pow(wv.x * wv.y, 0.65), choppy);
      }

      float seaHeight(vec2 p, float time, float windScale) {
        float freq = 0.22;
        float amp = 0.42 * windScale;
        float choppy = 3.2;
        vec2 uv = p;
        uv.x *= 0.82;
        float h = 0.0;
        for (int i = 0; i < 5; i++) {
          float d = seaOctave((uv + time) * freq, choppy);
          d += seaOctave((uv - time * 0.85) * freq, choppy);
          h += d * amp;
          uv *= OCT_ROT;
          freq *= 1.88;
          amp *= 0.26;
          choppy = mix(choppy, 1.0, 0.2);
        }
        return h;
      }

      vec3 seaNormal(vec2 p, float dist, float time, float windScale) {
        float eps = max(0.015, 0.0022 * dist * dist);
        float hC = seaHeight(p, time, windScale);
        float hX = seaHeight(p + vec2(eps, 0.0), time, windScale);
        float hZ = seaHeight(p + vec2(0.0, eps), time, windScale);
        return normalize(vec3(hC - hX, eps * 1.45, hC - hZ));
      }

      vec3 getSky(vec3 dir, vec3 sunDir) {
        float y = max(dir.y, 0.0);
        vec3 zenith = vec3(0.18, 0.44, 0.72);
        vec3 midSky = vec3(0.46, 0.70, 0.89);
        vec3 horizon = vec3(0.84, 0.92, 0.97);
        vec3 sky = mix(horizon, midSky, pow(y, 0.42));
        sky = mix(sky, zenith, pow(y, 1.15));

        float sunAmt = max(dot(dir, sunDir), 0.0);
        sky += vec3(1.0, 0.93, 0.80) * pow(sunAmt, 10.0) * 0.28;
        sky += vec3(1.0, 0.97, 0.90) * pow(sunAmt, 220.0) * 1.4;
        return sky;
      }

      void main() {
        // Match canvas 2D horizonY = 0.18 from top -> uv.y = 0.82 from bottom
        float horizonV = 0.82;
        vec2 uv = vUv;
        float aspect = uRes.x / max(uRes.y, 1.0);
        vec3 sunDir = normalize(vec3(0.42, 0.23, 1.0));

        // Ray direction aligned so uv.y == horizonV gives dir.y == 0
        float pitchOffset = (uv.y - horizonV);
        vec3 ray = normalize(vec3((uv.x - 0.5) * aspect * 1.15, pitchOffset * 1.08, 1.0));

        if (uv.y >= horizonV) {
          vec3 skyCol = getSky(ray, sunDir);
          gl_FragColor = vec4(skyCol, 1.0);
          return;
        }

        // Intersect ray with sea plane y = -camH (camera above ocean)
        float camH = 5.2;
        float tHit = -camH / min(ray.y, -0.0025);
        tHit = min(tHit, 180.0);

        // Scroll ocean backward relative to ship speed
        float scrollZ = uTime * (0.65 + uShipSpeed * 0.18);
        vec2 seaPos = vec2(ray.x * tHit, ray.z * tHit + scrollZ);

        float windScale = clamp(0.75 + uWindSpeed * 0.045, 0.75, 1.45);
        float waveT = uTime * 0.78;
        float h = seaHeight(seaPos * 0.45, waveT, windScale);
        vec3 N = seaNormal(seaPos * 0.45, tHit, waveT, windScale);
        vec3 V = -ray;

        // Fresnel reflectance
        float fresnel = clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0);
        fresnel = 0.03 + 0.97 * pow(fresnel, 4.5);

        vec3 reflDir = reflect(-V, N);
        reflDir.y = abs(reflDir.y);
        vec3 reflected = getSky(reflDir, sunDir);

        // Deep water + subsurface scattering
        vec3 deepWater = vec3(0.015, 0.105, 0.175);
        vec3 shallowScatter = vec3(0.03, 0.28, 0.36);
        float sss = clamp(h * 0.85 * max(dot(V, -sunDir) * 0.5 + 0.5, 0.0), 0.0, 1.0);
        vec3 refracted = mix(deepWater, shallowScatter, sss * 0.55);

        // Diffuse sun bounce
        float diff = pow(dot(N, sunDir) * 0.4 + 0.6, 3.0);
        refracted += vec3(0.02, 0.12, 0.16) * diff * 0.45;

        vec3 waterCol = mix(refracted, reflected, fresnel);

        // Sun specular glitter path
        vec3 H = normalize(sunDir + V);
        float specTight = pow(max(dot(N, H), 0.0), 220.0);
        float specBroad = pow(max(dot(N, H), 0.0), 28.0);
        waterCol += vec3(1.0, 0.97, 0.88) * specTight * 1.45;
        waterCol += vec3(0.85, 0.93, 1.0) * specBroad * 0.16;

        // Subtle whitecap foam on steep wave crests
        float foam = smoothstep(0.66, 0.94, h) * (1.0 - smoothstep(20.0, 95.0, tHit));
        waterCol = mix(waterCol, vec3(0.86, 0.93, 0.97), foam * 0.35);

        // Atmospheric horizon mist
        float fog = 1.0 - exp(-0.00042 * tHit * tHit);
        vec3 horizonFog = getSky(normalize(vec3(ray.x, 0.005, ray.z)), sunDir);
        waterCol = mix(waterCol, horizonFog, clamp(fog, 0.0, 1.0));

        // Tone curve
        waterCol = pow(clamp(waterCol, 0.0, 1.0), vec3(0.92));
        gl_FragColor = vec4(waterCol, 1.0);
      }
    `;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    oceanGL.gl = gl;
    oceanGL.prog = prog;
    oceanGL.uRes = gl.getUniformLocation(prog, "uRes");
    oceanGL.uTime = gl.getUniformLocation(prog, "uTime");
    oceanGL.uShipSpeed = gl.getUniformLocation(prog, "uShipSpeed");
    oceanGL.uWindSpeed = gl.getUniformLocation(prog, "uWindSpeed");
    oceanGL.ready = true;
  }

  function renderOceanGL(timeSec) {
    if (!oceanGL.ready) return false;
    const canvas = document.getElementById("oceanCanvas");
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(10, Math.round(rect.width * dpr));
    const h = Math.max(10, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const { gl, prog } = oceanGL;
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog);
    gl.uniform2f(oceanGL.uRes, w, h);
    gl.uniform1f(oceanGL.uTime, timeSec);
    gl.uniform1f(oceanGL.uShipSpeed, state.shipSpeed);
    gl.uniform1f(oceanGL.uWindSpeed, state.speed);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }

  // ---------- Pictorial Top-Down Vessel & Wingsail Simulation ----------
  function initArenaParticles() {
    state.particles = Array.from({ length: 78 }, () => ({
      x: Math.random(),
      y: Math.random(),
      len: 26 + Math.random() * 34,
      alpha: 0.22 + Math.random() * 0.42
    }));
    state.waveOffset = 0;
  }

  function drawArena(res) {
    const canvas = document.getElementById("arenaCanvas");
    const { ctx, w, h } = prepCanvas(canvas);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.60;
    const tiltY = 0.58; // 3D perspective foreshortening for the ocean plane
    const compassR = Math.min(w * 0.42, (h * 0.70) / tiltY);
    const horizonY = h * 0.18;

    // Render Real 3D WebGL Ocean on #oceanCanvas
    state.oceanTime = (state.oceanTime || 0) + 0.016;
    const hasWebGLOcean = renderOceanGL(state.oceanTime);

    // Helper to project (wx, wy, wz) in 3D ship-local space onto 2D screen
    const proj = (wx, wy, wz = 0) => ({
      x: cx + wx,
      y: cy + wy * tiltY - wz
    });

    // Fallback 2D ocean only if WebGL is unavailable
    if (!hasWebGLOcean) {
      const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
      skyGrad.addColorStop(0, "#7ab0d4");
      skyGrad.addColorStop(0.65, "#b7d8ee");
      skyGrad.addColorStop(1, "#dfeef8");
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, horizonY);

      const seaGrad = ctx.createLinearGradient(0, horizonY, 0, h);
      seaGrad.addColorStop(0, "#246388");
      seaGrad.addColorStop(0.4, "#124262");
      seaGrad.addColorStop(1, "#071e30");
      ctx.fillStyle = seaGrad;
      ctx.fillRect(0, horizonY, w, h - horizonY);
    }

    // 2. 3D Wind Lines across the ocean plane
    const awaRad = (res.normAwa * Math.PI) / 180;
    const flowUx = -Math.sin(awaRad);
    const flowUy = Math.cos(awaRad);
    const speedFactor = 0.0028 * (state.speed / 8);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, w, h - horizonY);
    ctx.clip();
    ctx.lineCap = "round";
    for (const p of state.particles) {
      p.x = (p.x + flowUx * speedFactor + 1) % 1;
      p.y = (p.y + flowUy * speedFactor * tiltY + 1) % 1;
      const px = p.x * w;
      const py = horizonY + p.y * (h - horizonY);
      const ex = px + flowUx * p.len;
      const ey = py + flowUy * tiltY * p.len;
      const lineGrad = ctx.createLinearGradient(px, py, ex, ey);
      lineGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
      lineGrad.addColorStop(0.55, `rgba(241, 245, 249, ${p.alpha})`);
      lineGrad.addColorStop(1, `rgba(255, 255, 255, ${Math.min(0.85, p.alpha + 0.2)})`);
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
    ctx.restore();

    // 3. 3D Perspective Compass Ring on Water Plane
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.ellipse(cx, cy, compassR, compassR * tiltY, 0, 0, Math.PI * 2);
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 15) {
      const a = ((deg - 90) * Math.PI) / 180;
      const isMajor = deg % 45 === 0;
      const r1 = compassR - (isMajor ? 8 : 4);
      const r2 = compassR + 2;
      ctx.strokeStyle = isMajor ? "rgba(255, 255, 255, 0.48)" : "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = isMajor ? 1.4 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * tiltY);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2 * tiltY);
      ctx.stroke();

      if (deg % 90 === 0) {
        ctx.fillStyle = deg === 0 ? "#ffffff" : "rgba(226, 232, 240, 0.85)";
        ctx.font = "600 10.5px Inter, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lbl = deg === 0 ? "BOW 0°" : `${deg}°`;
        ctx.fillText(lbl, cx + Math.cos(a) * (compassR + 18), cy + Math.sin(a) * (compassR + 18) * tiltY);
      }
    }
    ctx.restore();

    // 4. 3D Kelvin Ship Wake on Ocean Plane
    const hullLen = Math.min(compassR * 1.15, 165);
    const hullW = hullLen * 0.30;
    const wakeStrength = Math.min(1, 0.35 + state.shipSpeed / 18);

    ctx.save();
    const w0L = proj(-hullW * 0.45, hullLen * 0.48);
    const w1L = proj(-hullW * 1.35, hullLen * 1.18);
    const w1R = proj(hullW * 1.35, hullLen * 1.18);
    const w0R = proj(hullW * 0.45, hullLen * 0.48);
    const washGrad = ctx.createLinearGradient(cx, w0L.y, cx, w1L.y);
    washGrad.addColorStop(0, `rgba(241, 245, 249, ${0.36 * wakeStrength})`);
    washGrad.addColorStop(0.55, `rgba(224, 242, 254, ${0.15 * wakeStrength})`);
    washGrad.addColorStop(1, "rgba(224, 242, 254, 0)");
    ctx.fillStyle = washGrad;
    ctx.beginPath();
    ctx.moveTo(w0L.x, w0L.y);
    ctx.lineTo(w1L.x, w1L.y);
    ctx.lineTo(w1R.x, w1R.y);
    ctx.lineTo(w0R.x, w0R.y);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = `rgba(248, 250, 252, ${0.30 * wakeStrength})`;
    ctx.lineWidth = 2;
    const kStartL = proj(-hullW * 0.22, -hullLen * 0.44);
    const kCtrlL = proj(-hullW * 1.15, hullLen * 0.15);
    const kEndL = proj(-hullW * 2.1, hullLen * 1.05);
    const kStartR = proj(hullW * 0.22, -hullLen * 0.44);
    const kCtrlR = proj(hullW * 1.15, hullLen * 0.15);
    const kEndR = proj(hullW * 2.1, hullLen * 1.05);
    ctx.beginPath();
    ctx.moveTo(kStartL.x, kStartL.y);
    ctx.quadraticCurveTo(kCtrlL.x, kCtrlL.y, kEndL.x, kEndL.y);
    ctx.moveTo(kStartR.x, kStartR.y);
    ctx.quadraticCurveTo(kCtrlR.x, kCtrlR.y, kEndR.x, kEndR.y);
    ctx.stroke();
    ctx.restore();

    // 5. 3D Extruded Modelled Ship Hull
    const hullPts = (scale = 1) => [
      [0, -hullLen * 0.56 * scale],
      [hullW * 0.62 * scale, -hullLen * 0.34 * scale],
      [hullW * 0.90 * scale, -hullLen * 0.06 * scale],
      [hullW * 0.85 * scale, hullLen * 0.42 * scale],
      [hullW * 0.56 * scale, hullLen * 0.50 * scale],
      [-hullW * 0.56 * scale, hullLen * 0.50 * scale],
      [-hullW * 0.85 * scale, hullLen * 0.42 * scale],
      [-hullW * 0.90 * scale, -hullLen * 0.06 * scale],
      [-hullW * 0.62 * scale, -hullLen * 0.34 * scale]
    ];

    const trace3DPoly = (pts, z) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => {
        const p = proj(x, y, z);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
    };

    const freeboard = 12;

    // Hull shadow on water
    ctx.save();
    trace3DPoly(hullPts(1.04), -1);
    ctx.fillStyle = "rgba(4, 15, 25, 0.42)";
    ctx.fill();
    ctx.restore();

    // 3D Extruded Hull Freeboard Sides (waterline z=0 to deck z=freeboard)
    const basePts = hullPts(1);
    for (let i = 0; i < basePts.length; i++) {
      const [x1, y1] = basePts[i];
      const [x2, y2] = basePts[(i + 1) % basePts.length];
      // Draw visible front/side hull walls
      const p1b = proj(x1, y1, 0);
      const p2b = proj(x2, y2, 0);
      const p2t = proj(x2, y2, freeboard);
      const p1t = proj(x1, y1, freeboard);
      ctx.beginPath();
      ctx.moveTo(p1b.x, p1b.y);
      ctx.lineTo(p2b.x, p2b.y);
      ctx.lineTo(p2t.x, p2t.y);
      ctx.lineTo(p1t.x, p1t.y);
      ctx.closePath();
      const isStarboard = x1 + x2 >= 0;
      ctx.fillStyle = isStarboard ? "#1e293b" : "#334155";
      ctx.fill();
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // 3D Main Deck at z = freeboard
    trace3DPoly(hullPts(1), freeboard);
    const deckOuterGrad = ctx.createLinearGradient(cx - hullW, cy, cx + hullW, cy);
    deckOuterGrad.addColorStop(0, "#475569");
    deckOuterGrad.addColorStop(0.5, "#64748b");
    deckOuterGrad.addColorStop(1, "#334155");
    ctx.fillStyle = deckOuterGrad;
    ctx.fill();
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    trace3DPoly(hullPts(0.88), freeboard);
    const deckGrad = ctx.createLinearGradient(cx - hullW, cy - hullLen * 0.3, cx + hullW, cy + hullLen * 0.3);
    deckGrad.addColorStop(0, "#cbd5e1");
    deckGrad.addColorStop(0.5, "#94a3b8");
    deckGrad.addColorStop(1, "#64748b");
    ctx.fillStyle = deckGrad;
    ctx.fill();

    // Helper for 3D extruded rectangular deck blocks (hatches & bridge)
    const draw3DBox = (x, y, bw, bh, z0, hZ, topColor, frontColor, sideColor) => {
      const fBL = proj(x, y + bh, z0);
      const fBR = proj(x + bw, y + bh, z0);
      const tBR = proj(x + bw, y + bh, z0 + hZ);
      const tBL = proj(x, y + bh, z0 + hZ);
      const tTR = proj(x + bw, y, z0 + hZ);
      const tTL = proj(x, y, z0 + hZ);
      const fTR = proj(x + bw, y, z0);

      // Front face
      ctx.fillStyle = frontColor;
      ctx.beginPath();
      ctx.moveTo(fBL.x, fBL.y); ctx.lineTo(fBR.x, fBR.y);
      ctx.lineTo(tBR.x, tBR.y); ctx.lineTo(tBL.x, tBL.y);
      ctx.closePath();
      ctx.fill();

      // Right side face
      ctx.fillStyle = sideColor;
      ctx.beginPath();
      ctx.moveTo(fBR.x, fBR.y); ctx.lineTo(fTR.x, fTR.y);
      ctx.lineTo(tTR.x, tTR.y); ctx.lineTo(tBR.x, tBR.y);
      ctx.closePath();
      ctx.fill();

      // Top face
      ctx.fillStyle = topColor;
      ctx.beginPath();
      ctx.moveTo(tTL.x, tTL.y); ctx.lineTo(tTR.x, tTR.y);
      ctx.lineTo(tBR.x, tBR.y); ctx.lineTo(tBL.x, tBL.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(71, 85, 105, 0.55)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    };

    // 3D Cargo Hatches
    draw3DBox(-hullW * 0.48, -hullLen * 0.22, hullW * 0.96, hullLen * 0.14, freeboard, 6, "#cbd5e1", "#64748b", "#475569");
    draw3DBox(-hullW * 0.48, hullLen * 0.03, hullW * 0.96, hullLen * 0.15, freeboard, 6, "#cbd5e1", "#64748b", "#475569");

    // 3D Aft Bridge Superstructure (2 tiers + wheelhouse windows + funnel)
    const brW = hullW * 1.04;
    const brH = hullLen * 0.16;
    const brY = hullLen * 0.24;
    draw3DBox(-brW * 0.48, brY, brW * 0.96, brH, freeboard, 14, "#f8fafc", "#cbd5e1", "#94a3b8");
    draw3DBox(-brW * 0.54, brY + 2, brW * 1.08, brH * 0.48, freeboard + 14, 9, "#ffffff", "#e2e8f0", "#cbd5e1");

    // Dark wraparound wheelhouse windows on top bridge tier
    const wL = proj(-brW * 0.42, brY + 2, freeboard + 18);
    const wR = proj(brW * 0.42, brY + 2, freeboard + 18);
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(wL.x, wL.y);
    ctx.lineTo(wR.x, wR.y);
    ctx.stroke();

    // 3D Funnel
    const funBase = proj(0, brY + brH * 0.72, freeboard + 14);
    const funTop = proj(0, brY + brH * 0.72, freeboard + 28);
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(funBase.x, funBase.y);
    ctx.lineTo(funTop.x, funTop.y);
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.ellipse(funTop.x, funTop.y, 3.5, 2, 0, 0, Math.PI * 2);
    ctx.fill();

    // 3D Sail Pedestal / Turntable Ring on Deck
    const mastLocalY = -hullLen * 0.04;
    const pedBase = proj(0, mastLocalY, freeboard);
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.ellipse(pedBase.x, pedBase.y, 10, 10 * tiltY, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // 6. 3D Extruded Rigid Wing Sail (Wortmann FX 76-100)
    const sailChordPx = 42 + Math.min(24, state.chord * 4);
    const sailHeightPx = 38 + Math.min(52, state.span * 2.5);
    const leCompassDeg = res.normAwa - res.tack * state.aoa;
    const leCanvasAngle = ((leCompassDeg - 90) * Math.PI) / 180;
    const cosA = Math.cos(leCanvasAngle + Math.PI);
    const sinA = Math.sin(leCanvasAngle + Math.PI);

    // Transform airfoil (xc, yc) to 3D deck-local (wx, wy)
    const foilLocalPts = state.coords.map(([xc, yc]) => {
      const lx = (xc - 0.35) * sailChordPx;
      const ly = yc * sailChordPx * 1.45;
      return [lx * cosA - ly * sinA, mastLocalY + lx * sinA + ly * cosA];
    });

    // Sail cast shadow onto deck/water
    ctx.save();
    ctx.beginPath();
    foilLocalPts.forEach(([wx, wy], idx) => {
      const p = proj(wx + 12, wy + 10, freeboard);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(15, 23, 42, 0.28)";
    ctx.fill();
    ctx.restore();

    // Extruded 3D wing sail surface quads (drawn back-to-front by screen Y)
    const zBot = freeboard + 2;
    const zTop = zBot + sailHeightPx;
    const quads = [];
    for (let i = 0; i < foilLocalPts.length - 1; i++) {
      const [x1, y1] = foilLocalPts[i];
      const [x2, y2] = foilLocalPts[i + 1];
      const b1 = proj(x1, y1, zBot);
      const b2 = proj(x2, y2, zBot);
      const t2 = proj(x2, y2, zTop);
      const t1 = proj(x1, y1, zTop);
      const nx = -(y2 - y1);
      const ny = x2 - x1;
      const nLen = Math.hypot(nx, ny) || 1;
      // Directional sunlight from upper-left-front
      const light = Math.max(0, Math.min(1, ((nx / nLen) * -0.5 + (ny / nLen) * 0.75 + 0.5) * 0.65));
      const shade = Math.round(185 + light * 65);
      quads.push({
        depth: (y1 + y2) * 0.5,
        pts: [b1, b2, t2, t1],
        color: `rgb(${shade}, ${Math.min(255, shade + 4)}, ${Math.min(255, shade + 10)})`
      });
    }
    quads.sort((a, b) => a.depth - b.depth);
    for (const q of quads) {
      ctx.beginPath();
      ctx.moveTo(q.pts[0].x, q.pts[0].y);
      ctx.lineTo(q.pts[1].x, q.pts[1].y);
      ctx.lineTo(q.pts[2].x, q.pts[2].y);
      ctx.lineTo(q.pts[3].x, q.pts[3].y);
      ctx.closePath();
      ctx.fillStyle = q.color;
      ctx.fill();
      ctx.strokeStyle = q.color;
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }

    // 3D Top Airfoil Cap at zTop
    ctx.save();
    ctx.beginPath();
    foilLocalPts.forEach(([wx, wy], idx) => {
      const p = proj(wx, wy, zTop);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // 7. Draggable Wind Source Handle on 3D Compass Ring
    const windSrcX = cx + Math.sin(awaRad) * compassR;
    const windSrcY = cy - Math.cos(awaRad) * compassR * tiltY;
    drawArrow(
      ctx,
      windSrcX, windSrcY,
      cx + Math.sin(awaRad) * (compassR - 54),
      cy - Math.cos(awaRad) * (compassR - 54) * tiltY,
      "#e2e8f0", 2.4, 9, `${state.speed.toFixed(1)} m/s`
    );

    ctx.save();
    ctx.fillStyle = state.draggingWind ? "#2563eb" : "#ffffff";
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(windSrcX, windSrcY, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = state.draggingWind ? "#ffffff" : "#1e293b";
    ctx.font = "700 9px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("W", windSrcX, windSrcY + 0.5);
    ctx.restore();

    // 8. 3D Force Vectors from Sail Aerodynamic Center (mid-span)
    const vecOrigin = proj(0, mastLocalY, zBot + sailHeightPx * 0.45);
    const vecScale = 90 / Math.max(1.2, Math.hypot(res.cl, res.cd));
    const dragPx = res.cd * vecScale * 4.5;
    const dragLen = Math.min(55, Math.max(12, dragPx));
    drawArrow(
      ctx,
      vecOrigin.x, vecOrigin.y,
      vecOrigin.x + flowUx * dragLen,
      vecOrigin.y + flowUy * tiltY * dragLen,
      "#f87171", 2.2, 8, "D"
    );

    const liftUx = res.tack === 1 ? -flowUy : flowUy;
    const liftUy = res.tack === 1 ? flowUx : -flowUx;
    const liftLen = Math.min(110, res.cl * vecScale);
    drawArrow(
      ctx,
      vecOrigin.x, vecOrigin.y,
      vecOrigin.x + liftUx * liftLen,
      vecOrigin.y + liftUy * tiltY * liftLen,
      "#38bdf8", 2.6, 9, "L"
    );

    const thrustLen = Math.max(-90, Math.min(115, res.ct * vecScale));
    if (Math.abs(thrustLen) > 4) {
      drawArrow(
        ctx,
        vecOrigin.x, vecOrigin.y,
        vecOrigin.x, vecOrigin.y - thrustLen * tiltY,
        "#4ade80", 3.0, 10, "T"
      );
    }

    const sideLen = Math.max(-105, Math.min(105, res.cs * vecScale));
    if (Math.abs(sideLen) > 4) {
      drawArrow(
        ctx,
        vecOrigin.x, vecOrigin.y,
        vecOrigin.x + sideLen, vecOrigin.y,
        "#cbd5e1", 2.0, 8, "S"
      );
    }

    if (res.thrustN > 0) {
      const bowTip = proj(0, -hullLen * 0.58, freeboard);
      drawArrow(
        ctx,
        bowTip.x, bowTip.y,
        bowTip.x, bowTip.y - Math.min(36, 10 + res.ct * 20) * tiltY,
        "#4ade80", 2.8, 9
      );
    }

    canvas._compass = { cx, cy, compassR, tiltY };
  }

  // ---------- UI Update ----------
  function updateAll() {
    const res = computeAero(
      state.speed, state.aoa, state.awa,
      state.chord, state.span, state.shipSpeed, state.autoTack
    );

    document.getElementById("geoSpan").textContent = `${res.span.toFixed(2)} m`;
    document.getElementById("geoArea").innerHTML = `${res.area.toFixed(2)} m&sup2;`;
    document.getElementById("geoRe").textContent = `${(res.re / 1e5).toFixed(2)}×10⁵`;

    // Flow regime badge (optional if header is removed)
    const badge = document.getElementById("regimeBadge");
    const rText = document.getElementById("regimeText");
    if (badge && rText) {
      badge.className = "status-pill";
      if (state.aoa >= 13.5 && state.speed <= 7.5) {
        badge.classList.add("stall");
        rText.textContent = "Stall Onset / Separation (Low Re)";
      } else if (state.aoa >= 13) {
        badge.classList.add("warning");
        rText.textContent = "High Lift • Trailing-Edge Separation";
      } else if (state.aoa >= 7 && state.aoa <= 11) {
        rText.textContent = "Attached Flow • Peak L/D Window";
      } else {
        rText.textContent = "Attached Laminar/Turbulent Flow";
      }
    }

    // KPI Cards
    document.getElementById("kpiCL").textContent = res.cl.toFixed(3);
    document.getElementById("kpiCLNote").textContent = `Lift: ${res.liftN.toFixed(1)} N`;
    document.getElementById("barCL").style.width = `${Math.min(100, (res.cl / 1.4) * 100)}%`;

    document.getElementById("kpiCD").textContent = res.cd.toFixed(4);
    document.getElementById("kpiCDNote").textContent = `Drag: ${res.dragN.toFixed(1)} N`;
    document.getElementById("barCD").style.width = `${Math.min(100, (res.cd / 0.08) * 100)}%`;

    document.getElementById("kpiLD").textContent = res.ld.toFixed(2);
    document.getElementById("barLD").style.width = `${Math.min(100, (res.ld / 56) * 100)}%`;

    document.getElementById("kpiCT").textContent = res.ct.toFixed(3);
    document.getElementById("kpiCS").innerHTML = `Side C<sub>S</sub>: ${res.cs.toFixed(3)}`;
    document.getElementById("barCT").style.width = `${Math.min(100, Math.max(0, (res.ct / 1.4) * 100))}%`;

    document.getElementById("kpiThrust").textContent = `${res.thrustN.toFixed(1)} N`;
    document.getElementById("kpiThrustKN").textContent = `${(res.thrustN / 1000).toFixed(3)} kN`;
    document.getElementById("kpiSideForce").textContent = `Side Force: ${res.sideForceN.toFixed(1)} N`;

    document.getElementById("kpiPower").textContent = `${res.powerKW.toFixed(2)} kW`;
    document.getElementById("kpiPowerNote").innerHTML = `At V<sub>ship</sub> = ${state.shipSpeed.toFixed(1)} m/s`;
    document.getElementById("kpiPowerArea").innerHTML = `Planform Area: ${res.area.toFixed(2)} m&sup2;`;

    document.querySelectorAll("[data-aoa]").forEach(btn => {
      btn.classList.toggle("active", Math.abs(Number(btn.dataset.aoa) - state.aoa) < 0.05);
    });
    document.querySelectorAll("[data-awa]").forEach(btn => {
      btn.classList.toggle("active", Number(btn.dataset.awa) === res.normAwa);
    });
  }

  // ---------- Event Wiring ----------
  function bindNumberBox(id, min, max, setter) {
    const el = document.getElementById(id);
    const apply = (clampInput) => {
      const raw = parseFloat(el.value);
      if (Number.isNaN(raw)) return;
      const clamped = Math.max(min, Math.min(max, raw));
      setter(clamped);
      if (clampInput) el.value = clamped;
      updateAll();
    };
    el.addEventListener("input", () => apply(false));
    el.addEventListener("change", () => apply(true));
  }

  function bindEvents() {
    bindNumberBox("inputSpeed", 6, 15, v => { state.speed = v; });
    bindNumberBox("inputAoA", 0, 15, v => { state.aoa = v; });
    bindNumberBox("inputAWA", 0, 360, v => { state.awa = Math.round(v); });
    bindNumberBox("inputChord", 0, 20, v => { state.chord = v; });
    bindNumberBox("inputSpan", 0, 20, v => { state.span = v; });
    bindNumberBox("inputShipSpeed", 1, 15, v => { state.shipSpeed = v; });

    document.getElementById("toggleAutoTack").addEventListener("change", e => {
      state.autoTack = e.target.checked;
      updateAll();
    });

    document.querySelectorAll("[data-aoa]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.aoa = Number(btn.dataset.aoa);
        document.getElementById("inputAoA").value = state.aoa;
        updateAll();
      });
    });

    document.querySelectorAll("[data-awa]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.awa = Number(btn.dataset.awa);
        document.getElementById("inputAWA").value = state.awa;
        updateAll();
      });
    });

    document.getElementById("btnOptimizeAoA").addEventListener("click", optimizeAoA);

    document.getElementById("btnReset").addEventListener("click", () => {
      state.speed = 10.0;
      state.aoa = 9.0;
      state.awa = 90;
      state.chord = 1.0;
      state.span = 10.0;
      state.shipSpeed = 6.0;
      state.autoTack = true;
      document.getElementById("inputSpeed").value = "10.0";
      document.getElementById("inputAoA").value = "9.0";
      document.getElementById("inputAWA").value = "90";
      document.getElementById("inputChord").value = "1.0";
      document.getElementById("inputSpan").value = "10.0";
      document.getElementById("inputShipSpeed").value = "6.0";
      document.getElementById("toggleAutoTack").checked = true;
      updateAll();
    });

    const arena = document.getElementById("arenaCanvas");
    const updateAWAFromPointer = e => {
      const rect = arena.getBoundingClientRect();
      const comp = arena._compass;
      if (!comp) return;
      const x = e.clientX - rect.left - comp.cx;
      const y = (e.clientY - rect.top - comp.cy) / (comp.tiltY || 1);
      let deg = Math.round((Math.atan2(y, x) * 180) / Math.PI + 90);
      deg = ((deg % 360) + 360) % 360;
      state.awa = deg;
      document.getElementById("inputAWA").value = deg;
      updateAll();
    };

    arena.addEventListener("pointerdown", e => {
      state.draggingWind = true;
      arena.setPointerCapture(e.pointerId);
      updateAWAFromPointer(e);
    });
    arena.addEventListener("pointermove", e => {
      if (state.draggingWind) updateAWAFromPointer(e);
    });
    arena.addEventListener("pointerup", () => { state.draggingWind = false; });
    arena.addEventListener("pointercancel", () => { state.draggingWind = false; });

    window.addEventListener("resize", updateAll);
  }

  function animate() {
    const res = computeAero(
      state.speed, state.aoa, state.awa,
      state.chord, state.span, state.shipSpeed, state.autoTack
    );
    drawArena(res);
    requestAnimationFrame(animate);
  }

  async function init() {
    await loadDatasets();
    initOceanGL();
    initArenaParticles();
    bindEvents();
    updateAll();
    requestAnimationFrame(animate);
  }

  init();
})();
