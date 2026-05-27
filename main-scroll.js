(function () {
  "use strict";

  const canvas = document.getElementById("field");
  const ctx = canvas.getContext("2d", { alpha: false });

  const VIEWBOX = { x: 0, y: 0, width: 1544.17, height: 1080 };
  const DPR_LIMIT = 1.5;
  const BLUE = "#58a8ff";
  const WHITE = "#eff8ff";
  const targetPalette = [BLUE, WHITE, BLUE];

  const settings = {
    particleCount: 760,
    mobileParticleCount: 520,
    damping: 0.9,
    spring: 0.038,
    waterX: 2.4,
    waterY: 3.4,
    looseDrift: 34,
    pointerRadius: 160,
    pointerLift: 32,
    transitionEase: 1.12,
    formedHoldRatio: 2,
    scrollEase: 0.075
  };

  let dpr = 1;
  let fit = { scale: 1, ox: 0, oy: 0 };
  let particles = [];
  let targetBounds = null;
  let targetCenter = { x: VIEWBOX.width * 0.5, y: VIEWBOX.height * 0.5 };
  let scrollTarget = 0;
  let scrollState = 0;
  let scrollVelocity = 0;
  let lastScrollY = window.scrollY;
  let lastTime = performance.now();
  let statusMessage = "";
  let pointer = {
    x: VIEWBOX.width * 0.5,
    y: VIEWBOX.height * 0.5,
    inside: false
  };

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

  const rand = mulberry32(43129);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, DPR_LIMIT);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);

    const viewportW = canvas.width / dpr;
    const viewportH = canvas.height / dpr;
    const viewportAspect = viewportW / viewportH;
    const viewAspect = VIEWBOX.width / VIEWBOX.height;
    const containScale = Math.min(viewportW / VIEWBOX.width, viewportH / VIEWBOX.height);
    const coverWidthScale = viewportW / VIEWBOX.width;
    const scale = (viewportAspect >= viewAspect ? coverWidthScale * 1.02 : containScale * 0.98);
    fit = {
      scale,
      ox: (viewportW - VIEWBOX.width * scale) * 0.5,
      oy: (viewportH - VIEWBOX.height * scale) * 0.5
    };
    updateScrollTarget();
  }

  function screenToSvg(clientX, clientY) {
    return {
      x: (clientX - fit.ox) / fit.scale,
      y: (clientY - fit.oy) / fit.scale
    };
  }

  async function loadSvg(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error("No se pudo cargar " + path);
    const text = await response.text();
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.querySelector("svg");
    if (!svg) throw new Error("SVG invalido: " + path);
    return svg;
  }

  function parseViewBox(svg) {
    const value = svg.getAttribute("viewBox");
    if (!value) return VIEWBOX;
    const nums = value.trim().split(/[\s,]+/).map(Number);
    if (nums.length !== 4 || nums.some(Number.isNaN)) return VIEWBOX;
    return { x: nums[0], y: nums[1], width: nums[2], height: nums[3] };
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
    if (className.includes("st2") || className.includes("st3")) return WHITE;
    if (className.includes("st0")) return BLUE;
    return BLUE;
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
    )}, ${clamp(alpha, 0, 1)})`;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(edge0, edge1, value) {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function angleDelta(from, to) {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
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

  function collectFilledTargets(svg, amount) {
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

    for (const el of Array.from(mounted.querySelectorAll("polygon"))) {
      const points = parsePolygonPoints(el.getAttribute("points"));
      if (points.length < 3) continue;

      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        box = null;
      }
      if (!box) continue;

      shapes.push({
        type: "polygon",
        points,
        box,
        color: getElementColor(el)
      });
      boxes.push(box);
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
      x: minX + targetBounds.width * 0.5,
      y: minY + targetBounds.height * 0.5
    };

    const candidates = [];
    const targetSamples = amount * 8;
    const aspect = targetBounds.width / targetBounds.height;
    const baseCols = Math.ceil(Math.sqrt(targetSamples * aspect));
    const baseRows = Math.ceil(targetSamples / baseCols);

    for (let pass = 0; candidates.length < amount && pass < 4; pass += 1) {
      const cols = baseCols + pass * 9;
      const rows = baseRows + pass * 5;
      const cellW = targetBounds.width / cols;
      const cellH = targetBounds.height / rows;

      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          const x = minX + ((col + 0.18 + rand() * 0.64) / cols) * targetBounds.width;
          const y = minY + ((row + 0.18 + rand() * 0.64) / rows) * targetBounds.height;
          const shape = findFilledShape(shapes, x, y);

          if (shape) {
            candidates.push({
              x,
              y,
              angle: 0,
              width: clamp(cellW * 0.82, 4.2, 7.4),
              height: clamp(cellH * 0.72, 3.4, 6.2),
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
          width: clamp((targetBounds.width / baseCols) * 0.82, 4.2, 7.4),
          height: clamp((targetBounds.height / baseRows) * 0.72, 3.4, 6.2),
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

  function getParticleBudget() {
    return window.innerWidth < 760 ? settings.mobileParticleCount : settings.particleCount;
  }

  function buildParticles(sources, wbaTargets) {
    const count = wbaTargets.length;
    const field = makeFieldTargets(count);
    const home = makeHomeTargets(sources, count);
    const wave = makeWaveTargets(count);
    const sides = makeSideTargets(count);
    const stream = makeStreamTargets(count);
    const finalWba = makeFinalWbaTargets(wbaTargets);
    const stages = [field, wbaTargets, home, wave, sides, stream, finalWba];

    return field.map((start, index) => ({
      x: start.x + (rand() - 0.5) * 8,
      y: start.y + (rand() - 0.5) * 8,
      vx: 0,
      vy: 0,
      hover: 0,
      phase: rand() * Math.PI * 2,
      spin: (rand() - 0.5) * 0.012,
      stages: stages.map((stage) => stage[index])
    }));
  }

  function makeFieldTargets(count) {
    const targets = [];
    const cols = Math.ceil(Math.sqrt(count * (VIEWBOX.width / VIEWBOX.height)));
    const rows = Math.ceil(count / cols);
    const marginX = 24;
    const marginY = 28;
    const usableW = VIEWBOX.width - marginX * 2;
    const usableH = VIEWBOX.height - marginY * 2;

    for (let i = 0; i < count; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cellX = usableW / cols;
      const cellY = usableH / rows;
      const drift = Math.sin(i * 12.989) * 43758.5453;
      const jitterA = drift - Math.floor(drift);
      const jitterB = Math.sin(i * 78.233) * 24634.6345;
      const jitterY = jitterB - Math.floor(jitterB);

      targets.push({
        x: marginX + (col + 0.5 + (jitterA - 0.5) * 0.88) * cellX,
        y: marginY + (row + 0.5 + (jitterY - 0.5) * 0.88) * cellY,
        angle: rand() * Math.PI * 2,
        width: 3.6 + rand() * 4.8,
        height: 1.3 + rand() * 2.6,
        color: BLUE,
        loose: true,
        field: true
      });
    }

    return targets;
  }

  function makeHomeTargets(sources, count) {
    const orderedSources = sources
      .slice()
      .sort((a, b) => Math.atan2(a.y - VIEWBOX.height * 0.5, a.x - VIEWBOX.width * 0.5) - Math.atan2(b.y - VIEWBOX.height * 0.5, b.x - VIEWBOX.width * 0.5));

    const targets = [];
    for (let i = 0; i < count; i += 1) {
      const source = orderedSources[i % orderedSources.length];
      const angle = rand() * Math.PI * 2;
      const radius = Math.pow(rand(), 0.55) * 12;
      const longShard = Math.max(source.width, source.height);
      const shortShard = Math.min(source.width, source.height);
      targets.push({
        x: source.x + Math.cos(angle) * radius,
        y: source.y + Math.sin(angle) * radius,
        angle: rand() * Math.PI * 2,
        width: Math.max(3.2, Math.min(9.5, longShard * (0.34 + rand() * 0.2))),
        height: Math.max(1.3, Math.min(3.8, shortShard * (0.22 + rand() * 0.18))),
        color: source.color
      });
    }
    return targets;
  }

  function makeWaveTargets(count) {
    const targets = [];
    const left = 210;
    const right = VIEWBOX.width - 210;
    for (let i = 0; i < count; i += 1) {
      const t = count <= 1 ? 0 : i / (count - 1);
      const row = i % 7;
      const x = mix(left, right, t);
      const y = VIEWBOX.height * 0.5 + Math.sin(t * Math.PI * 4.5) * 115 + (row - 3) * 11;
      targets.push({
        x,
        y,
        angle: Math.sin(t * Math.PI * 3) * 0.28,
        width: 7.2,
        height: 2.2,
        color: row % 3 === 0 ? WHITE : BLUE
      });
    }
    return targets;
  }

  function makeSideTargets(count) {
    const targets = [];
    for (let i = 0; i < count; i += 1) {
      const t = count <= 1 ? 0 : i / (count - 1);
      const leftSide = i % 2 === 0;
      const column = Math.floor(i / 2) % 5;
      const x = leftSide ? 185 + column * 31 + rand() * 18 : VIEWBOX.width - 185 - column * 31 - rand() * 18;
      const y = 145 + ((t * 7.5) % 1) * 790 + Math.sin(i * 0.19) * 34;
      targets.push({
        x,
        y,
        angle: leftSide ? -0.16 : 0.16,
        width: 6.6,
        height: 2.1,
        color: leftSide ? BLUE : WHITE
      });
    }
    return targets;
  }

  function makeStreamTargets(count) {
    const targets = [];
    for (let i = 0; i < count; i += 1) {
      const t = count <= 1 ? 0 : i / (count - 1);
      const band = i % 9;
      targets.push({
        x: VIEWBOX.width * 0.5 + Math.sin(t * Math.PI * 6 + band) * 310,
        y: 90 + t * 910,
        angle: Math.PI * 0.5 + Math.sin(t * Math.PI * 5) * 0.24,
        width: 6.4,
        height: 2.0,
        color: band % 3 === 1 ? WHITE : BLUE
      });
    }
    return targets;
  }

  function makeFinalWbaTargets(wbaTargets) {
    return wbaTargets.map((point, index) => ({
      x: point.x + Math.sin(index * 0.31) * 4,
      y: point.y + Math.cos(index * 0.23) * 3,
      angle: point.angle,
      width: point.width * 1.06,
      height: point.height * 1.04,
      color: point.color
    }));
  }

  function updateScrollTarget() {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    scrollTarget = clamp(window.scrollY / maxScroll, 0, 1);
    scrollVelocity = window.scrollY - lastScrollY;
    lastScrollY = window.scrollY;
  }

  function getCurrentTarget(particle) {
    const maxStage = particle.stages.length - 1;
    const scaled = getTimelineStage(scrollState, maxStage);
    const index = Math.min(maxStage - 1, Math.floor(scaled));
    const local = clamp(scaled - index, 0, 1);
    const eased = smoothstep(0, 1, local);
    const t = Math.pow(eased, settings.transitionEase);
    const a = particle.stages[index];
    const b = particle.stages[index + 1];

    return {
      x: mix(a.x, b.x, t),
      y: mix(a.y, b.y, t),
      angle: a.angle + angleDelta(a.angle, b.angle) * t,
      width: mix(a.width, b.width, t),
      height: mix(a.height, b.height, t),
      colorA: hexToRgb(a.color),
      colorB: hexToRgb(b.color),
      colorT: t,
      loose: (a.loose ? 1 - t : 0) + (b.loose ? t : 0)
    };
  }

  function getTimelineStage(progress, maxStage) {
    const unit = 1 + settings.formedHoldRatio;
    const total = maxStage * unit;
    const position = clamp(progress, 0, 1) * total;
    const segment = Math.min(maxStage - 1, Math.floor(position / unit));
    const local = position - segment * unit;

    if (local <= 1) {
      return segment + local;
    }

    return segment + 1;
  }

  function updateParticles(time, dt) {
    const seconds = time * 0.001;
    const motionScale = reduceMotion.matches ? 0.18 : 1;
    const velocityWake = clamp(Math.abs(scrollVelocity) / 80, 0, 1);
    scrollVelocity *= 0.88;
    scrollState += (scrollTarget - scrollState) * (1 - Math.pow(1 - settings.scrollEase, dt / 16.67));

    for (const particle of particles) {
      const target = getCurrentTarget(particle);
      const structure = 1 - clamp(target.loose, 0, 1);
      const freeMotion = 1 + target.loose * 5.8;
      const waveX =
        Math.sin(seconds * 0.92 + particle.phase + target.y * 0.01) * settings.waterX * freeMotion * motionScale +
        Math.sin(seconds * 1.7 + particle.phase * 1.9) * settings.looseDrift * target.loose * motionScale;
      const waveY =
        Math.cos(seconds * 0.86 + particle.phase + target.x * 0.007) * settings.waterY * freeMotion * motionScale +
        Math.cos(seconds * 1.35 + particle.phase * 1.4) * settings.looseDrift * 0.72 * target.loose * motionScale;
      const wakeX = Math.sin(particle.phase + seconds * 2.4) * 7 * velocityWake;
      const wakeY = Math.cos(particle.phase + seconds * 2.1) * 4 * velocityWake;
      const dxPointer = particle.x - pointer.x;
      const dyPointer = particle.y - pointer.y;
      const pointerDistance = Math.hypot(dxPointer, dyPointer) || 1;
      const pointerField = pointer.inside ? 1 - smoothstep(0, settings.pointerRadius, pointerDistance) : 0;
      const lift = pointerField * pointerField;
      const push = settings.pointerLift * lift * (1 + target.loose * 0.45);
      const pointerX = (dxPointer / pointerDistance) * push + (-dyPointer / pointerDistance) * 9 * lift;
      const pointerY = (dyPointer / pointerDistance) * push - 22 * lift;

      const desiredX = target.x + waveX + wakeX + pointerX;
      const desiredY = target.y + waveY + wakeY + pointerY;
      const spring = mix(settings.spring * 0.42, settings.spring, structure);
      const damping = mix(0.93, settings.damping, structure);
      particle.vx += (desiredX - particle.x) * spring;
      particle.vy += (desiredY - particle.y) * spring;
      particle.vx *= damping;
      particle.vy *= damping;
      particle.x += particle.vx * (dt / 16.67);
      particle.y += particle.vy * (dt / 16.67);
      particle.hover += (lift - particle.hover) * 0.18;
      particle.drawAngle = particle.drawAngle ?? target.angle;
      particle.drawAngle += angleDelta(particle.drawAngle, target.angle) * mix(0.04, 0.18, structure) + particle.spin * (1 + target.loose * 2.2 - velocityWake * 0.5);
      particle.drawWidth = target.width * (1 + particle.hover * 0.85);
      particle.drawHeight = target.height * (1 + particle.hover * 1.25);
      particle.drawColor = rgbaMix(target.colorA, target.colorB, target.colorT, 0.38 + structure * 0.52 + particle.hover * 0.18);
    }
  }

  function drawBackground(time) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const pulse = 0.5 + Math.sin(time * 0.00035 + scrollState * Math.PI) * 0.5;
    const hueShift = scrollState;

    const gradient = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    gradient.addColorStop(0, `rgb(${9 + pulse * 4 + hueShift * 5}, ${15 + pulse * 4}, ${22 + pulse * 5 + hueShift * 4})`);
    gradient.addColorStop(0.58, "#05080b");
    gradient.addColorStop(1, "#020304");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  function drawParticles() {
    ctx.save();
    ctx.setTransform(dpr * fit.scale, 0, 0, dpr * fit.scale, dpr * fit.ox, dpr * fit.oy);
    ctx.globalCompositeOperation = "lighter";

    for (const particle of particles) {
      ctx.save();
      ctx.translate(particle.x, particle.y);
      ctx.rotate(particle.drawAngle || 0);
      ctx.fillStyle = particle.drawColor || "rgba(88, 168, 255, 0.5)";
      ctx.fillRect(-particle.drawWidth * 0.5, -particle.drawHeight * 0.5, particle.drawWidth, particle.drawHeight);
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
    updateParticles(now, dt);
    drawBackground(now);
    drawParticles();
    drawStatus();
    requestAnimationFrame(frame);
  }

  function addEvents() {
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("scroll", updateScrollTarget, { passive: true });
    window.addEventListener(
      "pointermove",
      (event) => {
        pointer = {
          ...screenToSvg(event.clientX, event.clientY),
          inside: true
        };
      },
      { passive: true }
    );
    window.addEventListener("pointerleave", () => {
      pointer.inside = false;
    });
    window.addEventListener("blur", () => {
      pointer.inside = false;
    });
  }

  async function boot() {
    resize();
    addEvents();

    try {
      const [particleSvg, formSvg] = await Promise.all([loadSvg("./particulas.svg"), loadSvg("./FORMA2.svg")]);
      const sources = collectParticleSources(particleSvg);
      if (!sources.length) throw new Error("No se encontraron particulas en particulas.svg");

      const amount = getParticleBudget();
      const wbaTargets = collectFilledTargets(formSvg, amount);
      if (!wbaTargets.length) throw new Error("No se encontro relleno en FORMA2.svg");

      particles = buildParticles(sources, wbaTargets);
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
