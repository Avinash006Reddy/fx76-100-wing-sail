import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { oceanVertexShader, oceanFragmentShader } from "./oceanShaders.js";
import { Ship, createGerstnerHeightSampler } from "./ship.js";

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
    // Exact 1:1 Wortmann FX 76-100 geometry proportions matching user's Chord (c) and Span (b)
    const scaleFactor = 0.85;
    const chordVis = Math.max(0.35, state.chord * scaleFactor);
    const spanVis = Math.max(0.5, state.span * scaleFactor);
    const key = `${chordVis.toFixed(2)}_${spanVis.toFixed(2)}`;
    if (scene3D.sailGeomKey === key && scene3D.sailMesh) return;
    scene3D.sailGeomKey = key;

    if (scene3D.sailMesh) {
      scene3D.sailPivot.remove(scene3D.sailMesh);
      scene3D.sailMesh.geometry.dispose();
    }

    const shape = new THREE.Shape();
    state.coords.forEach(([xc, yc], idx) => {
      // Exact undistorted FX 76-100 airfoil coordinates (1:1 thickness-to-chord ratio)
      const px = (xc - 0.35) * chordVis;
      const py = yc * chordVis;
      if (idx === 0) shape.moveTo(px, py);
      else shape.lineTo(px, py);
    });
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: spanVis,
      bevelEnabled: false,
      curveSegments: 24
    });
    // Rotate so extrusion depth (Z) points straight UP (+Y), LE (-X) points to Bow (-Z), TE (+X) points to Stern (+Z)
    geo.rotateX(-Math.PI / 2);
    geo.rotateY(-Math.PI / 2);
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
    if (!canvas) return;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(44, 16 / 10, 0.5, 4000);
    scene3D.target = new THREE.Vector3(0, 3.6, 0);

    // Sun position (bright maritime daylight: elevation 34 deg, azimuth 165 deg)
    const sunElev = 34;
    const sunAzim = 165;
    const phi = THREE.MathUtils.degToRad(90 - sunElev);
    const theta = THREE.MathUtils.degToRad(sunAzim);
    const sunDir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();
    scene3D.sunDir = sunDir;

    // 1. Lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x0f3b57, 0.95);
    scene.add(hemi);

    const sunColor = new THREE.Color(0xfff4dd);
    const sunLight = new THREE.DirectionalLight(sunColor, 2.2);
    sunLight.position.copy(sunDir).multiplyScalar(120);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 220;
    const d = 18;
    sunLight.shadow.camera.left = -d;
    sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d;
    sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    // 2. Physical Three.js Sky Dome
    const sky = new Sky();
    sky.scale.setScalar(4500);
    scene.add(sky);
    const skyUniforms = sky.material.uniforms;
    skyUniforms.turbidity.value = 5.5;
    skyUniforms.rayleigh.value = 1.9;
    skyUniforms.mieCoefficient.value = 0.005;
    skyUniforms.mieDirectionalG.value = 0.82;
    skyUniforms.sunPosition.value.copy(sunDir);

    // 3. High-Resolution 256x256 Subdivided Gerstner Ocean Mesh
    const oceanGeo = new THREE.PlaneGeometry(1800, 1800, 256, 256);
    oceanGeo.rotateX(-Math.PI / 2);
    const oceanMat = new THREE.ShaderMaterial({
      vertexShader: oceanVertexShader,
      fragmentShader: oceanFragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uShipSpeed: { value: state.shipSpeed },
        uWindSpeed: { value: state.speed },
        uWindDir: { value: THREE.MathUtils.degToRad(state.awa) },
        uWaveHeight: { value: 0.65 },
        uChoppiness: { value: 0.85 },
        uFoamIntensity: { value: 1.0 },
        uSunDir: { value: sunDir },
        uSunColor: { value: sunColor },
        uSkyZenithColor: { value: new THREE.Color(0x2867a8) },
        uSkyHorizonColor: { value: new THREE.Color(0xc8deee) },
        uDeepColor: { value: new THREE.Color(0x094569) },
        uShallowColor: { value: new THREE.Color(0x118596) }
      }
    });
    const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    oceanMesh.receiveShadow = true;
    scene.add(oceanMesh);
    scene3D.oceanMat = oceanMat;

    // 4. Modular 3D Cargo Ship (with 4-point buoyancy, containers, nav lights, wake & spray)
    const ship = new Ship();
    scene.add(ship.group);
    scene3D.ship = ship;
    scene3D.shipGroup = ship.group;
    scene3D.sailPivot = ship.sailPivot;
    scene3D.mastTopY = ship.mastTopY;
    scene3D.getWaveHeight = createGerstnerHeightSampler(() => ({
      windSpeed: state.speed,
      windDir: (state.awa * Math.PI) / 180,
      waveHeight: 0.65,
      choppiness: 0.85,
      shipSpeed: state.shipSpeed
    }));
    scene3D.viewMode = "iso";
    scene3D.viewLerp = null;
    rebuildWingSailGeometry();

    // 6. 3D Compass Ring & Wind Handle (elevated cleanly above wave crests to prevent z-clipping)
    const compassR = scene3D.compassRadius;
    const ringGeo = new THREE.RingGeometry(compassR - 0.08, compassR + 0.08, 128);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMesh = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthTest: false
      })
    );
    ringMesh.position.y = 1.45;
    ringMesh.renderOrder = 5;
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

    // 7. 3D Force Vector Arrows (Lift, Drag, Thrust, Side Force)
    scene3D.arrows = {
      L: makeArrow3D(0x38bdf8),
      D: makeArrow3D(0xf87171),
      T: makeArrow3D(0x4ade80),
      S: makeArrow3D(0xfbbf24)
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

    const nowMs = performance.now();
    const dt = scene3D.lastMs ? Math.min(0.05, (nowMs - scene3D.lastMs) / 1000) : 0.016;
    scene3D.lastMs = nowMs;
    state.oceanTime = (state.oceanTime || 0) + dt;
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

    // Smooth CAD View Transition (Iso, Top, Side, Front, Chase, Bridge)
    if (scene3D.viewLerp) {
      const vl = scene3D.viewLerp;
      orbit.theta += (vl.theta - orbit.theta) * 0.14;
      orbit.phi += (vl.phi - orbit.phi) * 0.14;
      orbit.radius += (vl.radius - orbit.radius) * 0.14;
      target.lerp(vl.target, 0.14);
      if (Math.abs(vl.theta - orbit.theta) < 0.004 &&
          Math.abs(vl.phi - orbit.phi) < 0.004 &&
          Math.abs(vl.radius - orbit.radius) < 0.05) {
        scene3D.viewLerp = null;
      }
    }

    camera.position.set(
      target.x + orbit.radius * Math.sin(orbit.phi) * Math.sin(orbit.theta),
      target.y + orbit.radius * Math.cos(orbit.phi),
      target.z + orbit.radius * Math.sin(orbit.phi) * Math.cos(orbit.theta)
    );
    camera.lookAt(target);

    // Sync 3D CAD ViewCube orientation with camera orbit
    const cubeEl = document.getElementById("cadViewCube");
    if (cubeEl) {
      const rx = ((orbit.phi - Math.PI / 2) * 180) / Math.PI;
      const ry = (orbit.theta * 180) / Math.PI - 180;
      cubeEl.style.transform = `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg)`;
    }

    // Update Gerstner Ocean Uniforms (wind speed & direction align the swells)
    const awaRad = (res.normAwa * Math.PI) / 180;
    scene3D.oceanMat.uniforms.uTime.value = t;
    scene3D.oceanMat.uniforms.uShipSpeed.value = state.shipSpeed;
    scene3D.oceanMat.uniforms.uWindSpeed.value = state.speed;
    scene3D.oceanMat.uniforms.uWindDir.value = awaRad;

    // 6-point Buoyancy, Spring-Damper Physics, Wake, Spray, Exhaust & Flag
    const windHeel = Math.max(-0.08, Math.min(0.08, res.cs * 0.045));
    if (scene3D.ship) {
      scene3D.ship.update(dt, t, scene3D.getWaveHeight, {
        shipSpeed: state.shipSpeed,
        windHeel,
        rudder: state.rudder || 0,
        windDir: awaRad,
        windSpeed: state.speed
      });
    }

    // Update 3D Wing Sail Geometry & Rotation
    rebuildWingSailGeometry();
    const sailCompassDeg = res.normAwa - res.tack * state.aoa;
    // Compass 0 deg points to -Z; rotateY(+rad) rotates +Z toward +X, -Z toward -X
    scene3D.sailPivot.rotation.y = (-sailCompassDeg * Math.PI) / 180;

    // Wind direction vectors in 3D (0 deg = from -Z blowing toward +Z)
    const windFrom = new THREE.Vector3(Math.sin(awaRad), 0, -Math.cos(awaRad));
    const windFlow = windFrom.clone().negate();

    // Position 3D Wind Handle & Incoming Wind Arrow
    const compR = scene3D.compassRadius;
    const handlePos = windFrom.clone().multiplyScalar(compR);
    handlePos.y = 1.45;
    scene3D.windHandleMesh.position.copy(handlePos);
    scene3D.windHandleMesh.material.emissive.setHex(state.draggingWind ? 0x3b82f6 : 0x1d4ed8);
    setArrow3D(scene3D.windArrowObj, handlePos, windFlow, 3.2);

    // 3D Force Vectors at Sail Aerodynamic Center
    const spanVis = scene3D.sailSpanVis || 6.0;
    const acWorld = new THREE.Vector3(0, scene3D.mastTopY + spanVis * 0.45, -1.35);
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
    drawVecLabel(sideDir, sideLen, "S", "#fbbf24");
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

    let dragMode = null; // "wind" | "orbit" | "pan"
    let lastPtr = { x: 0, y: 0 };

    arena.addEventListener("contextmenu", e => e.preventDefault());

    arena.addEventListener("pointerdown", e => {
      const rect = arena.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const hs = arena._windHandleScreen;
      const nearHandle = hs && Math.hypot(px - hs.x, py - hs.y) < 30;
      if (e.button === 2 || e.button === 1 || e.ctrlKey || e.altKey) {
        dragMode = "pan";
      } else {
        dragMode = (nearHandle || e.shiftKey) ? "wind" : "orbit";
      }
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
      } else if (dragMode === "pan" && scene3D.ready) {
        const dx = e.clientX - lastPtr.x;
        const dy = e.clientY - lastPtr.y;
        lastPtr = { x: e.clientX, y: e.clientY };
        const panSpeed = scene3D.orbit.radius * 0.0018;
        const cam = scene3D.camera;
        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
        scene3D.target.addScaledVector(right, -dx * panSpeed);
        scene3D.target.addScaledVector(up, dy * panSpeed);
        scene3D.target.y = Math.max(0.5, Math.min(14, scene3D.target.y));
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

    const setCadView = mode => {
      scene3D.viewMode = mode;
      document.querySelectorAll(".view-btn[data-view]").forEach(b => {
        b.classList.toggle("active", b.dataset.view === mode);
      });
      const presets = {
        iso:   { theta: 0.56, phi: 1.18, radius: 29.0, target: new THREE.Vector3(0, 3.6, 0) },
        top:   { theta: 0.0, phi: 0.06, radius: 30.0, target: new THREE.Vector3(0, 1.5, 0) },
        side:  { theta: Math.PI / 2, phi: 1.38, radius: 27.0, target: new THREE.Vector3(0, 3.6, 0) },
        left:  { theta: -Math.PI / 2, phi: 1.38, radius: 27.0, target: new THREE.Vector3(0, 3.6, 0) },
        front: { theta: Math.PI, phi: 1.32, radius: 27.0, target: new THREE.Vector3(0, 3.6, 0) },
        back:  { theta: 0.0, phi: 1.32, radius: 27.0, target: new THREE.Vector3(0, 3.6, 0) }
      };
      if (presets[mode]) {
        scene3D.viewLerp = presets[mode];
      }
    };

    document.querySelectorAll("[data-view]").forEach(btn => {
      btn.addEventListener("click", () => setCadView(btn.dataset.view));
    });

    window.addEventListener("keydown", e => {
      if (document.activeElement && document.activeElement.tagName === "INPUT") return;
      if (e.key === "c" || e.key === "C") {
        const order = ["iso", "top", "side", "front"];
        const next = order[(order.indexOf(scene3D.viewMode || "iso") + 1) % order.length];
        setCadView(next);
      } else if (e.key === "w" || e.key === "W") {
        state.shipSpeed = Math.min(15, Number((state.shipSpeed + 0.5).toFixed(1)));
        document.getElementById("inputShipSpeed").value = state.shipSpeed;
        updateAll();
      } else if (e.key === "s" || e.key === "S") {
        state.shipSpeed = Math.max(1, Number((state.shipSpeed - 0.5).toFixed(1)));
        document.getElementById("inputShipSpeed").value = state.shipSpeed;
        updateAll();
      } else if (e.key === "a" || e.key === "A") {
        state.rudder = Math.max(-0.45, (state.rudder || 0) - 0.08);
      } else if (e.key === "d" || e.key === "D") {
        state.rudder = Math.min(0.45, (state.rudder || 0) + 0.08);
      }
    });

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
