(function () {
  "use strict";

  const canvas = document.getElementById("field");
  const ctx = canvas.getContext("2d", { alpha: false });
  const scenes = document.getElementById("scenes");

  const VIEWBOX = { width: 1544.17, height: 1080 };
  const DPR_LIMIT = 1.5;
  const BLUE = "#58a8ff";
  const WHITE = "#eff8ff";
  const WAVE_LEFT = -36;
  const WAVE_RIGHT = VIEWBOX.width + 36;

  const config = {
    sourceSvg: "./particulas.svg",
    formSvg: "./FORMA2.svg",
    particleCount: 760,
    mobileParticleCount: 520,
    formedHoldRatio: 2,
    transitionEase: 1.12,
    scrollEase: 0.075,
    spring: 0.038,
    damping: 0.9,
    pointerRadius: 160,
    pointerLift: 32
  };

  let dpr = 1;
  let fit = { scale: 1, ox: 0, oy: 0 };
  let particles = [];
  let scrollTarget = 0;
  let scrollState = 0;
  let scrollVelocity = 0;
  let lastScrollY = window.scrollY;
  let lastTime = performance.now();
  let pointer = { x: VIEWBOX.width * 0.5, y: VIEWBOX.height * 0.5, inside: false };
  let statusMessage = "";

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const rand = mulberry32(81367);

  function mulberry32(seed) {
    return function random() {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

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
    const scale = viewportAspect >= viewAspect ? coverWidthScale * 1.02 : containScale * 0.98;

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

  async function fetchText(path, optional) {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) {
      if (optional) return null;
      throw new Error("No se pudo cargar " + path);
    }
    return response.text();
  }

  async function loadSvg(path, optional) {
    const text = await fetchText(path, optional);
    if (!text) return null;
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.querySelector("svg");
    if (!svg && !optional) throw new Error("SVG invalido: " + path);
    return svg;
  }

  function mountSvg(svg) {
    const clone = document.importNode(svg, true);
    clone.setAttribute("width", String(VIEWBOX.width));
    clone.setAttribute("height", String(VIEWBOX.height));
    clone.style.position = "fixed";
    clone.style.left = "-3000px";
    clone.style.top = "-3000px";
    clone.style.visibility = "hidden";
    clone.style.pointerEvents = "none";
    document.body.appendChild(clone);
    return clone;
  }

  function getElementColor(el, index) {
    const className = el.getAttribute("class") || "";
    if (className.includes("st2") || className.includes("st3")) return WHITE;
    return index % 3 === 1 ? WHITE : BLUE;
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

  function parsePoints(pointsAttr) {
    if (!pointsAttr) return [];
    const nums = pointsAttr.trim().split(/[\s,]+/).map(Number);
    const points = [];
    for (let i = 0; i < nums.length - 1; i += 2) {
      if (!Number.isNaN(nums[i]) && !Number.isNaN(nums[i + 1])) points.push({ x: nums[i], y: nums[i + 1] });
    }
    return points;
  }

  function collectParticleSources(svg) {
    const mounted = mountSvg(svg);
    const sources = [];
    const elements = Array.from(mounted.querySelectorAll("path, rect, circle, ellipse, polygon, polyline"));

    for (const el of elements) {
      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        continue;
      }
      if (!box || box.width <= 0 || box.height <= 0) continue;

      sources.push({
        x: box.x + box.width * 0.5,
        y: box.y + box.height * 0.5,
        width: box.width,
        height: box.height,
        color: BLUE
      });
    }

    mounted.remove();
    return sources;
  }

  function collectInstanceTargets(svg, amount, instanceIndex) {
    const mounted = mountSvg(svg);
    const shapes = [];
    const boxes = [];

    for (const [index, el] of Array.from(mounted.querySelectorAll("path")).entries()) {
      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        continue;
      }
      if (box.width <= 0 || box.height <= 0) continue;
      shapes.push({ type: "path", el, box, color: getElementColor(el, index + instanceIndex) });
      boxes.push(box);
    }

    for (const [index, el] of Array.from(mounted.querySelectorAll("polygon")).entries()) {
      const points = parsePoints(el.getAttribute("points"));
      if (points.length < 3) continue;

      let box;
      try {
        box = el.getBBox();
      } catch (error) {
        continue;
      }
      shapes.push({ type: "polygon", points, box, color: getElementColor(el, index + instanceIndex) });
      boxes.push(box);
    }

    if (!shapes.length || !boxes.length) {
      mounted.remove();
      return [];
    }

    const bounds = getBounds(boxes);
    const candidates = sampleFill(shapes, bounds, amount);
    const targets = candidates.length >= amount * 0.45 ? candidates : sampleOutlines(shapes, amount);

    mounted.remove();
    return thinTargets(targets, amount).sort((a, b) => a.x - b.x || a.y - b.y);
  }

  function getBounds(boxes) {
    const minX = Math.min(...boxes.map((box) => box.x));
    const maxX = Math.max(...boxes.map((box) => box.x + box.width));
    const minY = Math.min(...boxes.map((box) => box.y));
    const maxY = Math.max(...boxes.map((box) => box.y + box.height));
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
  }

  function sampleFill(shapes, bounds, amount) {
    const samples = [];
    const targetSamples = amount * 8;
    const cols = Math.ceil(Math.sqrt(targetSamples * (bounds.width / bounds.height)));
    const rows = Math.ceil(targetSamples / cols);
    const cellW = bounds.width / cols;
    const cellH = bounds.height / rows;

    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = bounds.minX + ((col + 0.18 + rand() * 0.64) / cols) * bounds.width;
        const y = bounds.minY + ((row + 0.18 + rand() * 0.64) / rows) * bounds.height;
        const shape = findFilledShape(shapes, x, y);
        if (!shape) continue;

        samples.push({
          x,
          y,
          angle: 0,
          width: clamp(cellW * 0.82, 4.2, 7.4),
          height: clamp(cellH * 0.72, 3.4, 6.2),
          color: shape.color
        });
      }
    }

    return samples;
  }

  function sampleOutlines(shapes, amount) {
    const outlines = [];
    const pathShapes = shapes.filter((shape) => shape.type === "path" && shape.el.getTotalLength);
    const totalLength = pathShapes.reduce((sum, shape) => {
      try {
        shape.length = shape.el.getTotalLength();
      } catch (error) {
        shape.length = 0;
      }
      return sum + shape.length;
    }, 0);

    if (!totalLength) return outlines;

    for (let i = 0; i < amount; i += 1) {
      let cursor = ((i + 0.5) / amount) * totalLength;
      let shape = pathShapes[pathShapes.length - 1];
      for (const candidate of pathShapes) {
        if (cursor <= candidate.length) {
          shape = candidate;
          break;
        }
        cursor -= candidate.length;
      }

      const at = clamp(cursor, 0, shape.length);
      const p = shape.el.getPointAtLength(at);
      const before = shape.el.getPointAtLength(Math.max(0, at - 0.8));
      const after = shape.el.getPointAtLength(Math.min(shape.length, at + 0.8));
      outlines.push({
        x: p.x,
        y: p.y,
        angle: Math.atan2(after.y - before.y, after.x - before.x),
        width: 6.8,
        height: 2.1,
        color: shape.color
      });
    }

    return outlines;
  }

  function findFilledShape(shapes, x, y) {
    for (const shape of shapes) {
      if (x < shape.box.x || x > shape.box.x + shape.box.width || y < shape.box.y || y > shape.box.y + shape.box.height) continue;
      if (shape.type === "path" && shape.el.isPointInFill && shape.el.isPointInFill(new DOMPoint(x, y))) return shape;
      if (shape.type === "polygon" && pointInPolygon(x, y, shape.points)) return shape;
    }
    return null;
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
    const result = [];
    const step = candidates.length / amount;
    for (let i = 0; i < amount; i += 1) result.push(candidates[Math.floor(i * step)]);
    return result;
  }

  function getParticleBudget() {
    return window.innerWidth < 760 ? config.mobileParticleCount : config.particleCount;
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
      const jitterA = fract(Math.sin(i * 12.989) * 43758.5453);
      const jitterB = fract(Math.sin(i * 78.233) * 24634.6345);

      targets.push({
        x: marginX + (col + 0.5 + (jitterA - 0.5) * 0.88) * cellX,
        y: marginY + (row + 0.5 + (jitterB - 0.5) * 0.88) * cellY,
        angle: rand() * Math.PI * 2,
        width: 3.6 + rand() * 4.8,
        height: 1.3 + rand() * 2.6,
        color: BLUE,
        loose: true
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
    const lanesPerPair = 8;
    const pairs = Math.max(1, Math.ceil(count / lanesPerPair));
    const turns = 4.05;
    const amplitude = 146;

    for (let i = 0; i < count; i += 1) {
      const pair = Math.floor(i / lanesPerPair);
      const t = pairs <= 1 ? 0 : pair / (pairs - 1);
      const lane = i % lanesPerPair;
      const phase = t * Math.PI * 2 * turns;
      const strand = lane < 4 ? 1 : -1;
      const strandLane = lane % 4;
      const laneOffset = (strandLane - 1.5) * 7.2;
      const strandY = VIEWBOX.height * 0.5 + Math.sin(phase) * amplitude * strand + laneOffset;

      targets.push({
        x: mix(WAVE_LEFT, WAVE_RIGHT, t) + laneOffset * 0.22,
        y: strandY,
        angle: Math.cos(phase) * strand * 0.64,
        width: 6.7,
        height: 6.7,
        color: strand > 0 ? BLUE : lane % 2 === 0 ? WHITE : BLUE,
        kind: "dna",
        waveT: t,
        waveLane: lane,
        strand,
        turns,
        amplitude
      });
    }
    return targets;
  }

  function makeSideTargets(count) {
    const targets = [];
    const streamCount = Math.max(1, Math.ceil(count / 2));

    for (let i = 0; i < count; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const streamIndex = Math.floor(i / 2);
      const t = streamCount <= 1 ? 0 : streamIndex / (streamCount - 1);
      const ring = streamIndex % 9;
      const jitter = fract(Math.sin((streamIndex + 1) * 41.173) * 18457.217);
      const drift = 0.55 + fract(Math.sin((streamIndex + 1) * 17.731) * 7391.641) * 0.75;
      const phase = t * Math.PI * 8.4 + ring * 0.72 + jitter * 0.5;
      const radius = 58 + ring * 4.2 + jitter * 10;
      const centerX = VIEWBOX.width * 0.5 + side * 350;

      targets.push({
        x: centerX + Math.cos(phase) * radius + Math.sin(t * Math.PI * 7 + ring) * 18,
        y: mix(930, 130, t) + Math.sin(phase * 0.74) * 24,
        angle: phase + Math.PI * 0.5,
        width: 5.8 + rand() * 1.8,
        height: 5.8 + rand() * 1.8,
        color: side < 0 ? BLUE : WHITE,
        kind: "tornado",
        tornadoT: t,
        tornadoSide: side,
        tornadoPhase: phase,
        tornadoRadius: radius,
        tornadoDrift: drift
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

  function fract(value) {
    return value - Math.floor(value);
  }

  function buildParticles(sources, wbaTargets) {
    const count = wbaTargets.length;
    const field = makeFieldTargets(count);
    const home = makeHomeTargets(sources, count);
    const wave = makeWaveTargets(count);
    const sides = makeSideTargets(count);
    const stream = makeStreamTargets(count);
    const finalWba = makeFinalWbaTargets(wbaTargets);
    // Mantiene el mismo timeline de index2; ADN reemplaza la onda sin agregar instancias.
    const stages = [field, wbaTargets, home, wave, sides, stream, finalWba];

    return field.map((start, index) => ({
      x: start.x + (rand() - 0.5) * 8,
      y: start.y + (rand() - 0.5) * 8,
      vx: 0,
      vy: 0,
      hover: 0,
      phase: rand() * Math.PI * 2,
      spin: (rand() - 0.5) * 0.012,
      blobSeed: rand() * Math.PI * 2,
      blobSides: 7 + Math.floor(rand() * 4),
      blobPulse: 0.65 + rand() * 0.85,
      stages: stages.map((stage) => stage[index] || field[index])
    }));
  }

  function updateSceneSections(stageCount) {
    scenes.textContent = "";
    for (let i = 0; i < stageCount; i += 1) {
      const section = document.createElement("section");
      section.className = "scroll-scene";
      section.setAttribute("aria-label", "Escena " + (i + 1));
      scenes.appendChild(section);
    }
  }

  function updateScrollTarget() {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    scrollTarget = clamp(window.scrollY / maxScroll, 0, 1);
    scrollVelocity = window.scrollY - lastScrollY;
    lastScrollY = window.scrollY;
  }

  function getTimelineStage(progress, maxStage) {
    const unit = 1 + config.formedHoldRatio;
    const total = maxStage * unit;
    const position = clamp(progress, 0, 1) * total;
    const segment = Math.min(maxStage - 1, Math.floor(position / unit));
    const local = position - segment * unit;
    return segment + (local <= 1 ? local : 1);
  }

  function getCurrentTarget(particle) {
    const maxStage = particle.stages.length - 1;
    const scaled = getTimelineStage(scrollState, maxStage);
    const index = Math.min(maxStage - 1, Math.floor(scaled));
    const local = clamp(scaled - index, 0, 1);
    const t = Math.pow(smoothstep(0, 1, local), config.transitionEase);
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
      loose: (a.loose ? 1 - t : 0) + (b.loose ? t : 0),
      wave: (a.kind === "dna" ? 1 - t : 0) + (b.kind === "dna" ? t : 0),
      waveT: mix(a.waveT ?? 0, b.waveT ?? a.waveT ?? 0, t),
      waveLane: mix(a.waveLane ?? 0, b.waveLane ?? a.waveLane ?? 0, t),
      strand: mix(a.strand ?? 0, b.strand ?? a.strand ?? 0, t),
      turns: mix(a.turns ?? 4.05, b.turns ?? a.turns ?? 4.05, t),
      amplitude: mix(a.amplitude ?? 146, b.amplitude ?? a.amplitude ?? 146, t),
      tornado: (a.kind === "tornado" ? 1 - t : 0) + (b.kind === "tornado" ? t : 0),
      tornadoT: mix(a.tornadoT ?? b.tornadoT ?? 0, b.tornadoT ?? a.tornadoT ?? 0, t),
      tornadoSide: mix(a.tornadoSide ?? b.tornadoSide ?? 1, b.tornadoSide ?? a.tornadoSide ?? 1, t),
      tornadoPhase: mix(a.tornadoPhase ?? b.tornadoPhase ?? 0, b.tornadoPhase ?? a.tornadoPhase ?? 0, t),
      tornadoRadius: mix(a.tornadoRadius ?? b.tornadoRadius ?? 56, b.tornadoRadius ?? a.tornadoRadius ?? 56, t),
      tornadoDrift: mix(a.tornadoDrift ?? b.tornadoDrift ?? 1, b.tornadoDrift ?? a.tornadoDrift ?? 1, t)
    };
  }

  function updateParticles(time, dt) {
    const seconds = time * 0.001;
    const motionScale = reduceMotion.matches ? 0.16 : 1;
    const velocityWake = clamp(Math.abs(scrollVelocity) / 85, 0, 1);
    scrollVelocity *= 0.88;
    scrollState += (scrollTarget - scrollState) * (1 - Math.pow(1 - config.scrollEase, dt / 16.67));

    for (const particle of particles) {
      const target = getCurrentTarget(particle);
      const structure = 1 - clamp(target.loose, 0, 1);
      const freeMotion = 1 + target.loose * 5.8;
      const waveX =
        Math.sin(seconds * 0.88 + particle.phase + target.y * 0.01) * 2.4 * freeMotion * motionScale +
        Math.sin(seconds * 1.55 + particle.phase * 1.9) * 32 * target.loose * motionScale;
      const waveY =
        Math.cos(seconds * 0.82 + particle.phase + target.x * 0.007) * 3.4 * freeMotion * motionScale +
        Math.cos(seconds * 1.25 + particle.phase * 1.4) * 23 * target.loose * motionScale;
      const wavePresence = clamp(target.wave, 0, 1);
      const waveFlowT = clamp(
        target.waveT + Math.sin(seconds * 0.2 + target.waveT * Math.PI * 5 + particle.phase * 0.2) * 0.008 * wavePresence,
        0,
        1
      );
      const helixPhase = waveFlowT * Math.PI * 2 * target.turns + seconds * 0.28;
      const dnaBreath = 1 + Math.sin(seconds * 0.24) * 0.07;
      const lane = Math.round(target.waveLane);
      const strand = target.strand || (lane < 4 ? 1 : -1);
      const laneOffset = ((lane % 4) - 1.5) * 7.2;
      const amplitude = target.amplitude * dnaBreath;
      const waveFlowX = mix(target.x, mix(WAVE_LEFT, WAVE_RIGHT, waveFlowT), wavePresence);
      const waveFlowY =
        mix(
          target.y,
          VIEWBOX.height * 0.5 + Math.sin(helixPhase) * amplitude * strand + laneOffset,
          wavePresence
        );
      const tornadoPresence = clamp(target.tornado, 0, 1);
      const tornadoFlow = fract(target.tornadoT + seconds * 0.018 * tornadoPresence);
      const tornadoSide = target.tornadoSide < 0 ? -1 : 1;
      const tornadoCenterX =
        VIEWBOX.width * 0.5 +
        tornadoSide * 350 +
        Math.sin(seconds * 0.12 + target.tornadoT * 9) * 22 * target.tornadoDrift;
      const tornadoRiseY = mix(1035, 45, tornadoFlow);
      const tornadoRadius =
        target.tornadoRadius +
        Math.sin(seconds * 0.31 + target.tornadoPhase) * 6 +
        Math.sin(tornadoFlow * Math.PI * 11 + particle.phase) * 5 * target.tornadoDrift;
      const tornadoAngle = target.tornadoPhase + tornadoFlow * Math.PI * 7.2 + seconds * 0.42;
      const tornadoX =
        tornadoCenterX +
        Math.cos(tornadoAngle) * tornadoRadius +
        Math.sin(seconds * 0.16 + target.tornadoT * 16) * 14 * target.tornadoDrift;
      const tornadoY =
        tornadoRiseY +
        Math.sin(tornadoAngle * 0.68 + particle.phase) * 26 * target.tornadoDrift +
        Math.sin(seconds * 0.2 + target.tornadoT * 19) * 9;
      const tornadoFade = smoothstep(0.07, 0.2, tornadoFlow) * (1 - smoothstep(0.9, 0.99, tornadoFlow));
      const cycleFade = mix(1, tornadoFade, tornadoPresence);
      const flowX = mix(waveFlowX, tornadoX, tornadoPresence);
      const flowY = mix(waveFlowY, tornadoY, tornadoPresence);
      const wakeX = Math.sin(particle.phase + seconds * 2.4) * 7 * velocityWake;
      const wakeY = Math.cos(particle.phase + seconds * 2.1) * 4 * velocityWake;
      const dxPointer = particle.x - pointer.x;
      const dyPointer = particle.y - pointer.y;
      const pointerDistance = Math.hypot(dxPointer, dyPointer) || 1;
      const pointerField = pointer.inside ? 1 - smoothstep(0, config.pointerRadius, pointerDistance) : 0;
      const lift = pointerField * pointerField;
      const innerCalm = smoothstep(10, config.pointerRadius * 0.38, pointerDistance);
      const fabricPull = config.pointerLift * 0.34 * lift * innerCalm * (1 + target.loose * 0.22);
      const surfaceLift = -config.pointerLift * 0.42 * lift * (0.72 + innerCalm * 0.28);
      const pointerX = (-dxPointer / pointerDistance) * fabricPull + (-dyPointer / pointerDistance) * 1.8 * lift;
      const pointerY = (-dyPointer / pointerDistance) * fabricPull + surfaceLift;

      const structuredMotion = clamp(wavePresence * 0.55 + tornadoPresence * 0.38, 0, 0.72);
      const desiredX = flowX + waveX * (1 - structuredMotion) + wakeX + pointerX;
      const desiredY = flowY + waveY * (1 - structuredMotion) + wakeY + pointerY;
      const spring = mix(config.spring * 0.42, config.spring, structure);
      const damping = mix(0.93, config.damping, structure);
      particle.vx += (desiredX - particle.x) * spring;
      particle.vy += (desiredY - particle.y) * spring;
      particle.vx *= damping;
      particle.vy *= damping;
      particle.x += particle.vx * (dt / 16.67);
      particle.y += particle.vy * (dt / 16.67);
      particle.hover += (lift * 0.72 - particle.hover) * 0.16;
      particle.drawAngle = particle.drawAngle ?? target.angle;
      const helixSlope = Math.cos(helixPhase) * Math.PI * 2 * target.turns * (amplitude / (WAVE_RIGHT - WAVE_LEFT));
      const waveAngle = Math.atan2(helixSlope * strand, 1);
      const tornadoDrawAngle = tornadoAngle + Math.PI * 0.5 + Math.sin(seconds * 0.18 + particle.phase) * 0.34;
      const desiredAngle = target.angle + angleDelta(target.angle, waveAngle) * wavePresence;
      const desiredFlowAngle = desiredAngle + angleDelta(desiredAngle, tornadoDrawAngle) * tornadoPresence;
      particle.drawAngle +=
        angleDelta(particle.drawAngle, desiredFlowAngle) * mix(0.04, 0.18, structure) +
        particle.spin * (1 + target.loose * 2.2 - velocityWake * 0.5 + wavePresence * 0.8 + tornadoPresence * 1.4);
      particle.drawWidth = target.width * (1 + particle.hover * 0.5);
      particle.drawHeight = target.height * (1 + particle.hover * 0.72);
      particle.drawRadius = Math.max(particle.drawWidth, particle.drawHeight) * (0.52 + particle.hover * 0.18);
      particle.drawColor = rgbaMix(
        target.colorA,
        target.colorB,
        target.colorT,
        (0.38 + structure * 0.52 + particle.hover * 0.1) * cycleFade
      );
    }
  }

  function drawBackground(time) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    const pulse = 0.5 + Math.sin(time * 0.00035 + scrollState * Math.PI) * 0.5;
    const gradient = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    gradient.addColorStop(0, `rgb(${9 + pulse * 4}, ${15 + pulse * 4}, ${22 + pulse * 5 + scrollState * 4})`);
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
      drawOrganicParticle(particle);
      ctx.restore();
    }

    ctx.restore();
  }

  function drawOrganicParticle(particle) {
    const radius = Math.max(1.25, particle.drawRadius || 2.4);
    const sides = particle.blobSides || 8;
    const time = lastTime * 0.001;
    const rx = radius * (0.92 + Math.sin(time * 0.72 + particle.blobSeed) * 0.08);
    const ry = radius * (0.92 + Math.cos(time * 0.68 + particle.blobSeed * 1.3) * 0.08);
    const points = [];

    for (let i = 0; i < sides; i += 1) {
      const angle = (i / sides) * Math.PI * 2;
      const living =
        1 +
        Math.sin(time * particle.blobPulse + particle.blobSeed + i * 1.73) * 0.13 +
        Math.cos(time * particle.blobPulse * 0.73 + particle.blobSeed * 1.9 + i * 2.41) * 0.07;
      points.push({
        x: Math.cos(angle) * rx * living,
        y: Math.sin(angle) * ry * living
      });
    }

    ctx.fillStyle = particle.drawColor || "rgba(88, 168, 255, 0.5)";
    ctx.beginPath();
    const first = midpoint(points[0], points[1]);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i <= points.length; i += 1) {
      const current = points[i % points.length];
      const next = points[(i + 1) % points.length];
      const mid = midpoint(current, next);
      ctx.quadraticCurveTo(current.x, current.y, mid.x, mid.y);
    }
    ctx.closePath();
    ctx.fill();

    if (radius > 2.4 || particle.hover > 0.08) {
      const coreAlpha = 0.055 + particle.hover * 0.09;
      ctx.fillStyle = `rgba(239, 248, 255, ${coreAlpha})`;
      ctx.beginPath();
      ctx.ellipse(-radius * 0.14, -radius * 0.18, radius * 0.33, radius * 0.24, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function midpoint(a, b) {
    return {
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5
    };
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
        pointer = { ...screenToSvg(event.clientX, event.clientY), inside: true };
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
      const sourceSvg = await loadSvg(config.sourceSvg, false);
      const formSvg = await loadSvg(config.formSvg, false);
      const sources = collectParticleSources(sourceSvg);
      const amount = getParticleBudget();
      const wbaTargets = collectInstanceTargets(formSvg, amount, 0);

      if (!sources.length) throw new Error("No se encontraron particulas en " + config.sourceSvg);
      if (!wbaTargets.length) throw new Error("No se encontro relleno en " + config.formSvg);

      particles = buildParticles(sources, wbaTargets);
      updateSceneSections(particles[0].stages.length);
      resize();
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
