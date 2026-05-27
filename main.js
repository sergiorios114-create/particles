(function () {
  "use strict";

  const canvas = document.getElementById("field");
  const ctx = canvas.getContext("2d", { alpha: false });

  const VIEWBOX = { x: 0, y: 0, width: 1544.17, height: 1080 };
  const DPR_LIMIT = 1.5;

  const settings = {
    particleCount: 760,
    mobileParticleCount: 520,
    magnetRadius: 360,
    magnetInnerRadius: 95,
    returnSpring: 0.014,
    magnetSpring: 0.072,
    damping: 0.84,
    waterX: 3.4,
    waterY: 4.6,
    hoverWake: 0.32,
    idleWake: 0.18
  };

  const targetPalette = ["#58a8ff", "#d7efff", "#ff6545"];

  let dpr = 1;
  let fit = { scale: 1, ox: 0, oy: 0 };
  let particles = [];
  let targetPoints = [];
  let targetBounds = null;
  let targetCenter = { x: VIEWBOX.width * 0.5, y: VIEWBOX.height * 0.5 };
  let pointer = {
    x: targetCenter.x,
    y: targetCenter.y,
    px: targetCenter.x,
    py: targetCenter.y,
    active: false,
    inside: false,
    speed: 0
  };
  let magnet = 0;
  let lastTime = performance.now();
  let statusMessage = "";

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  function mulberry32(seed) {
    return function random() {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const rand = mulberry32(91227);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, DPR_LIMIT);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);

    const vw = VIEWBOX.width;
    const vh = VIEWBOX.height;
    const scale = Math.min(canvas.width / dpr / vw, canvas.height / dpr / vh) * 0.94;
    fit = {
      scale,
      ox: (canvas.width / dpr - vw * scale) * 0.5,
      oy: (canvas.height / dpr - vh * scale) * 0.5
    };
  }

  function screenToSvg(clientX, clientY) {
    return {
      x: (clientX - fit.ox) / fit.scale,
      y: (clientY - fit.oy) / fit.scale
    };
  }

  function parseViewBox(svg) {
    const value = svg.getAttribute("viewBox");
    if (!value) return VIEWBOX;
    const nums = value.trim().split(/[\s,]+/).map(Number);
    if (nums.length !== 4 || nums.some(Number.isNaN)) return VIEWBOX;
    return { x: nums[0], y: nums[1], width: nums[2], height: nums[3] };
  }

  async function loadSvg(path) {
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error("No se pudo cargar " + path);
    }
    const text = await response.text();
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.querySelector("svg");
    if (!svg) throw new Error("SVG invalido: " + path);
    return svg;
  }

  function mountSvgForMeasure(svg) {
    const clone = document.importNode(svg, true);
    clone.setAttribute("width", "1544");
    clone.setAttribute("height", "1080");
    clone.style.position = "fixed";
    clone.style.left = "-3000px";
    clone.style.top = "-3000px";
    clone.style.visibility = "hidden";
    clone.style.pointerEvents = "none";
    document.body.appendChild(clone);
    return clone;
  }

  function getElementColor(el) {
    const className = el.getAttribute("class") || "";
    if (className.includes("st2")) return "#fd5d3d";
    if (className.includes("st3")) return "#5a5f5a";
    if (className.includes("st0")) return "#2d86ff";
    return "#55a7ff";
  }

  function collectParticleSources(svg) {
    const mounted = mountSvgForMeasure(svg);
    const elements = Array.from(mounted.querySelectorAll("path, rect, circle, ellipse, polygon, polyline"));
    const viewBox = parseViewBox(svg);
    const sources = [];

    for (const el of elements) {
      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        continue;
      }

      if (!box || box.width <= 0 || box.height <= 0) continue;

      const x = box.x + box.width * 0.5 - viewBox.x;
      const y = box.y + box.height * 0.5 - viewBox.y;
      if (x < -50 || y < -50 || x > VIEWBOX.width + 50 || y > VIEWBOX.height + 50) continue;

      sources.push({
        x,
        y,
        width: box.width,
        height: box.height,
        color: getElementColor(el)
      });
    }

    mounted.remove();
    return sources;
  }

  function parsePolygonPoints(pointsAttr) {
    if (!pointsAttr) return [];
    const nums = pointsAttr.trim().split(/[\s,]+/).map(Number);
    const points = [];
    for (let i = 0; i < nums.length - 1; i += 2) {
      if (!Number.isNaN(nums[i]) && !Number.isNaN(nums[i + 1])) {
        points.push({ x: nums[i], y: nums[i + 1] });
      }
    }
    return points;
  }

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function collectTargetPoints(svg, amount) {
    const mounted = mountSvgForMeasure(svg);
    const shapes = [];
    const boxes = [];

    const pathEls = Array.from(mounted.querySelectorAll("path"));
    for (let index = 0; index < pathEls.length; index += 1) {
      const el = pathEls[index];
      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        continue;
      }

      if (box.width > 0 && box.height > 0) {
        shapes.push({
          type: "path",
          el,
          box,
          color: targetPalette[index % targetPalette.length] || getElementColor(el)
        });
        boxes.push(box);
      }
    }

    const polygonEls = Array.from(mounted.querySelectorAll("polygon"));
    for (const el of polygonEls) {
      const points = parsePolygonPoints(el.getAttribute("points"));
      if (points.length < 3) continue;

      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        box = null;
      }
      if (box) boxes.push(box);
      shapes.push({
        type: "polygon",
        points,
        box,
        color: getElementColor(el)
      });
    }

    if (!shapes.length || !boxes.length) {
      mounted.remove();
      return [];
    }

    const minX = Math.min(...boxes.map((box) => box.x));
    const maxX = Math.max(...boxes.map((box) => box.x + box.width));
    const minY = Math.min(...boxes.map((box) => box.y));
    const maxY = Math.max(...boxes.map((box) => box.y + box.height));
    targetBounds = { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
    targetCenter = {
      x: minX + (maxX - minX) * 0.5,
      y: minY + (maxY - minY) * 0.5
    };

    const candidates = [];
    const targetSamples = amount * 8;
    const aspect = targetBounds.width / targetBounds.height;
    const baseCols = Math.ceil(Math.sqrt(targetSamples * aspect));
    const baseRows = Math.ceil(targetSamples / baseCols);

    for (let pass = 0; candidates.length < amount && pass < 4; pass += 1) {
      const cols = baseCols + pass * 9;
      const rows = baseRows + pass * 5;

      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          const cellW = targetBounds.width / cols;
          const cellH = targetBounds.height / rows;
          const x = minX + ((col + 0.18 + rand() * 0.64) / cols) * targetBounds.width;
          const y = minY + ((row + 0.18 + rand() * 0.64) / rows) * targetBounds.height;
          const shape = findFilledShape(shapes, x, y);

          if (shape) {
            candidates.push({
              x,
              y,
              angle: 0,
              targetW: clamp(cellW * 0.82, 4.2, 7.4),
              targetH: clamp(cellH * 0.72, 3.4, 6.2),
              color: shape.color
            });
          }
        }
      }
    }

    let attempts = amount * 90;
    while (candidates.length < amount && attempts > 0) {
      attempts -= 1;
      const x = minX + rand() * targetBounds.width;
      const y = minY + rand() * targetBounds.height;
      const shape = findFilledShape(shapes, x, y);
      if (shape) {
        candidates.push({
          x,
          y,
          angle: 0,
          targetW: clamp((targetBounds.width / baseCols) * 0.82, 4.2, 7.4),
          targetH: clamp((targetBounds.height / baseRows) * 0.72, 3.4, 6.2),
          color: shape.color
        });
      }
    }

    mounted.remove();
    return thinTargets(candidates, amount).sort((a, b) => a.x - b.x || a.y - b.y);
  }

  function findFilledShape(shapes, x, y) {
    for (const shape of shapes) {
      if (!containsBox(shape.box, x, y)) continue;

      if (shape.type === "path" && shape.el.isPointInFill) {
        if (shape.el.isPointInFill(new DOMPoint(x, y))) return shape;
      } else if (shape.type === "polygon" && pointInPolygon(x, y, shape.points)) {
        return shape;
      }
    }

    return null;
  }

  function containsBox(box, x, y) {
    return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
  }

  function pointInPolygon(x, y, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[i];
      const b = points[j];
      const intersects = a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function thinTargets(candidates, amount) {
    if (candidates.length <= amount) return candidates;

    const points = [];
    const step = candidates.length / amount;
    for (let i = 0; i < amount; i += 1) {
      points.push(candidates[Math.floor(i * step)]);
    }
    return points;
  }

  function createParticles(sources, targets) {
    const list = [];
    const total = targets.length;
    const orderedSources = sources
      .slice()
      .sort((a, b) => Math.atan2(a.y - VIEWBOX.height * 0.5, a.x - VIEWBOX.width * 0.5) - Math.atan2(b.y - VIEWBOX.height * 0.5, b.x - VIEWBOX.width * 0.5));

    for (let i = 0; i < total; i += 1) {
      const source = orderedSources[i % orderedSources.length];
      const angle = rand() * Math.PI * 2;
      const radius = Math.pow(rand(), 0.55) * 11;
      const homeX = source.x + Math.cos(angle) * radius;
      const homeY = source.y + Math.sin(angle) * radius;
      const target = targets[i % targets.length];
      const longShard = Math.max(source.width, source.height);
      const shortShard = Math.min(source.width, source.height);

      list.push({
        x: homeX + (rand() - 0.5) * 9,
        y: homeY + (rand() - 0.5) * 9,
        vx: 0,
        vy: 0,
        homeX,
        homeY,
        targetX: target.x,
        targetY: target.y,
        targetAngle: target.angle,
        targetW: target.targetW,
        targetH: target.targetH,
        magnetEase: 0.82 + rand() * 0.18,
        colorRgb: hexToRgb(source.color),
        targetRgb: hexToRgb(target.color),
        width: Math.max(3.6, Math.min(9.5, longShard * (0.34 + rand() * 0.22))),
        height: Math.max(1.35, Math.min(3.8, shortShard * (0.24 + rand() * 0.18))),
        angle: rand() * Math.PI * 2,
        spin: (rand() - 0.5) * 0.012,
        phase: rand() * Math.PI * 2,
        waveScale: 0.45 + rand() * 0.55
      });
    }

    return list;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function smoothstep(edge0, edge1, value) {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  function hexToRgb(hex) {
    const normalized = hex.replace("#", "");
    return {
      r: parseInt(normalized.slice(0, 2), 16),
      g: parseInt(normalized.slice(2, 4), 16),
      b: parseInt(normalized.slice(4, 6), 16)
    };
  }

  function rgbaMix(ca, cb, t, alpha) {
    return `rgba(${Math.round(mix(ca.r, cb.r, t))}, ${Math.round(mix(ca.g, cb.g, t))}, ${Math.round(
      mix(ca.b, cb.b, t)
    )}, ${alpha})`;
  }

  function angleDelta(from, to) {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
  }

  function getParticleBudget() {
    return window.innerWidth < 760 ? settings.mobileParticleCount : settings.particleCount;
  }

  function drawBackground(time) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const pulse = 0.5 + Math.sin(time * 0.00035) * 0.5;

    const gradient = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    gradient.addColorStop(0, `rgb(${9 + pulse * 3}, ${15 + pulse * 3}, ${22 + pulse * 5})`);
    gradient.addColorStop(0.58, "#05080b");
    gradient.addColorStop(1, "#020304");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);

    ctx.globalAlpha = 1;
  }

  function drawCursor(time) {
    if (!pointer.inside || reduceMotion.matches) return;

    const px = pointer.x * fit.scale + fit.ox;
    const py = pointer.y * fit.scale + fit.oy;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = `rgba(91, 164, 255, ${0.16 + magnet * 0.18})`;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.arc(px, py, (22 + Math.sin(time * 0.004) * 3) * (0.7 + magnet * 0.8), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function updateMagnet(dt) {
    const d = targetBounds ? distanceToBounds(pointer, targetBounds) : Math.hypot(pointer.x - targetCenter.x, pointer.y - targetCenter.y);
    const proximity = targetBounds
      ? 1 - smoothstep(0, settings.magnetRadius, d)
      : 1 - smoothstep(settings.magnetInnerRadius, settings.magnetRadius, d);
    const target = pointer.inside ? proximity : 0;
    const rate = target > magnet ? 0.12 : 0.045;
    magnet += (target - magnet) * (1 - Math.pow(1 - rate, dt / 16.67));
  }

  function distanceToBounds(point, bounds) {
    const dx = Math.max(bounds.minX - point.x, 0, point.x - bounds.maxX);
    const dy = Math.max(bounds.minY - point.y, 0, point.y - bounds.maxY);
    return Math.hypot(dx, dy);
  }

  function updateParticles(time, dt) {
    const seconds = time * 0.001;
    const motionScale = reduceMotion.matches ? 0.25 : 1;
    const pointerWake = pointer.inside ? settings.hoverWake : settings.idleWake;

    for (const p of particles) {
      const waveX =
        Math.sin(seconds * 1.12 + p.homeY * 0.012 + p.phase) * settings.waterX * p.waveScale +
        Math.sin(seconds * 0.62 + p.homeX * 0.006 + p.phase * 0.7) * 2.2;
      const waveY =
        Math.cos(seconds * 1.04 + p.homeX * 0.01 + p.phase) * settings.waterY * p.waveScale +
        Math.sin(seconds * 0.74 + p.homeY * 0.007 + p.phase) * 2.4;

      const personalMagnet = magnet * p.magnetEase;
      const dxMouse = p.x - pointer.x;
      const dyMouse = p.y - pointer.y;
      const cursorDistance = Math.hypot(dxMouse, dyMouse) || 1;
      const cursorField = pointer.inside ? 1 - smoothstep(60, 260, cursorDistance) : 0;
      const swirl = cursorField * pointerWake * motionScale;

      const homeX = p.homeX + waveX * motionScale;
      const homeY = p.homeY + waveY * motionScale;
      const targetX = p.targetX + waveX * 0.035;
      const targetY = p.targetY + waveY * 0.035;
      let desiredX = mix(homeX, targetX, personalMagnet);
      let desiredY = mix(homeY, targetY, personalMagnet);

      if (swirl > 0) {
        desiredX += (-dyMouse / cursorDistance) * 24 * swirl + (dxMouse / cursorDistance) * 5 * swirl;
        desiredY += (dxMouse / cursorDistance) * 24 * swirl + (dyMouse / cursorDistance) * 5 * swirl;
      }

      const spring = mix(settings.returnSpring, settings.magnetSpring, personalMagnet);
      p.vx += (desiredX - p.x) * spring;
      p.vy += (desiredY - p.y) * spring;
      p.vx *= settings.damping;
      p.vy *= settings.damping;
      p.x += p.vx * (dt / 16.67);
      p.y += p.vy * (dt / 16.67);
      p.angle += p.spin * (1 - personalMagnet) + (p.vx - p.vy) * 0.0006;
    }
  }

  function drawParticles(time) {
    ctx.save();
    ctx.setTransform(dpr * fit.scale, 0, 0, dpr * fit.scale, dpr * fit.ox, dpr * fit.oy);
    ctx.globalCompositeOperation = "lighter";

    for (const p of particles) {
      const targetMix = clamp(magnet * p.magnetEase, 0, 1);
      const alpha = 0.42 + targetMix * 0.56;
      const color = rgbaMix(p.colorRgb, p.targetRgb, targetMix, alpha);
      const drawAngle = p.angle + angleDelta(p.angle, p.targetAngle) * targetMix + Math.sin(time * 0.001 + p.phase) * 0.04;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(drawAngle);
      ctx.fillStyle = color;

      const w = mix(p.width, p.targetW, targetMix);
      const h = mix(p.height, p.targetH, targetMix);
      ctx.fillRect(-w * 0.5, -h * 0.5, w, h);

      ctx.restore();
    }

    ctx.restore();
  }

  function drawStatus() {
    if (!statusMessage) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#d7e8ff";
    ctx.font = "14px system-ui, sans-serif";
    ctx.fillText(statusMessage, 24, canvas.height / dpr - 28);
  }

  function frame(now) {
    const dt = Math.min(42, now - lastTime);
    lastTime = now;
    updateMagnet(dt);
    updateParticles(now, dt);
    drawBackground(now);
    drawParticles(now);
    drawCursor(now);
    drawStatus();
    requestAnimationFrame(frame);
  }

  function addEvents() {
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", (event) => {
      const pos = screenToSvg(event.clientX, event.clientY);
      pointer.speed = Math.hypot(pos.x - pointer.px, pos.y - pointer.py);
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = pos.x;
      pointer.y = pos.y;
      pointer.active = true;
      pointer.inside = true;
    });
    window.addEventListener("pointerleave", () => {
      pointer.inside = false;
      pointer.active = false;
    });
    window.addEventListener("blur", () => {
      pointer.inside = false;
      pointer.active = false;
    });
  }

  async function boot() {
    resize();
    addEvents();

    try {
      const [particleSvg, formSvg] = await Promise.all([loadSvg("./particulas.svg"), loadSvg("./FORMA2.svg")]);
      const sources = collectParticleSources(particleSvg);
      if (!sources.length) throw new Error("No se encontraron particulas en particulas.svg");

      const targetAmount = getParticleBudget();
      targetPoints = collectTargetPoints(formSvg, targetAmount);
      if (!targetPoints.length) throw new Error("No se encontraron poligonos objetivo en FORMA.svg");

      particles = createParticles(sources, targetPoints);
      pointer.x = targetCenter.x;
      pointer.y = targetCenter.y;
      pointer.px = targetCenter.x;
      pointer.py = targetCenter.y;
      statusMessage = "";
    } catch (error) {
      statusMessage = "Abre este proyecto con un servidor local para cargar los SVG.";
      console.error(error);
      particles = [];
    }

    requestAnimationFrame(frame);
  }

  boot();
})();
