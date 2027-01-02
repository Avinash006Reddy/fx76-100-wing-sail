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

  // ---------- Full 3D Three.js Scene (Ocean + Ship + FX 76-100 Wing Sail) ----------
  const scene3D = {
    ready: false,
    renderer: null,
    scene: null,
    camera: null,
    orbit: { theta: 0.56, phi: 1.18, radius: 29.0 },
    target: null,
    oceanMat: null,
    shipGroup: null,
    sailPivot: null,
    sailMesh: null,
    sailGeomKey: "",
    mastTopY: 1.5,
    windHandleMesh: null,
    windArrowObj: null,
    windLines: null,
    windLineData: [],
    wakeGroup: null,
    arrows: {},
    compassRadius: 11.2,
    sunDir: null
  };

  function makeArrow3D(color) {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color, depthTest: false });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1, 10), mat);
    shaft.position.y = 0.5;
    shaft.renderOrder = 10;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.65, 12), mat);
    head.position.y = 1.0 + 0.325;
    head.renderOrder = 10;
    g.add(shaft, head);
    g.userData = { shaft, head };
    return g;
  }

  function setArrow3D(arrow, origin, dir, length) {
    if (length < 0.15) {
      arrow.visible = false;
      return;
    }
    arrow.visible = true;
    arrow.position.copy(origin);
    const d = dir.clone().normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    arrow.quaternion.copy(q);
    const shaftLen = Math.max(0.1, length - 0.65);
    arrow.userData.shaft.scale.set(1, shaftLen, 1);
    arrow.userData.shaft.position.y = shaftLen * 0.5;
    arrow.userData.head.position.y = shaftLen + 0.325;
  }

  function rebuildWingSailGeometry() {
    if (!scene3D.sailPivot || !state.coords.length) return;
    const chordVis = 2.0 + Math.min(3.8, state.chord * 0.38);
    const spanVis = 3.4 + Math.min(8.6, state.span * 0.62);
    const key = `${chordVis.toFixed(2)}_${spanVis.toFixed(2)}`;
    if (scene3D.sailGeomKey === key && scene3D.sailMesh) return;
    scene3D.sailGeomKey = key;

    if (scene3D.sailMesh) {
      scene3D.sailPivot.remove(scene3D.sailMesh);
      scene3D.sailMesh.geometry.dispose();
    }

    const shape = new THREE.Shape();
    state.coords.forEach(([xc, yc], idx) => {
      // Airfoil in XZ plane: X = chordwise (LE at -0.35*c, TE at +0.65*c), Y_shape = thickness
      const px = (xc - 0.35) * chordVis;
      const py = yc * chordVis * 1.35;
      if (idx === 0) shape.moveTo(px, py);
      else shape.lineTo(px, py);
    });
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: spanVis,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.03,
      bevelSegments: 2,
      curveSegments: 16
    });
    // Rotate so extrusion depth (Z) points straight UP (+Y), and chord lies along -Z..+Z
    geo.rotateX(-Math.PI / 2);
    geo.rotateY(Math.PI / 2);
    geo.computeVertexNormals();

    const sailGroup = new THREE.Group();
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.28,
      metalness: 0.12
    });
    const wingMesh = new THREE.Mesh(geo, wingMat);
    wingMesh.castShadow = true;
    wingMesh.receiveShadow = true;
    sailGroup.add(wingMesh);

    // Top aerodynamic endplate cap
    const capGeo = new THREE.CylinderGeometry(chordVis * 0.24, chordVis * 0.24, 0.07, 20);
    const capMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4, metalness: 0.25 });
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(0, spanVis + 0.04, 0);
    sailGroup.add(cap);

    // Keep reference to dispose cleanly
    sailGroup.geometry = geo;
    scene3D.sailMesh = sailGroup;
    scene3D.sailSpanVis = spanVis;
    scene3D.sailPivot.add(sailGroup);
  }

  function initOceanGL() {
    const canvas = document.getElementById("oceanCanvas");
    if (!canvas || typeof THREE === "undefined") return;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.5, 1000);
    scene3D.target = new THREE.Vector3(0, 3.6, 0);

    const sunDir = new THREE.Vector3(0.45, 0.26, -1.0).normalize();
    scene3D.sunDir = sunDir;

    // 1. Lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x0f3b57, 0.9);
    scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xfffbeb, 2.1);
    sunLight.position.copy(sunDir).multiplyScalar(60);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 140;
    const d = 16;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    // 2. Sky Dome
    const skyGeo = new THREE.SphereGeometry(480, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uSunDir: { value: sunDir } },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldDir;
        uniform vec3 uSunDir;
        void main() {
          vec3 dir = normalize(vWorldDir);
          float y = max(dir.y, 0.0);
          vec3 zenith = vec3(0.16, 0.42, 0.72);
          vec3 midSky = vec3(0.46, 0.70, 0.90);
          vec3 horizon = vec3(0.84, 0.92, 0.97);
          vec3 sky = mix(horizon, midSky, pow(y, 0.42));
          sky = mix(sky, zenith, pow(y, 1.15));
          float sunAmt = max(dot(dir, uSunDir), 0.0);
          sky += vec3(1.0, 0.93, 0.80) * pow(sunAmt, 10.0) * 0.28;
          sky += vec3(1.0, 0.97, 0.90) * pow(sunAmt, 240.0) * 1.45;
          gl_FragColor = vec4(sky, 1.0);
        }
      `
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));

    // 3. Real 3D Ocean Plane Shader (uses Three.js cameraPosition!)
    const oceanGeo = new THREE.PlaneGeometry(900, 900, 1, 1);
    oceanGeo.rotateX(-Math.PI / 2);
    const oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uShipSpeed: { value: 6.0 },
        uWindSpeed: { value: 10.0 },
        uSunDir: { value: sunDir }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vWorldPos;
        uniform float uTime;
        uniform float uShipSpeed;
        uniform float uWindSpeed;
        uniform vec3 uSunDir;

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
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float seaOctave(vec2 uv, float choppy) {
          uv += noise(uv);
          vec2 wv = 1.0 - abs(sin(uv));
          vec2 swv = abs(cos(uv));
          wv = mix(wv, swv, wv);
          return pow(1.0 - pow(wv.x * wv.y, 0.65), choppy);
        }

        float seaHeight(vec2 p, float time, float windScale) {
          float freq = 0.24;
          float amp = 0.44 * windScale;
          float choppy = 3.2;
          vec2 uv = p;
          uv.x *= 0.85;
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
          float eps = max(0.02, 0.0016 * dist * dist);
          float hC = seaHeight(p, time, windScale);
          float hX = seaHeight(p + vec2(eps, 0.0), time, windScale);
          float hZ = seaHeight(p + vec2(0.0, eps), time, windScale);
          return normalize(vec3(hC - hX, eps * 1.45, hC - hZ));
        }

        vec3 getSky(vec3 dir, vec3 sunDir) {
          float y = max(dir.y, 0.0);
          vec3 zenith = vec3(0.16, 0.42, 0.72);
          vec3 midSky = vec3(0.46, 0.70, 0.90);
          vec3 horizon = vec3(0.84, 0.92, 0.97);
          vec3 sky = mix(horizon, midSky, pow(y, 0.42));
          sky = mix(sky, zenith, pow(y, 1.15));
          float sunAmt = max(dot(dir, sunDir), 0.0);
          sky += vec3(1.0, 0.93, 0.80) * pow(sunAmt, 10.0) * 0.28;
          sky += vec3(1.0, 0.97, 0.90) * pow(sunAmt, 240.0) * 1.45;
          return sky;
        }

        void main() {
          vec3 toFrag = vWorldPos - cameraPosition;
          float dist = length(toFrag);
          vec3 ray = toFrag / max(dist, 0.001);
          vec3 V = -ray;

          float scrollZ = uTime * (0.7 + uShipSpeed * 0.24);
          vec2 seaPos = vec2(vWorldPos.x, vWorldPos.z - scrollZ) * 0.42;
          float windScale = clamp(0.75 + uWindSpeed * 0.045, 0.75, 1.45);
          float waveT = uTime * 0.78;

          float h = seaHeight(seaPos, waveT, windScale);
          vec3 N = seaNormal(seaPos, dist, waveT, windScale);

          float fresnel = clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0);
          fresnel = 0.03 + 0.97 * pow(fresnel, 4.5);

          vec3 reflDir = reflect(-V, N);
          reflDir.y = abs(reflDir.y);
          vec3 reflected = getSky(reflDir, uSunDir);

          vec3 deepWater = vec3(0.015, 0.105, 0.175);
          vec3 shallowScatter = vec3(0.03, 0.28, 0.36);
          float sss = clamp(h * 0.85 * max(dot(V, -uSunDir) * 0.5 + 0.5, 0.0), 0.0, 1.0);
          vec3 refracted = mix(deepWater, shallowScatter, sss * 0.55);

          float diff = pow(dot(N, uSunDir) * 0.4 + 0.6, 3.0);
          refracted += vec3(0.02, 0.12, 0.16) * diff * 0.45;

          vec3 waterCol = mix(refracted, reflected, fresnel);

          vec3 H = normalize(uSunDir + V);
          float specTight = pow(max(dot(N, H), 0.0), 220.0);
          float specBroad = pow(max(dot(N, H), 0.0), 28.0);
          waterCol += vec3(1.0, 0.97, 0.88) * specTight * 1.45;
          waterCol += vec3(0.85, 0.93, 1.0) * specBroad * 0.16;

          float foam = smoothstep(0.68, 0.96, h) * (1.0 - smoothstep(25.0, 110.0, dist));
          waterCol = mix(waterCol, vec3(0.86, 0.93, 0.97), foam * 0.35);

          float fog = 1.0 - exp(-0.000045 * dist * dist);
          vec3 horizonFog = getSky(normalize(vec3(ray.x, 0.005, ray.z)), uSunDir);
          waterCol = mix(waterCol, horizonFog, clamp(fog, 0.0, 1.0));

          gl_FragColor = vec4(waterCol, 1.0);
        }
      `
    });
    const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    oceanMesh.receiveShadow = true;
    scene.add(oceanMesh);
    scene3D.oceanMat = oceanMat;

    // 4. Sculpted 3D Ship Model
    const shipGroup = new THREE.Group();
    scene.add(shipGroup);
    scene3D.shipGroup = shipGroup;

    // Hull outline (Bow at -Z, Stern at +Z)
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 7.6);           // Bow tip (mapped to -Z after rotateX)
    hullShape.quadraticCurveTo(1.55, 5.2, 1.85, 2.2);
    hullShape.lineTo(1.85, -5.6);
    hullShape.quadraticCurveTo(1.70, -7.2, 1.05, -7.5);
    hullShape.lineTo(-1.05, -7.5);
    hullShape.quadraticCurveTo(-1.70, -7.2, -1.85, -5.6);
    hullShape.lineTo(-1.85, 2.2);
    hullShape.quadraticCurveTo(-1.55, 5.2, 0, 7.6);

    // Lower red antifouling hull
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.75, bevelEnabled: false });
    lowerGeo.rotateX(-Math.PI / 2);
    const lowerHull = new THREE.Mesh(
      lowerGeo,
      new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.55, metalness: 0.1 })
    );
    lowerHull.position.y = -0.35;
    shipGroup.add(lowerHull);

    // Main dark navy freeboard hull
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, {
      depth: 1.05,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.05,
      bevelSegments: 2
    });
    upperGeo.rotateX(-Math.PI / 2);
    const upperHull = new THREE.Mesh(
      upperGeo,
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.2 })
    );
    upperHull.position.y = 0.40;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    shipGroup.add(upperHull);

    // Main weather deck
    const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.08, bevelEnabled: false });
    deckGeo.rotateX(-Math.PI / 2);
    deckGeo.scale(0.92, 1, 0.95);
    const deckMesh = new THREE.Mesh(
      deckGeo,
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.7, metalness: 0.1 })
    );
    deckMesh.position.y = 1.46;
    deckMesh.receiveShadow = true;
    shipGroup.add(deckMesh);

    // Cargo Hatch Covers
    const hatchMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.25 });
    const hatchTopMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.55, metalness: 0.2 });
    [-3.6, 0.6].forEach(hz => {
      const hBox = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.42, 2.3), hatchMat);
      hBox.position.set(0, 1.72, hz);
      hBox.castShadow = true;
      hBox.receiveShadow = true;
      shipGroup.add(hBox);

      const hLid = new THREE.Mesh(new THREE.BoxGeometry(2.22, 0.12, 2.42), hatchTopMat);
      hLid.position.set(0, 1.98, hz);
      hLid.castShadow = true;
      hLid.receiveShadow = true;
      shipGroup.add(hLid);
    });

    // Aft 3-Tier Bridge Superstructure
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.08 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.15, metalness: 0.8 });

    const tier1 = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.15, 2.6), whiteMat);
    tier1.position.set(0, 2.08, 4.4);
    tier1.castShadow = true;
    tier1.receiveShadow = true;
    shipGroup.add(tier1);

    const tier2 = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.9, 2.0), whiteMat);
    tier2.position.set(0, 3.1, 4.6);
    tier2.castShadow = true;
    tier2.receiveShadow = true;
    shipGroup.add(tier2);

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.72, 1.3), whiteMat);
    bridge.position.set(0, 3.9, 4.5);
    bridge.castShadow = true;
    shipGroup.add(bridge);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(3.24, 0.28, 1.05), glassMat);
    windows.position.set(0, 3.96, 4.46);
    shipGroup.add(windows);

    // Radar Mast on Bridge
    const radarPole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.07, 1.2, 8),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.4 })
    );
    radarPole.position.set(0, 4.8, 4.55);
    shipGroup.add(radarPole);

    // Funnel
    const funnel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.42, 1.5, 16),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.3 })
    );
    funnel.position.set(0, 3.4, 6.0);
    funnel.castShadow = true;
    shipGroup.add(funnel);

    const funnelBand = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.37, 0.32, 16),
      new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.4 })
    );
    funnelBand.position.set(0, 3.8, 6.0);
    shipGroup.add(funnelBand);

    // Mast Pedestal & 3D Rigid Wing Sail Pivot
    const pedPos = new THREE.Vector3(0, 1.52, -1.55);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.44, 0.5, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.5 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.25, 0));
    pedestal.castShadow = true;
    shipGroup.add(pedestal);

    const sailPivot = new THREE.Group();
    sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.5, 0));
    shipGroup.add(sailPivot);
    scene3D.sailPivot = sailPivot;
    scene3D.mastTopY = 2.02;
    rebuildWingSailGeometry();

    // 5. 3D Kelvin Wake on Water
    const wakeGroup = new THREE.Group();
    const wakeShape = new THREE.Shape();
    wakeShape.moveTo(-0.9, 7.2);
    wakeShape.lineTo(-3.4, 19.0);
    wakeShape.lineTo(3.4, 19.0);
    wakeShape.lineTo(0.9, 7.2);
    wakeShape.closePath();
    const wakeGeo = new THREE.ShapeGeometry(wakeShape);
    wakeGeo.rotateX(Math.PI / 2);
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
    wakeMesh.position.y = 0.04;
    wakeGroup.add(wakeMesh);
    scene.add(wakeGroup);
    scene3D.wakeGroup = wakeGroup;

    // 6. 3D Compass Ring & Wind Handle
    const compassR = scene3D.compassRadius;
    const ringGeo = new THREE.RingGeometry(compassR - 0.08, compassR + 0.08, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMesh = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
    );
    ringMesh.position.y = 0.14;
    scene.add(ringMesh);

    const windHandle = new THREE.Mesh(
      new THREE.SphereGeometry(0.48, 20, 20),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x1d4ed8, emissiveIntensity: 0.35, roughness: 0.2 })
    );
    scene.add(windHandle);
    scene3D.windHandleMesh = windHandle;

    const windArrow = makeArrow3D(0xe2e8f0);
    scene.add(windArrow);
    scene3D.windArrowObj = windArrow;

    // 7. 3D Wind Streamlines
    const numLines = 60;
    const positions = new Float32Array(numLines * 6);
    const lineData = [];
    for (let i = 0; i < numLines; i++) {
      lineData.push({
        x: (Math.random() - 0.5) * 28,
        y: 1.5 + Math.random() * 8.5,
        z: (Math.random() - 0.5) * 28,
        len: 1.8 + Math.random() * 2.2
      });
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf1f5f9, transparent: true, opacity: 0.45 });
    const windLines = new THREE.LineSegments(lineGeo, lineMat);
    scene.add(windLines);
    scene3D.windLines = windLines;
    scene3D.windLineData = lineData;

    // 8. 3D Force Vector Arrows (Lift, Drag, Thrust, Side Force)
    scene3D.arrows = {
      L: makeArrow3D(0x38bdf8),
      D: makeArrow3D(0xf87171),
      T: makeArrow3D(0x4ade80),
      S: makeArrow3D(0xcbd5e1)
    };
    Object.values(scene3D.arrows).forEach(a => scene.add(a));

    scene3D.renderer = renderer;
    scene3D.scene = scene;
    scene3D.camera = camera;
    scene3D.ready = true;
  }

  function initArenaParticles() {
    state.waveOffset = 0;
  }

  function projectToScreen(vec3, camera, w, h) {
    const v = vec3.clone().project(camera);
    if (v.z > 1) return null;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h
    };
  }

  function drawArena(res) {
    const canvas = document.getElementById("arenaCanvas");
    const { ctx, w, h } = prepCanvas(canvas);
    ctx.clearRect(0, 0, w, h);

    if (!scene3D.ready) return;

    state.oceanTime = (state.oceanTime || 0) + 0.016;
    const t = state.oceanTime;

    // Resize Three.js renderer if needed
    const { renderer, scene, camera, orbit, target } = scene3D;
    const oceanCanvas = document.getElementById("oceanCanvas");
    const cw = oceanCanvas.clientWidth || w;
    const ch = oceanCanvas.clientHeight || h;
    if (oceanCanvas.width !== Math.round(cw * renderer.getPixelRatio()) ||
        oceanCanvas.height !== Math.round(ch * renderer.getPixelRatio())) {
      renderer.setSize(cw, ch, false);
    }
    camera.aspect = cw / Math.max(1, ch);
    camera.updateProjectionMatrix();

    // Update Camera Spherical Orbit
    camera.position.set(
      target.x + orbit.radius * Math.sin(orbit.phi) * Math.sin(orbit.theta),
      target.y + orbit.radius * Math.cos(orbit.phi),
      target.z + orbit.radius * Math.sin(orbit.phi) * Math.cos(orbit.theta)
    );
    camera.lookAt(target);

    // Update Ocean Uniforms
    scene3D.oceanMat.uniforms.uTime.value = t;
    scene3D.oceanMat.uniforms.uShipSpeed.value = state.shipSpeed;
    scene3D.oceanMat.uniforms.uWindSpeed.value = state.speed;

    // Ship subtle heave, pitch & wind-induced heel
    const heelAngle = Math.max(-0.08, Math.min(0.08, res.cs * 0.045));
    scene3D.shipGroup.position.y = Math.sin(t * 1.4) * 0.09;
    scene3D.shipGroup.rotation.x = Math.cos(t * 1.1) * 0.015;
    scene3D.shipGroup.rotation.z = -heelAngle + Math.sin(t * 0.9) * 0.012;

    // Wake opacity scaled by ship speed
    if (scene3D.wakeGroup) {
      scene3D.wakeGroup.children[0].material.opacity = Math.min(0.36, 0.1 + state.shipSpeed * 0.018);
    }

    // Update 3D Wing Sail Geometry & Rotation
    rebuildWingSailGeometry();
    const awaRad = (res.normAwa * Math.PI) / 180;
    const sailCompassDeg = res.normAwa - res.tack * state.aoa;
    // Compass 0 deg points to -Z; rotateY(+rad) rotates +Z toward +X, -Z toward -X
    scene3D.sailPivot.rotation.y = (-sailCompassDeg * Math.PI) / 180;

    // Wind direction vectors in 3D (0 deg = from -Z blowing toward +Z)
    const windFrom = new THREE.Vector3(Math.sin(awaRad), 0, -Math.cos(awaRad));
    const windFlow = windFrom.clone().negate();

    // Position 3D Wind Handle & Incoming Wind Arrow
    const compR = scene3D.compassRadius;
    const handlePos = windFrom.clone().multiplyScalar(compR);
    handlePos.y = 0.35;
    scene3D.windHandleMesh.position.copy(handlePos);
    scene3D.windHandleMesh.material.emissive.setHex(state.draggingWind ? 0x3b82f6 : 0x1d4ed8);
    setArrow3D(scene3D.windArrowObj, handlePos, windFlow, 3.2);

    // Animate 3D Wind Streamlines
    const posAttr = scene3D.windLines.geometry.attributes.position;
    const arr = posAttr.array;
    const dtSpeed = 0.032 * (state.speed / 8);
    scene3D.windLineData.forEach((p, idx) => {
      p.x += windFlow.x * dtSpeed;
      p.z += windFlow.z * dtSpeed;
      if (p.x > 14) p.x -= 28;
      if (p.x < -14) p.x += 28;
      if (p.z > 14) p.z -= 28;
      if (p.z < -14) p.z += 28;
      const b = idx * 6;
      arr[b] = p.x;
      arr[b + 1] = p.y;
      arr[b + 2] = p.z;
      arr[b + 3] = p.x + windFlow.x * p.len;
      arr[b + 4] = p.y;
      arr[b + 5] = p.z + windFlow.z * p.len;
    });
    posAttr.needsUpdate = true;

    // 3D Force Vectors at Sail Aerodynamic Center
    const spanVis = scene3D.sailSpanVis || 6.0;
    const acWorld = new THREE.Vector3(0, scene3D.mastTopY + spanVis * 0.45, -1.55);
    const vecScale = 4.6 / Math.max(1.2, Math.hypot(res.cl, res.cd));

    const dragLen = Math.min(3.5, Math.max(0.8, res.cd * vecScale * 4.5));
    setArrow3D(scene3D.arrows.D, acWorld, windFlow, dragLen);

    // Lift perpendicular to windFlow in XZ plane
    const liftDir = res.tack === 1
      ? new THREE.Vector3(-windFlow.z, 0, windFlow.x)
      : new THREE.Vector3(windFlow.z, 0, -windFlow.x);
    const liftLen = Math.min(6.2, res.cl * vecScale);
    setArrow3D(scene3D.arrows.L, acWorld, liftDir, liftLen);

    const thrustDir = new THREE.Vector3(0, 0, res.ct >= 0 ? -1 : 1);
    const thrustLen = Math.min(6.4, Math.abs(res.ct) * vecScale);
    setArrow3D(scene3D.arrows.T, acWorld, thrustDir, thrustLen);

    const sideDir = new THREE.Vector3(res.cs >= 0 ? 1 : -1, 0, 0);
    const sideLen = Math.min(5.8, Math.abs(res.cs) * vecScale);
    setArrow3D(scene3D.arrows.S, acWorld, sideDir, sideLen);

    // Render 3D Scene
    renderer.render(scene, camera);

    // 2D Projected Labels on #arenaCanvas
    ctx.save();
    ctx.font = "700 11px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Cardinal Compass Labels
    [
      { deg: 0, lbl: "BOW 0°" },
      { deg: 90, lbl: "90°" },
      { deg: 180, lbl: "180°" },
      { deg: 270, lbl: "270°" }
    ].forEach(c => {
      const a = (c.deg * Math.PI) / 180;
      const sp = projectToScreen(new THREE.Vector3(Math.sin(a) * (compR + 1.15), 0.25, -Math.cos(a) * (compR + 1.15)), camera, w, h);
      if (sp) {
        ctx.fillStyle = c.deg === 0 ? "#ffffff" : "rgba(241, 245, 249, 0.9)";
        ctx.fillText(c.lbl, sp.x, sp.y);
      }
    });

    // Wind Handle Label
    const hScreen = projectToScreen(handlePos, camera, w, h);
    if (hScreen) {
      ctx.fillStyle = "#0f172a";
      ctx.font = "700 9px Inter, sans-serif";
      ctx.fillText("W", hScreen.x, hScreen.y);

      const speedPos = handlePos.clone().add(windFlow.clone().multiplyScalar(2.4));
      const spScreen = projectToScreen(speedPos, camera, w, h);
      if (spScreen) {
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 11px Inter, sans-serif";
        ctx.fillText(`${state.speed.toFixed(1)} m/s`, spScreen.x, spScreen.y - 10);
      }
    }

    // Force Vector Labels
    const drawVecLabel = (dir, len, txt, color) => {
      if (len < 0.2) return;
      const p = projectToScreen(acWorld.clone().add(dir.clone().normalize().multiplyScalar(len + 0.55)), camera, w, h);
      if (!p) return;
      ctx.fillStyle = color;
      ctx.font = "700 11px Inter, sans-serif";
      ctx.fillText(txt, p.x, p.y);
    };
    drawVecLabel(liftDir, liftLen, "L", "#38bdf8");
    drawVecLabel(windFlow, dragLen, "D", "#f87171");
    drawVecLabel(thrustDir, thrustLen, "T", "#4ade80");
    drawVecLabel(sideDir, sideLen, "S", "#e2e8f0");
    ctx.restore();

    canvas._windHandleScreen = hScreen;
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
    const raycaster = new THREE.Raycaster();
    const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    const updateAWAFromPointer = e => {
      if (!scene3D.ready) return;
      const rect = arena.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, scene3D.camera);
      const hit = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(waterPlane, hit)) {
        let deg = Math.round((Math.atan2(hit.x, -hit.z) * 180) / Math.PI);
        deg = ((deg % 360) + 360) % 360;
        state.awa = deg;
        document.getElementById("inputAWA").value = deg;
        updateAll();
      }
    };

    let dragMode = null; // "wind" | "orbit"
    let lastPtr = { x: 0, y: 0 };

    arena.addEventListener("pointerdown", e => {
      const rect = arena.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hs = arena._windHandleScreen;
      const nearHandle = hs && Math.hypot(px - hs.x, py - hs.y) < 30;
      dragMode = (nearHandle || e.shiftKey) ? "wind" : "orbit";
      state.draggingWind = (dragMode === "wind");
      lastPtr = { x: e.clientX, y: e.clientY };
      arena.setPointerCapture(e.pointerId);
      if (dragMode === "wind") updateAWAFromPointer(e);
    });

    arena.addEventListener("pointermove", e => {
      if (!dragMode) return;
      if (dragMode === "wind") {
        updateAWAFromPointer(e);
      } else if (dragMode === "orbit" && scene3D.ready) {
        const dx = e.clientX - lastPtr.x;
        const dy = e.clientY - lastPtr.y;
        lastPtr = { x: e.clientX, y: e.clientY };
        scene3D.orbit.theta -= dx * 0.008;
        scene3D.orbit.phi = Math.max(0.28, Math.min(1.42, scene3D.orbit.phi - dy * 0.007));
      }
    });

    const endDrag = () => {
      dragMode = null;
      state.draggingWind = false;
    };
    arena.addEventListener("pointerup", endDrag);
    arena.addEventListener("pointercancel", endDrag);

    arena.addEventListener("wheel", e => {
      if (!scene3D.ready) return;
      e.preventDefault();
      scene3D.orbit.radius = Math.max(12, Math.min(42, scene3D.orbit.radius + e.deltaY * 0.015));
    }, { passive: false });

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
