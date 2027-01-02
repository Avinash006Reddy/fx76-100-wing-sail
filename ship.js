import * as THREE from "three";

const PI = Math.PI;
const G = 9.81;

/**
 * Creates a CPU-side Gerstner wave height sampler synchronized with oceanShaders.js
 * so the ship's 4-point buoyancy solver rides the exact GPU wave surface.
 */
export function createGerstnerHeightSampler(getOceanParams) {
  const waves = [
    { ang: 0.0, steep: 0.14, len: 84.0, ampMul: 1.0 },
    { ang: 0.24, steep: 0.13, len: 52.0, ampMul: 0.92 },
    { ang: -0.31, steep: 0.12, len: 35.0, ampMul: 0.84 },
    { ang: 0.52, steep: 0.11, len: 23.0, ampMul: 0.72 },
    { ang: -0.62, steep: 0.10, len: 15.0, ampMul: 0.62 },
    { ang: 0.85, steep: 0.09, len: 10.0, ampMul: 0.50 },
    { ang: -1.05, steep: 0.08, len: 6.5, ampMul: 0.42 },
    { ang: 0.14, steep: 0.07, len: 4.0, ampMul: 0.36 }
  ];

  return function getWaveHeight(wx, wz, time) {
    const { windSpeed, windDir, waveHeight, choppiness, shipSpeed } = getOceanParams();
    const windFactor = Math.max(0.30, Math.min(1.6, 0.32 + windSpeed * 0.055));
    const ampGlobal = waveHeight * windFactor;
    const chopGlobal = choppiness * Math.max(0.45, Math.min(1.3, 0.45 + windSpeed * 0.04));

    const px = wx;
    const pz = wz - time * shipSpeed * 0.45;
    let y = 0;

    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const theta = windDir + w.ang;
      const dx = Math.sin(theta);
      const dz = -Math.cos(theta);
      const k = (2 * PI) / w.len;
      const c = Math.sqrt(G / k);
      const f = k * (dx * px + dz * pz - c * time);
      const a = ((w.steep * chopGlobal) / k) * (ampGlobal * w.ampMul);
      y += a * Math.sin(f);
    }
    return y;
  };
}

/**
 * Generates a subtle procedural weathering/rust roughness texture on an offscreen
 * canvas so there are zero external texture dependencies.
 */
function createWeatheringTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#b0b0b0";
  ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const v = Math.floor(135 + Math.random() * 90);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.fillRect(x, y, 2 + Math.random() * 6, 1 + Math.random() * 3);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  return tex;
}

/**
 * Reusable 3D Modern Cargo Ship module with:
 * - Detailed multi-tier hull, bulbous bow, rudder, propeller, InstancedMesh containers/railings
 * - Navigation lights (Port red, Starboard green, Masthead/Stern white)
 * - 4-point spring-damper buoyancy solver + turn/wind heel
 * - Kelvin wake & bow spray particle system
 */
export class Ship {
  constructor() {
    this.group = new THREE.Group();
    this.sailPivot = new THREE.Group();
    this.mastTopY = 2.02;

    // Buoyancy & steering state
    this.heave = 0;
    this.heaveVel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.heading = 0;
    this.rudderAngle = 0;

    this._buildShip();
    this._buildWakeAndSpray();
  }

  _buildShip() {
    const weatherTex = createWeatheringTexture();

    // 1. Hull Profile (Bow at -Z, Stern at +Z)
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 8.2);
    hullShape.quadraticCurveTo(1.6, 5.6, 1.95, 2.4);
    hullShape.lineTo(1.95, -5.8);
    hullShape.quadraticCurveTo(1.78, -7.4, 1.1, -7.8);
    hullShape.lineTo(-1.1, -7.8);
    hullShape.quadraticCurveTo(-1.78, -7.4, -1.95, -5.8);
    hullShape.lineTo(-1.95, 2.4);
    hullShape.quadraticCurveTo(-1.6, 5.6, 0, 8.2);

    // Anti-fouling red lower hull
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.85, bevelEnabled: false });
    lowerGeo.rotateX(-PI / 2);
    const lowerMat = new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      roughness: 0.62,
      roughnessMap: weatherTex,
      metalness: 0.12
    });
    const lowerHull = new THREE.Mesh(lowerGeo, lowerMat);
    lowerHull.position.y = -0.42;
    this.group.add(lowerHull);

    // Bulbous bow
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.46, 16, 12),
      lowerMat
    );
    bulb.scale.set(0.85, 0.85, 2.1);
    bulb.position.set(0, -0.05, -7.85);
    this.group.add(bulb);

    // Weathered dark steel upper hull
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, {
      depth: 1.08,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.05,
      bevelSegments: 2
    });
    upperGeo.rotateX(-PI / 2);
    const upperMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.48,
      roughnessMap: weatherTex,
      metalness: 0.28
    });
    const upperHull = new THREE.Mesh(upperGeo, upperMat);
    upperHull.position.y = 0.43;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Main weather deck
    const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.08, bevelEnabled: false });
    deckGeo.rotateX(-PI / 2);
    deckGeo.scale(0.93, 1, 0.95);
    const deckMesh = new THREE.Mesh(
      deckGeo,
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.72, roughnessMap: weatherTex, metalness: 0.15 })
    );
    deckMesh.position.y = 1.50;
    deckMesh.receiveShadow = true;
    this.group.add(deckMesh);

    // White waterline boot-top stripe
    const stripeGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.08, bevelEnabled: false });
    stripeGeo.rotateX(-PI / 2);
    stripeGeo.scale(1.005, 1, 1.003);
    const stripeMesh = new THREE.Mesh(
      stripeGeo,
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5 })
    );
    stripeMesh.position.y = 0.41;
    this.group.add(stripeMesh);

    // Raised Bow Forecastle Deck & Anchor Windlass
    const fcGeo = new THREE.CylinderGeometry(0.25, 1.42, 0.42, 12);
    fcGeo.scale(1.0, 1.0, 1.9);
    const fcMesh = new THREE.Mesh(fcGeo, upperMat);
    fcMesh.position.set(0, 1.72, -5.9);
    fcMesh.castShadow = true;
    this.group.add(fcMesh);

    const windlass = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 0.75, 10),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 })
    );
    windlass.rotation.z = PI / 2;
    windlass.position.set(0, 1.98, -6.2);
    this.group.add(windlass);

    // 2. Underwater Propeller & Rudder Assembly
    this.propeller = new THREE.Group();
    this.propeller.position.set(0, -0.18, 7.85);
    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 0.35, 12),
      new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.75, roughness: 0.3 })
    );
    hub.rotation.x = PI / 2;
    this.propeller.add(hub);
    const bladeGeo = new THREE.BoxGeometry(0.12, 0.55, 0.04);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(bladeGeo, hub.material);
      blade.rotation.z = (i * PI) / 2;
      blade.position.set(Math.sin((i * PI) / 2) * 0.25, Math.cos((i * PI) / 2) * 0.25, 0);
      this.propeller.add(blade);
    }
    this.group.add(this.propeller);

    this.rudder = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.85, 0.65),
      lowerMat
    );
    this.rudder.position.set(0, -0.15, 8.2);
    this.group.add(this.rudder);

    // 3. InstancedMesh Cargo Containers & Deck Railings
    const contGeo = new THREE.BoxGeometry(0.95, 0.72, 1.85);
    const contMat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.2 });
    const containerSlots = [];
    const palette = [0x0284c7, 0xb91c1c, 0x15803d, 0xd97706, 0x475569];
    [-4.2, 0.4].forEach(cz => {
      [-1.02, 0, 1.02].forEach(cx => {
        containerSlots.push({ x: cx, y: 1.94, z: cz });
        if (Math.abs(cx) < 0.5 || cz > 0) {
          containerSlots.push({ x: cx, y: 2.66, z: cz });
        }
      });
    });
    const contInst = new THREE.InstancedMesh(contGeo, contMat, containerSlots.length);
    contInst.castShadow = true;
    contInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    containerSlots.forEach((slot, i) => {
      dummy.position.set(slot.x, slot.y, slot.z);
      dummy.updateMatrix();
      contInst.setMatrixAt(i, dummy.matrix);
      col.setHex(palette[(i * 3 + 1) % palette.length]);
      contInst.setColorAt(i, col);
    });
    contInst.instanceMatrix.needsUpdate = true;
    if (contInst.instanceColor) contInst.instanceColor.needsUpdate = true;
    this.group.add(contInst);

    // InstancedMesh Deck Railings along port/starboard gunwales
    const postGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.36, 6);
    const postMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.5, roughness: 0.4 });
    const railPosts = [];
    for (let z = -5.4; z <= 3.2; z += 0.95) {
      railPosts.push([-1.82, 1.72, z], [1.82, 1.72, z]);
    }
    const postInst = new THREE.InstancedMesh(postGeo, postMat, railPosts.length);
    railPosts.forEach(([x, y, z], i) => {
      dummy.position.set(x, y, z);
      dummy.updateMatrix();
      postInst.setMatrixAt(i, dummy.matrix);
    });
    postInst.instanceMatrix.needsUpdate = true;
    this.group.add(postInst);

    // 4. Aft Multi-Tier Bridge Superstructure
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.38, metalness: 0.1 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      roughness: 0.1,
      metalness: 0.25,
      reflectivity: 0.9,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.12
    });

    const tier1 = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.15, 2.7), whiteMat);
    tier1.position.set(0, 2.12, 4.5);
    tier1.castShadow = true;
    tier1.receiveShadow = true;
    this.group.add(tier1);

    const tier2 = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.92, 2.1), whiteMat);
    tier2.position.set(0, 3.15, 4.7);
    tier2.castShadow = true;
    this.group.add(tier2);

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.35, 0.72, 1.35), whiteMat);
    bridge.position.set(0, 3.95, 4.6);
    bridge.castShadow = true;
    this.group.add(bridge);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(3.39, 0.28, 1.08), glassMat);
    windows.position.set(0, 4.02, 4.54);
    this.group.add(windows);

    // Radar Mast + Rotating Radar Scanner
    const radarPole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.075, 1.3, 8),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.4 })
    );
    radarPole.position.set(0, 4.92, 4.65);
    this.group.add(radarPole);

    this.radarBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.08, 0.14),
      whiteMat
    );
    this.radarBar.position.set(0, 5.55, 4.65);
    this.group.add(this.radarBar);

    // Articulated Marine Deck Cranes (fore & midship)
    const craneMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.42, metalness: 0.25 });
    [-2.75, 2.25].forEach(cz => {
      const craneGroup = new THREE.Group();
      craneGroup.position.set(-1.35, 1.55, cz);
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.20, 1.15, 10), craneMat);
      ped.position.y = 0.58;
      ped.castShadow = true;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.45, 0.52), craneMat);
      cab.position.set(0, 1.32, 0);
      cab.castShadow = true;
      const boom = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 2.65), craneMat);
      boom.position.set(0.18, 2.02, -0.95);
      boom.rotation.x = 0.42;
      boom.castShadow = true;
      craneGroup.add(ped, cab, boom);
      this.group.add(craneGroup);
    });

    // Port & Starboard Orange Lifeboats on Davits
    const boatMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.35, metalness: 0.15 });
    [-1.58, 1.58].forEach(bx => {
      const boat = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.85, 6, 10), boatMat);
      boat.rotation.x = PI / 2;
      boat.position.set(bx, 2.85, 4.95);
      boat.castShadow = true;
      this.group.add(boat);
    });

    // White SATCOM Radome Sphere on Bridge
    const radome = new THREE.Mesh(
      new THREE.SphereGeometry(0.26, 14, 12),
      whiteMat
    );
    radome.position.set(0.85, 4.58, 4.7);
    this.group.add(radome);

    // Exhaust Funnel + Twin Exhaust Pipes
    const funnel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.44, 1.55, 16),
      upperMat
    );
    funnel.position.set(0, 3.45, 6.15);
    funnel.castShadow = true;
    this.group.add(funnel);

    const funnelBand = new THREE.Mesh(
      new THREE.CylinderGeometry(0.37, 0.39, 0.32, 16),
      new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.4 })
    );
    funnelBand.position.set(0, 3.85, 6.15);
    this.group.add(funnelBand);

    [-0.12, 0.12].forEach(px => {
      const pipe = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 0.35, 8),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.6, roughness: 0.4 })
      );
      pipe.position.set(px, 4.32, 6.15);
      this.group.add(pipe);
    });

    // 5. Maritime Navigation Lights (Port Red, Starboard Green, Masthead/Stern White)
    const addNavLight = (x, y, z, colorHex) => {
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 10, 10),
        new THREE.MeshBasicMaterial({ color: colorHex })
      );
      bulb.position.set(x, y, z);
      this.group.add(bulb);
    };
    addNavLight(-1.72, 4.18, 4.55, 0xef4444); // Port Red
    addNavLight(1.72, 4.18, 4.55, 0x22c55e);  // Starboard Green
    addNavLight(0, 5.62, 4.65, 0xffffff);     // Masthead White
    addNavLight(0, 2.15, -7.65, 0xffffff);    // Bow White

    // 6. Wing Sail Pedestal & Pivot
    const pedPos = new THREE.Vector3(0, 1.54, -1.75);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.38, 0.46, 0.52, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.55 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.26, 0));
    pedestal.castShadow = true;
    this.group.add(pedestal);

    this.sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.52, 0));
    this.group.add(this.sailPivot);
    this.mastTopY = 2.06;
  }

  _buildWakeAndSpray() {
    // V-Shaped Kelvin Wake
    const wakeShape = new THREE.Shape();
    wakeShape.moveTo(-0.95, 7.6);
    wakeShape.lineTo(-3.6, 20.5);
    wakeShape.lineTo(3.6, 20.5);
    wakeShape.lineTo(0.95, 7.6);
    wakeShape.closePath();
    const wakeGeo = new THREE.ShapeGeometry(wakeShape);
    wakeGeo.rotateX(PI / 2);
    this.wakeMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.wakeMesh = new THREE.Mesh(wakeGeo, this.wakeMat);
    this.wakeMesh.position.y = 0.06;
    this.group.add(this.wakeMesh);

    // Lightweight GPU Points Bow Spray
    const count = 48;
    const pos = new Float32Array(count * 3);
    this.sprayVel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 0.9;
      pos[i * 3 + 1] = 0.2 + Math.random() * 0.8;
      pos[i * 3 + 2] = -7.6 + Math.random() * 1.4;
      this.sprayVel.push({
        vx: (Math.random() - 0.5) * 1.8,
        vy: 1.2 + Math.random() * 2.2,
        vz: 1.5 + Math.random() * 2.5,
        life: Math.random()
      });
    }
    const sprayGeo = new THREE.BufferGeometry();
    sprayGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const sprayMat = new THREE.PointsMaterial({
      color: 0xf1f5f9,
      size: 0.26,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
    this.bowSpray = new THREE.Points(sprayGeo, sprayMat);
    this.group.add(this.bowSpray);
  }

  /**
   * Updates 4-point buoyancy, spring-damper inertia, propeller/radar spin,
   * wake intensity, and bow spray particles.
   */
  update(dt, elapsed, getWaveHeight, { shipSpeed = 6, windHeel = 0, rudder = 0 } = {}) {
    const safeDt = Math.min(dt, 0.05);

    // 4-point hull wave probing (Bow, Stern, Port, Starboard)
    const hBow = getWaveHeight(0, -7.2, elapsed);
    const hStern = getWaveHeight(0, 7.2, elapsed);
    const hPort = getWaveHeight(-1.85, 0, elapsed);
    const hStbd = getWaveHeight(1.85, 0, elapsed);

    const targetHeave = (hBow + hStern + hPort + hStbd) * 0.25;
    const targetPitch = Math.atan2(hBow - hStern, 14.4);
    const targetRoll = Math.atan2(hPort - hStbd, 3.7) - windHeel - rudder * shipSpeed * 0.004;

    // Spring-damper smoothing for heavy vessel inertia
    const stiffness = 14.0;
    const damping = 5.2;

    this.heaveVel += ((targetHeave - this.heave) * stiffness - this.heaveVel * damping) * safeDt;
    this.heave += this.heaveVel * safeDt;

    this.pitchVel += ((targetPitch - this.pitch) * stiffness - this.pitchVel * damping) * safeDt;
    this.pitch += this.pitchVel * safeDt;

    this.rollVel += ((targetRoll - this.roll) * stiffness - this.rollVel * damping) * safeDt;
    this.roll += this.rollVel * safeDt;

    this.group.position.y = this.heave;
    this.group.rotation.x = this.pitch;
    this.group.rotation.z = this.roll;

    // Propeller, rudder & radar animation
    this.propeller.rotation.z += safeDt * (2.5 + shipSpeed * 1.4);
    this.rudder.rotation.y = rudder;
    this.radarBar.rotation.y += safeDt * 2.2;

    // Kelvin wake scaling
    this.wakeMat.opacity = Math.min(0.38, 0.08 + shipSpeed * 0.02);

    // Bow spray particle update
    const arr = this.bowSpray.geometry.attributes.position.array;
    const sprayRate = Math.min(1.5, 0.35 + shipSpeed * 0.09);
    for (let i = 0; i < this.sprayVel.length; i++) {
      const p = this.sprayVel[i];
      p.life += safeDt * (0.9 + sprayRate * 0.4);
      if (p.life >= 1) {
        p.life = 0;
        arr[i * 3] = (Math.random() - 0.5) * 0.7;
        arr[i * 3 + 1] = 0.2;
        arr[i * 3 + 2] = -7.65;
      } else {
        arr[i * 3] += p.vx * safeDt;
        arr[i * 3 + 1] += (p.vy - 4.5 * p.life) * safeDt;
        arr[i * 3 + 2] += p.vz * sprayRate * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;
  }
}
