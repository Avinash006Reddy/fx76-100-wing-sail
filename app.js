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
    activeTab: "ld",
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
    const cy = h * 0.52;
    const compassR = Math.min(w, h) * 0.41;

    // 1. Realistic Volumetric Sea / Ocean Surface
    const seaGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, Math.max(w, h) * 0.78);
    seaGrad.addColorStop(0, "#194a69");
    seaGrad.addColorStop(0.55, "#11354d");
    seaGrad.addColorStop(1, "#091e2e");
    ctx.fillStyle = seaGrad;
    ctx.fillRect(0, 0, w, h);

    // Volumetric ocean swells (shaded troughs + sunlit wave crests + subtle whitecaps)
    state.waveTime = (state.waveTime || 0) + 0.022 * (0.6 + state.shipSpeed / 10);
    const t = state.waveTime;
    const swellSpacing = 32;
    const swellPhase = (t * 14) % swellSpacing;

    ctx.save();
    for (let baseY = -swellSpacing * 2 + swellPhase; baseY < h + swellSpacing * 2; baseY += swellSpacing) {
      // Shaded wave body (trough-to-crest volume)
      ctx.beginPath();
      for (let x = 0; x <= w; x += 18) {
        const wy =
          baseY +
          Math.sin(x * 0.018 + t * 0.9 + baseY * 0.02) * 7.5 +
          Math.cos(x * 0.041 - t * 0.65 + baseY * 0.03) * 3.5;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.lineTo(w, baseY + swellSpacing * 0.72);
      ctx.lineTo(0, baseY + swellSpacing * 0.72);
      ctx.closePath();

      const waveGrad = ctx.createLinearGradient(0, baseY - 10, 0, baseY + swellSpacing * 0.72);
      waveGrad.addColorStop(0, "rgba(186, 230, 253, 0.13)");
      waveGrad.addColorStop(0.32, "rgba(56, 189, 248, 0.04)");
      waveGrad.addColorStop(0.75, "rgba(4, 18, 30, 0.28)");
      waveGrad.addColorStop(1, "rgba(4, 18, 30, 0)");
      ctx.fillStyle = waveGrad;
      ctx.fill();

      // Sunlit volumetric crest specular ridge
      ctx.strokeStyle = "rgba(224, 242, 254, 0.16)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 18) {
        const wy =
          baseY +
          Math.sin(x * 0.018 + t * 0.9 + baseY * 0.02) * 7.5 +
          Math.cos(x * 0.041 - t * 0.65 + baseY * 0.03) * 3.5;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.stroke();

      // Subtle secondary cross-swell highlight
      ctx.strokeStyle = "rgba(125, 211, 252, 0.07)";
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 24) {
        const wy2 = baseY + 11 + Math.sin(x * 0.03 - t * 1.1 + baseY * 0.05) * 4.5;
        if (x === 0) ctx.moveTo(x, wy2);
        else ctx.lineTo(x, wy2);
      }
      ctx.stroke();
    }
    ctx.restore();

    // 2. Crisp Wind Lines across the ocean
    const awaRad = (res.normAwa * Math.PI) / 180;
    const flowUx = -Math.sin(awaRad);
    const flowUy = Math.cos(awaRad);
    const speedFactor = 0.0028 * (state.speed / 8);

    ctx.save();
    ctx.lineCap = "round";
    for (const p of state.particles) {
      p.x = (p.x + flowUx * speedFactor + 1) % 1;
      p.y = (p.y + flowUy * speedFactor + 1) % 1;
      const px = p.x * w;
      const py = p.y * h;
      const ex = px + flowUx * p.len;
      const ey = py + flowUy * p.len;
      const lineGrad = ctx.createLinearGradient(px, py, ex, ey);
      lineGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
      lineGrad.addColorStop(0.55, `rgba(241, 245, 249, ${p.alpha})`);
      lineGrad.addColorStop(1, `rgba(255, 255, 255, ${Math.min(0.85, p.alpha + 0.2)})`);
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
    ctx.restore();

    // 3. Subtle Compass Ring
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.20)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, compassR, 0, Math.PI * 2);
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 15) {
      const a = ((deg - 90) * Math.PI) / 180;
      const isMajor = deg % 45 === 0;
      const r1 = compassR - (isMajor ? 8 : 4);
      const r2 = compassR + 2;
      ctx.strokeStyle = isMajor ? "rgba(255, 255, 255, 0.48)" : "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = isMajor ? 1.4 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.stroke();

      if (deg % 90 === 0) {
        ctx.fillStyle = deg === 0 ? "#e2e8f0" : "rgba(226, 232, 240, 0.78)";
        ctx.font = "600 10.5px Inter, Segoe UI, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lbl = deg === 0 ? "BOW 0°" : `${deg}°`;
        ctx.fillText(lbl, cx + Math.cos(a) * (compassR + 18), cy + Math.sin(a) * (compassR + 18));
      }
    }
    ctx.restore();

    // 4. Kelvin Ship Wake & Bow Wave
    const hullLen = Math.min(compassR * 1.16, 174);
    const hullW = hullLen * 0.30;
    const wakeStrength = Math.min(1, 0.35 + state.shipSpeed / 18);

    ctx.save();
    // Stern foam wash
    const washGrad = ctx.createLinearGradient(cx, cy + hullLen * 0.46, cx, cy + hullLen * 1.18);
    washGrad.addColorStop(0, `rgba(241, 245, 249, ${0.32 * wakeStrength})`);
    washGrad.addColorStop(0.5, `rgba(224, 242, 254, ${0.14 * wakeStrength})`);
    washGrad.addColorStop(1, "rgba(224, 242, 254, 0)");
    ctx.fillStyle = washGrad;
    ctx.beginPath();
    ctx.moveTo(cx - hullW * 0.45, cy + hullLen * 0.48);
    ctx.lineTo(cx - hullW * 1.35, cy + hullLen * 1.18);
    ctx.lineTo(cx + hullW * 1.35, cy + hullLen * 1.18);
    ctx.lineTo(cx + hullW * 0.45, cy + hullLen * 0.48);
    ctx.closePath();
    ctx.fill();

    // Kelvin V-wake arms
    ctx.strokeStyle = `rgba(248, 250, 252, ${0.28 * wakeStrength})`;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx - hullW * 0.25, cy - hullLen * 0.45);
    ctx.quadraticCurveTo(cx - hullW * 1.1, cy + hullLen * 0.15, cx - hullW * 2.1, cy + hullLen * 1.05);
    ctx.moveTo(cx + hullW * 0.25, cy - hullLen * 0.45);
    ctx.quadraticCurveTo(cx + hullW * 1.1, cy + hullLen * 0.15, cx + hullW * 2.1, cy + hullLen * 1.05);
    ctx.stroke();
    ctx.restore();

    // 5. Realistic Modelled Ship Hull (3D-shaded top-down)
    ctx.save();
    ctx.translate(cx, cy);

    const traceHull = (scale = 1) => {
      ctx.beginPath();
      ctx.moveTo(0, -hullLen * 0.56 * scale);
      ctx.bezierCurveTo(hullW * 0.72 * scale, -hullLen * 0.34 * scale, hullW * 0.94 * scale, -hullLen * 0.05 * scale, hullW * 0.86 * scale, hullLen * 0.44 * scale);
      ctx.lineTo(hullW * 0.56 * scale, hullLen * 0.50 * scale);
      ctx.lineTo(-hullW * 0.56 * scale, hullLen * 0.50 * scale);
      ctx.lineTo(-hullW * 0.86 * scale, hullLen * 0.44 * scale);
      ctx.bezierCurveTo(-hullW * 0.94 * scale, -hullLen * 0.05 * scale, -hullW * 0.72 * scale, -hullLen * 0.34 * scale, 0, -hullLen * 0.56 * scale);
      ctx.closePath();
    };

    // Hull shadow on water
    ctx.save();
    ctx.translate(5, 7);
    traceHull(1.01);
    ctx.fillStyle = "rgba(5, 18, 28, 0.42)";
    ctx.fill();
    ctx.restore();

    // Outer hull shell (dark marine steel)
    traceHull(1);
    const hullGrad = ctx.createLinearGradient(-hullW, 0, hullW, 0);
    hullGrad.addColorStop(0, "#1e293b");
    hullGrad.addColorStop(0.35, "#334155");
    hullGrad.addColorStop(0.75, "#475569");
    hullGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = hullGrad;
    ctx.fill();
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Main shaded deck inside bulwarks
    traceHull(0.89);
    const deckGrad = ctx.createLinearGradient(-hullW * 0.7, -hullLen * 0.4, hullW * 0.7, hullLen * 0.4);
    deckGrad.addColorStop(0, "#cbd5e1");
    deckGrad.addColorStop(0.5, "#94a3b8");
    deckGrad.addColorStop(1, "#64748b");
    ctx.fillStyle = deckGrad;
    ctx.fill();
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Forecastle raised deck at bow
    ctx.fillStyle = "#e2e8f0";
    ctx.beginPath();
    ctx.moveTo(0, -hullLen * 0.49);
    ctx.bezierCurveTo(hullW * 0.52, -hullLen * 0.34, hullW * 0.64, -hullLen * 0.24, hullW * 0.66, -hullLen * 0.22);
    ctx.lineTo(-hullW * 0.66, -hullLen * 0.22);
    ctx.bezierCurveTo(-hullW * 0.64, -hullLen * 0.24, -hullW * 0.52, -hullLen * 0.34, 0, -hullLen * 0.49);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Cargo hatch covers (3D beveled)
    const drawHatch = (hx, hy, hw, hh) => {
      ctx.fillStyle = "#475569";
      ctx.fillRect(hx + 1.5, hy + 1.5, hw, hh);
      const hg = ctx.createLinearGradient(hx, hy, hx + hw, hy + hh);
      hg.addColorStop(0, "#94a3b8");
      hg.addColorStop(1, "#64748b");
      ctx.fillStyle = hg;
      ctx.fillRect(hx, hy, hw, hh);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 0.8;
      ctx.strokeRect(hx, hy, hw, hh);
    };
    drawHatch(-hullW * 0.48, -hullLen * 0.18, hullW * 0.96, hullLen * 0.15);
    drawHatch(-hullW * 0.48, hullLen * 0.04, hullW * 0.96, hullLen * 0.17);

    // Aft Bridge Superstructure (white marine cabin + dark tinted windows + funnel)
    const brW = hullW * 1.12;
    const brH = hullLen * 0.18;
    const brY = hullLen * 0.25;
    ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
    ctx.fillRect(-brW * 0.48 + 3, brY + 3, brW * 0.96, brH);
    ctx.fillStyle = "#f8fafc";
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 1;
    ctx.fillRect(-brW * 0.48, brY, brW * 0.96, brH);
    ctx.strokeRect(-brW * 0.48, brY, brW * 0.96, brH);

    // Bridge wing & wheelhouse roof
    ctx.fillStyle = "#e2e8f0";
    ctx.fillRect(-brW * 0.56, brY + 2, brW * 1.12, brH * 0.34);
    ctx.strokeRect(-brW * 0.56, brY + 2, brW * 1.12, brH * 0.34);
    // Dark wheelhouse windows strip
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(-brW * 0.42, brY + 1, brW * 0.84, 3);
    // Funnel / radar mast
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.arc(0, brY + brH * 0.72, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Sail Pedestal / Turntable Ring on Deck
    const mastY = -hullLen * 0.03;
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.arc(0, mastY, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // 6. Modelled Rigid Wing Sail (Wortmann FX 76-100 with 3D shading & deck shadow)
    const sailX = cx;
    const sailY = cy - hullLen * 0.03;
    const sailChordPx = 48 + state.chord * 10;

    const leCompassDeg = res.normAwa - res.tack * state.aoa;
    const leCanvasAngle = ((leCompassDeg - 90) * Math.PI) / 180;

    const drawAirfoilPath = (ox, oy) => {
      ctx.save();
      ctx.translate(sailX + ox, sailY + oy);
      ctx.rotate(leCanvasAngle + Math.PI);
      const scaleX = sailChordPx;
      const scaleY = sailChordPx * 1.42;
      ctx.beginPath();
      state.coords.forEach(([xc, yc], idx) => {
        const px = (xc - 0.35) * scaleX;
        const py = yc * scaleY;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.restore();
    };

    // Sail shadow on deck/water
    drawAirfoilPath(7, 9);
    ctx.fillStyle = "rgba(15, 23, 42, 0.34)";
    ctx.fill();

    // 3D-shaded composite wing sail
    ctx.save();
    ctx.translate(sailX, sailY);
    ctx.rotate(leCanvasAngle + Math.PI);
    const scaleX = sailChordPx;
    const scaleY = sailChordPx * 1.42;
    const sailGrad = ctx.createLinearGradient(-0.35 * scaleX, -0.1 * scaleY, 0.65 * scaleX, 0.1 * scaleY);
    sailGrad.addColorStop(0, "#ffffff");
    sailGrad.addColorStop(0.45, "#f1f5f9");
    sailGrad.addColorStop(1, "#cbd5e1");

    ctx.fillStyle = sailGrad;
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    state.coords.forEach(([xc, yc], idx) => {
      const px = (xc - 0.35) * scaleX;
      const py = yc * scaleY;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Internal chord/spar line & mast cap
    ctx.strokeStyle = "rgba(71, 85, 105, 0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-0.32 * scaleX, 0);
    ctx.lineTo(0.60 * scaleX, 0);
    ctx.stroke();

    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.arc(0, 0, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 7. Draggable Wind Source Handle
    const windSrcX = cx + Math.sin(awaRad) * compassR;
    const windSrcY = cy - Math.cos(awaRad) * compassR;
    drawArrow(
      ctx,
      windSrcX, windSrcY,
      cx + Math.sin(awaRad) * (compassR - 56),
      cy - Math.cos(awaRad) * (compassR - 56),
      "#e2e8f0", 2.5, 9, `${state.speed.toFixed(1)} m/s`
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

    // 8. Force Vectors from Sail Center
    const vecScale = 95 / Math.max(1.2, Math.hypot(res.cl, res.cd));
    const dragPx = res.cd * vecScale * 4.5;
    const dragTipX = sailX + flowUx * Math.min(55, Math.max(12, dragPx));
    const dragTipY = sailY + flowUy * Math.min(55, Math.max(12, dragPx));
    drawArrow(ctx, sailX, sailY, dragTipX, dragTipY, "#f87171", 2.2, 8, "D");

    const liftUx = res.tack === 1 ? -flowUy : flowUy;
    const liftUy = res.tack === 1 ? flowUx : -flowUx;
    const liftLen = Math.min(110, res.cl * vecScale);
    drawArrow(ctx, sailX, sailY, sailX + liftUx * liftLen, sailY + liftUy * liftLen, "#38bdf8", 2.6, 9, "L");

    const thrustLen = Math.max(-90, Math.min(115, res.ct * vecScale));
    if (Math.abs(thrustLen) > 4) {
      drawArrow(ctx, sailX, sailY, sailX, sailY - thrustLen, "#4ade80", 3.0, 10, "T");
    }

    const sideLen = Math.max(-105, Math.min(105, res.cs * vecScale));
    if (Math.abs(sideLen) > 4) {
      drawArrow(ctx, sailX, sailY, sailX + sideLen, sailY, "#cbd5e1", 2.0, 8, "S");
    }

    if (res.thrustN > 0) {
      drawArrow(
        ctx,
        cx, cy - hullLen * 0.60,
        cx, cy - hullLen * 0.60 - Math.min(40, 12 + res.ct * 22),
        "#4ade80", 2.8, 9
      );
    }

    canvas._compass = { cx, cy, compassR };
  }

  // ---------- Analytical Charts ----------
  function drawLineChart(canvasId, seriesList, opts) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || canvas.offsetParent === null) return;
    const { ctx, w, h } = prepCanvas(canvas);
    ctx.clearRect(0, 0, w, h);

    const pad = { l: 48, r: 18, t: 22, b: 34 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const { xMin, xMax, yMin, yMax, xLabel, cursorX, xTicks = 5, yTicks = 5 } = opts;
    const mapX = x => pad.l + ((x - xMin) / (xMax - xMin)) * pw;
    const mapY = y => pad.t + ph - ((y - yMin) / (yMax - yMin || 1)) * ph;

    ctx.strokeStyle = "#dfd2be";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#78604b";
    ctx.font = "500 10.5px Inter, sans-serif";

    for (let i = 0; i <= yTicks; i++) {
      const yVal = yMin + (i / yTicks) * (yMax - yMin);
      const py = mapY(yVal);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(w - pad.r, py);
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(Math.abs(yMax - yMin) < 0.2 ? yVal.toFixed(3) : yVal.toFixed(2).replace(/\.00$/, ""), pad.l - 7, py);
    }

    for (let i = 0; i <= xTicks; i++) {
      const xVal = xMin + (i / xTicks) * (xMax - xMin);
      const px = mapX(xVal);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, h - pad.b);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(xVal.toFixed(0), px, h - pad.b + 6);
    }

    ctx.fillStyle = "#64748b";
    ctx.textAlign = "center";
    ctx.fillText(xLabel, pad.l + pw / 2, h - 13);

    if (yMin < 0 && yMax > 0) {
      ctx.strokeStyle = "#cbd5e1";
      ctx.beginPath();
      ctx.moveTo(pad.l, mapY(0));
      ctx.lineTo(w - pad.r, mapY(0));
      ctx.stroke();
    }

    for (const s of seriesList) {
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2.2;
      if (s.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      s.points.forEach((pt, idx) => {
        const px = mapX(pt.x);
        const py = mapY(pt.y);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (cursorX !== undefined) {
      const cx = mapX(cursorX);
      ctx.save();
      ctx.strokeStyle = "#5c4938";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, pad.t);
      ctx.lineTo(cx, h - pad.b);
      ctx.stroke();
      ctx.restore();

      for (const s of seriesList) {
        if (s.cursorY !== undefined) {
          ctx.fillStyle = s.color;
          ctx.beginPath();
          ctx.arc(cx, mapY(s.cursorY), 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    let lx = pad.l + 6;
    let ly = pad.t + 2;
    ctx.font = "600 10.5px Inter, sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    for (const s of seriesList) {
      const txt = `● ${s.label}`;
      const tw = ctx.measureText(txt).width;
      if (lx + tw > w - pad.r && lx > pad.l + 6) {
        lx = pad.l + 6;
        ly += 14;
      }
      ctx.fillStyle = s.color;
      ctx.fillText(txt, lx, ly);
      lx += tw + 12;
    }
  }

  function renderActiveCharts(res) {
    const aoas = Array.from({ length: 31 }, (_, i) => i * 0.5);
    const ptsLD = [];
    const ptsThrust = [];
    const ptsPower = [];

    for (const a of aoas) {
      const r = computeAero(state.speed, a, state.awa, state.chord, state.span, state.shipSpeed, state.autoTack);
      ptsLD.push({ x: a, y: r.ld });
      ptsThrust.push({ x: a, y: r.thrustN });
      ptsPower.push({ x: a, y: r.powerKW });
    }

    if (state.activeTab === "ld") {
      const ldMax = Math.max(20, ...ptsLD.map(p => p.y)) * 1.08;
      drawLineChart("chartLD", [
        { label: "L/D Ratio", color: "#9a3412", points: ptsLD, cursorY: res.ld }
      ], { xMin: 0, xMax: 15, yMin: 0, yMax: ldMax, xLabel: "Angle of Attack (deg)", cursorX: state.aoa, xTicks: 5, yTicks: 5 });
    }

    if (state.activeTab === "thrust") {
      const minT = Math.min(0, ...ptsThrust.map(p => p.y));
      const maxT = Math.max(100, ...ptsThrust.map(p => p.y)) * 1.1;
      drawLineChart("chartThrust", [
        { label: "Forward Thrust (N)", color: "#3f6212", points: ptsThrust, cursorY: res.thrustN }
      ], { xMin: 0, xMax: 15, yMin: minT, yMax: maxT, xLabel: "Angle of Attack (deg)", cursorX: state.aoa, xTicks: 5, yTicks: 5 });

      const ptsThrustAWA = [];
      for (let deg = 0; deg <= 360; deg += 5) {
        const r = computeAero(state.speed, state.aoa, deg, state.chord, state.span, state.shipSpeed, state.autoTack);
        ptsThrustAWA.push({ x: deg, y: r.thrustN });
      }
      const minTA = Math.min(0, ...ptsThrustAWA.map(p => p.y));
      const maxTA = Math.max(100, ...ptsThrustAWA.map(p => p.y)) * 1.1;
      document.getElementById("titleThrustAWA").innerHTML =
        `Forward Thrust (N) vs AWA (0&deg;&ndash;360&deg;) at AoA = ${state.aoa.toFixed(1)}&deg;`;
      drawLineChart("chartThrustAWA", [
        { label: `Thrust @ AoA ${state.aoa.toFixed(1)}°`, color: "#9a3412", points: ptsThrustAWA, cursorY: res.thrustN }
      ], { xMin: 0, xMax: 360, yMin: minTA, yMax: maxTA, xLabel: "Apparent Wind Angle (deg)", cursorX: res.normAwa, xTicks: 6, yTicks: 5 });
    }

    if (state.activeTab === "power") {
      const minP = Math.min(0, ...ptsPower.map(p => p.y));
      const maxP = Math.max(1, ...ptsPower.map(p => p.y)) * 1.1;
      drawLineChart("chartPower", [
        { label: "Aerodynamic Power (kW)", color: "#b45309", points: ptsPower, cursorY: res.powerKW }
      ], { xMin: 0, xMax: 15, yMin: minP, yMax: maxP, xLabel: "Angle of Attack (deg)", cursorX: state.aoa, xTicks: 5, yTicks: 5 });

      const ptsPowerAWA = [];
      for (let deg = 0; deg <= 360; deg += 5) {
        const r = computeAero(state.speed, state.aoa, deg, state.chord, state.span, state.shipSpeed, state.autoTack);
        ptsPowerAWA.push({ x: deg, y: r.powerKW });
      }
      const minPA = Math.min(0, ...ptsPowerAWA.map(p => p.y));
      const maxPA = Math.max(1, ...ptsPowerAWA.map(p => p.y)) * 1.1;
      document.getElementById("titlePowerAWA").innerHTML =
        `Aerodynamic Power (kW) vs AWA (0&deg;&ndash;360&deg;) at AoA = ${state.aoa.toFixed(1)}&deg;`;
      drawLineChart("chartPowerAWA", [
        { label: `Power @ AoA ${state.aoa.toFixed(1)}°`, color: "#9a3412", points: ptsPowerAWA, cursorY: res.powerKW }
      ], { xMin: 0, xMax: 360, yMin: minPA, yMax: maxPA, xLabel: "Apparent Wind Angle (deg)", cursorX: res.normAwa, xTicks: 6, yTicks: 5 });
    }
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
    document.getElementById("barCL").style.transform = `scaleX(${Math.min(1, Math.max(0, res.cl / 1.4))})`;

    document.getElementById("kpiCD").textContent = res.cd.toFixed(4);
    document.getElementById("kpiCDNote").textContent = `Drag: ${res.dragN.toFixed(1)} N`;
    document.getElementById("barCD").style.transform = `scaleX(${Math.min(1, Math.max(0, res.cd / 0.08))})`;

    document.getElementById("kpiLD").textContent = res.ld.toFixed(2);
    document.getElementById("barLD").style.transform = `scaleX(${Math.min(1, Math.max(0, res.ld / 56))})`;

    document.getElementById("kpiCT").textContent = res.ct.toFixed(3);
    document.getElementById("kpiCS").innerHTML = `Side C<sub>S</sub>: ${res.cs.toFixed(3)}`;
    document.getElementById("barCT").style.transform = `scaleX(${Math.min(1, Math.max(0, res.ct / 1.4))})`;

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

    renderActiveCharts(res);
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

    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-pane").forEach(p => p.classList.toggle("active", p.id === `pane-${state.activeTab}`));
        updateAll();
      });
    });

    const arena = document.getElementById("arenaCanvas");
    const updateAWAFromPointer = e => {
      const rect = arena.getBoundingClientRect();
      const comp = arena._compass;
      if (!comp) return;
      const x = e.clientX - rect.left - comp.cx;
      const y = e.clientY - rect.top - comp.cy;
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
    initArenaParticles();
    bindEvents();
    updateAll();
    requestAnimationFrame(animate);
  }

  init();
})();
