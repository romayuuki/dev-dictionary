/**
 * محرر لوحة الرسم التفاعلي: تحريك المساحة، zoom، ملء الشاشة، سحب وتغيير حجم الأشكال،
 * ربط بأسهم، undo/redo — بالماوس واللمس معاً (Pointer Events). SVG وDOM عاديّان بلا مكتبة.
 *
 * أثناء السحب تُحدَّث عناصر الشكل وأسهمه فقط، لا اللوحة كلها.
 */
import {
  CanvasArrow,
  CanvasModel,
  CanvasShape,
  ShapeType,
  canvasUid,
  canvasView,
  edgePoint,
  serializeCanvasModel,
  shapePath,
} from './canvas-block.util';
import { editableText, setPlainEditable } from './editable.util';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;
const MIN_W = 50;
const MIN_H = 36;
const GRID = 24;
const HISTORY_LIMIT = 60;
const DOUBLE_TAP_MS = 350;
/** حركة أقل من هذا (بكسل) تُعدّ ضغطة لا سحباً */
const TAP_SLOP = 4;

type Corner = 'nw' | 'ne' | 'sw' | 'se';
interface Point { x: number; y: number }
interface ShapeView { g: SVGGElement; bg: SVGElement; fo: SVGElement; text: HTMLDivElement }
interface ArrowView { line: SVGElement; hit: SVGElement; head: SVGElement }

type Gesture =
  | { kind: 'pan'; start: Point; camX: number; camY: number; moved: boolean }
  | { kind: 'pinch'; distance: number; zoom: number; world: Point }
  | { kind: 'move'; shape: CanvasShape; start: Point; x: number; y: number; moved: boolean; before: string }
  | { kind: 'resize'; shape: CanvasShape; corner: Corner; start: Point; box: CanvasShape; before: string };

/**
 * يبني واجهة اللوحة داخل wrapper. onChange تُستدعى بعد أي تعديل — المستدعي مسؤول عن الحفظ.
 * تُرجع دالة تنظيف.
 */
export function buildEditableCanvas(
  wrapper: HTMLElement,
  initial: CanvasModel,
  onChange: (m: CanvasModel) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let model: CanvasModel = structuredClone(initial);
  let selectedShape: string | null = null;
  let selectedArrow: string | null = null;
  let connecting = false;
  let connectFrom: string | null = null;
  let editing: string | null = null;
  let gesture: Gesture | null = null;
  let lastTap = { id: '', at: 0 };
  let undoStack: string[] = [];
  let redoStack: string[] = [];
  /** لم يلمس المستخدم العرض بعد: تبقى اللوحة ملائمة للمحتوى عند تغيّر المقاس */
  let autoFit = true;
  const cam = { x: 0, y: 0, zoom: 1 };
  const size = { w: 0, h: 0 };
  const pointers = new Map<number, Point>();
  const shapeViews = new Map<string, ShapeView>();
  const arrowViews = new Map<string, ArrowView>();

  const svgEl = (tag: string, cls = ''): SVGElement => {
    const el = document.createElementNS(SVG_NS, tag);
    if (cls) el.setAttribute('class', cls);
    return el;
  };
  const setAttrs = (el: Element, attrs: Record<string, string | number>): void => {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  };
  const shapeById = (id: string | null) => model.shapes.find((s) => s.id === id);
  const arrowById = (id: string | null) => model.arrows.find((a) => a.id === id);

  // ---------- الهيكل ----------

  wrapper.innerHTML = '';
  wrapper.classList.add('canvas-editor-host');
  wrapper.tabIndex = -1;

  const toolbar = document.createElement('div');
  toolbar.className = 'canvas-toolbar';
  const svg = svgEl('svg', 'canvas-svg canvas-svg-editable') as SVGSVGElement;
  const inspector = document.createElement('div');
  inspector.className = 'canvas-inspector';
  wrapper.append(toolbar, svg, inspector);

  const defs = svgEl('defs');
  const arrowLayer = svgEl('g');
  const shapeLayer = svgEl('g');
  const handleLayer = svgEl('g');
  svg.append(defs, arrowLayer, shapeLayer, handleLayer);

  const button = (label: string, title: string, run: () => void): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm ghost';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.onmousedown = (e) => e.preventDefault();
    btn.onclick = run;
    return btn;
  };

  const connectBtn = button('🔗 ربط', 'ربط شكلين بسهم', () => setConnecting(!connecting));
  const undoBtn = button('↶', 'تراجع (Ctrl+Z)', () => undo());
  const redoBtn = button('↷', 'إعادة (Ctrl+Y)', () => redo());
  const zoomLabel = button('100%', 'إظهار الرسمة كاملة', () => fit());
  zoomLabel.classList.add('canvas-zoom');
  const fullBtn = button('⛶', 'ملء الشاشة', () => setFull(!wrapper.classList.contains('canvas-full')));
  toolbar.append(
    button('▭', 'إضافة مربع', () => addShape('rect')),
    button('◯', 'إضافة دائرة', () => addShape('ellipse')),
    button('△', 'إضافة مثلث', () => addShape('triangle')),
    connectBtn,
    undoBtn,
    redoBtn,
    button('−', 'تصغير', () => zoomAt(1 / 1.25)),
    zoomLabel,
    button('+', 'تكبير', () => zoomAt(1.25)),
    fullBtn,
  );

  // ---------- العرض: تحريك و zoom ----------

  function applyCamera(): void {
    if (!size.w || !size.h) return;
    svg.setAttribute('viewBox', `${cam.x} ${cam.y} ${size.w / cam.zoom} ${size.h / cam.zoom}`);
    let step = GRID * cam.zoom;
    while (step < 14) step *= 2;
    svg.style.backgroundSize = `${step}px ${step}px`;
    svg.style.backgroundPosition = `${-cam.x * cam.zoom}px ${-cam.y * cam.zoom}px`;
    zoomLabel.textContent = Math.round(cam.zoom * 100) + '%';
    drawHandles();
  }

  function local(p: Point): Point {
    const rect = svg.getBoundingClientRect();
    return { x: p.x - rect.left, y: p.y - rect.top };
  }

  function toWorld(p: Point): Point {
    const l = local(p);
    return { x: cam.x + l.x / cam.zoom, y: cam.y + l.y / cam.zoom };
  }

  const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

  /** يكبّر حول نقطة على الشاشة (وسط اللوحة إن لم تُحدَّد) فتبقى النقطة تحت المؤشر */
  function zoomAt(factor: number, at?: Point): void {
    autoFit = false;
    const l = at ? local(at) : { x: size.w / 2, y: size.h / 2 };
    const next = clampZoom(cam.zoom * factor);
    cam.x += l.x / cam.zoom - l.x / next;
    cam.y += l.y / cam.zoom - l.y / next;
    cam.zoom = next;
    applyCamera();
  }

  function fit(): void {
    autoFit = true;
    if (!size.w || !size.h) return;
    const v = canvasView(model);
    cam.zoom = clampZoom(Math.min(size.w / v.w, size.h / v.h, 1.5));
    cam.x = v.x + v.w / 2 - size.w / 2 / cam.zoom;
    cam.y = v.y + v.h / 2 - size.h / 2 / cam.zoom;
    applyCamera();
  }

  const observer = new ResizeObserver(() => {
    const w = svg.clientWidth;
    const h = svg.clientHeight;
    if (!w || !h || (w === size.w && h === size.h)) return;
    // نحافظ على مركز العرض عند تغيّر المقاس (مثل ملء الشاشة)
    cam.x += (size.w - w) / 2 / cam.zoom;
    cam.y += (size.h - h) / 2 / cam.zoom;
    size.w = w;
    size.h = h;
    if (autoFit) fit();
    else applyCamera();
  });
  observer.observe(svg);

  function setFull(on: boolean): void {
    wrapper.classList.toggle('canvas-full', on);
    fullBtn.textContent = on ? '🗗' : '⛶';
    fullBtn.title = on ? 'تصغير (Esc)' : 'ملء الشاشة';
    fullBtn.setAttribute('aria-label', fullBtn.title);
    wrapper.focus({ preventScroll: true });
  }

  // ---------- التعديل و undo ----------

  const snapshot = (): string => serializeCanvasModel(model);

  function commit(before: string): void {
    if (before === snapshot()) return;
    undoStack.push(before);
    if (undoStack.length > HISTORY_LIMIT) undoStack = undoStack.slice(-HISTORY_LIMIT);
    redoStack = [];
    syncHistoryButtons();
    onChange(structuredClone(model));
  }

  function change(run: () => void): void {
    stopEditing();
    const before = snapshot();
    run();
    draw();
    commit(before);
  }

  function restore(from: string[], to: string[]): void {
    stopEditing();
    const state = from.pop();
    if (state === undefined) return;
    to.push(snapshot());
    model = JSON.parse(state) as CanvasModel;
    if (!shapeById(selectedShape)) selectedShape = null;
    if (!arrowById(selectedArrow)) selectedArrow = null;
    draw();
    drawInspector();
    syncHistoryButtons();
    onChange(structuredClone(model));
  }
  const undo = (): void => restore(undoStack, redoStack);
  const redo = (): void => restore(redoStack, undoStack);

  function syncHistoryButtons(): void {
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
  }

  function addShape(type: ShapeType): void {
    const w = 140;
    const h = 70;
    // وسط ما يراه المستخدم الآن، مع إزاحة بسيطة حتى لا تتراكم الأشكال فوق بعضها
    let x = cam.x + size.w / 2 / cam.zoom - w / 2;
    let y = cam.y + size.h / 2 / cam.zoom - h / 2;
    while (model.shapes.some((s) => Math.abs(s.x - x) < 12 && Math.abs(s.y - y) < 12)) {
      x += 20;
      y += 20;
    }
    const shape: CanvasShape = {
      id: canvasUid(), type, x: Math.round(x), y: Math.round(y), w, h,
      text: 'نص', fill: '#6366f11a', border: '#6366f1', textColor: 'var(--fg)',
    };
    autoFit = false;
    change(() => model.shapes.push(shape));
    select(shape.id, null);
  }

  function removeSelected(): void {
    const id = selectedShape;
    const arrowId = selectedArrow;
    if (!id && !arrowId) return;
    change(() => {
      if (id) {
        model.shapes = model.shapes.filter((s) => s.id !== id);
        model.arrows = model.arrows.filter((a) => a.fromId !== id && a.toId !== id);
      } else {
        model.arrows = model.arrows.filter((a) => a.id !== arrowId);
      }
      selectedShape = null;
      selectedArrow = null;
    });
    drawInspector();
  }

  function setConnecting(on: boolean): void {
    stopEditing();
    connecting = on;
    connectFrom = null;
    connectBtn.classList.toggle('primary', on);
    connectBtn.setAttribute('aria-pressed', String(on));
    svg.classList.toggle('connect-mode', on);
    if (on) select(null, null);
    else drawInspector();
  }

  function connectTo(id: string): void {
    if (!connectFrom) {
      connectFrom = id;
      select(id, null);
      return;
    }
    const from = connectFrom;
    if (from === id) return;
    setConnecting(false);
    if (model.arrows.some((a) => a.fromId === from && a.toId === id)) return;
    change(() => model.arrows.push({ id: canvasUid(), fromId: from, toId: id, color: '#6b7280' }));
  }

  // ---------- الرسم ----------

  function draw(): void {
    defs.replaceChildren();
    arrowLayer.replaceChildren();
    shapeLayer.replaceChildren();
    shapeViews.clear();
    arrowViews.clear();

    for (const a of model.arrows) {
      const marker = svgEl('marker');
      setAttrs(marker, { id: 'em-' + a.id, markerWidth: 9, markerHeight: 9, refX: 7, refY: 4, orient: 'auto' });
      const head = svgEl('path');
      head.setAttribute('d', 'M0,0 L8,4 L0,8 Z');
      marker.append(head);
      defs.append(marker);

      const line = svgEl('line');
      line.setAttribute('marker-end', `url(#em-${a.id})`);
      // خط شفاف عريض فوق السهم حتى يسهل اختياره بالإصبع
      const hit = svgEl('line');
      setAttrs(hit, { stroke: 'transparent', 'stroke-width': 18, 'data-arrow': a.id });
      hit.style.cursor = 'pointer';
      arrowLayer.append(line, hit);
      arrowViews.set(a.id, { line, hit, head });
      updateArrow(a);
    }

    for (const s of model.shapes) {
      const g = svgEl('g', 'canvas-shape') as SVGGElement;
      g.setAttribute('data-shape', s.id);
      const bg = svgEl(shapePath(s).tag);
      const fo = svgEl('foreignObject');
      const text = document.createElementNS(XHTML_NS, 'div') as HTMLDivElement;
      text.className = 'canvas-shape-text';
      text.setAttribute('spellcheck', 'false');
      text.dir = 'auto';
      text.textContent = s.text;
      fo.append(text);
      g.append(bg, fo);
      shapeLayer.append(g);
      shapeViews.set(s.id, { g, bg, fo, text });
      updateShape(s);
    }
    drawHandles();
  }

  function updateShape(s: CanvasShape): void {
    const v = shapeViews.get(s.id);
    if (!v) return;
    const active = s.id === selectedShape;
    setAttrs(v.bg, { ...shapePath(s).attrs, fill: s.fill, stroke: s.border, 'stroke-width': active ? 3 : 2 });
    setAttrs(v.fo, { x: s.x + 6, y: s.y + 6, width: Math.max(s.w - 12, 1), height: Math.max(s.h - 12, 1) });
    v.text.style.color = s.textColor;
    v.text.style.fontFamily = s.mono ? 'var(--mono)' : 'inherit';
  }

  function updateArrow(a: CanvasArrow): void {
    const v = arrowViews.get(a.id);
    const from = shapeById(a.fromId);
    const to = shapeById(a.toId);
    if (!v || !from || !to) return;
    const p1 = edgePoint(from, to);
    const p2 = edgePoint(to, from);
    const pos = { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    setAttrs(v.line, { ...pos, stroke: a.color, 'stroke-width': a.id === selectedArrow ? 4 : 2 });
    setAttrs(v.hit, pos);
    v.head.setAttribute('fill', a.color);
  }

  function updateMoved(s: CanvasShape): void {
    updateShape(s);
    for (const a of model.arrows) if (a.fromId === s.id || a.toId === s.id) updateArrow(a);
    drawHandles();
  }

  /** مقابض تغيير الحجم — مقاسها ثابت على الشاشة مهما كان الـ zoom */
  function drawHandles(): void {
    handleLayer.replaceChildren();
    const s = shapeById(selectedShape);
    if (!s || connecting || editing) return;
    for (const corner of ['nw', 'ne', 'sw', 'se'] as Corner[]) {
      const cx = corner.endsWith('w') ? s.x : s.x + s.w;
      const cy = corner.startsWith('n') ? s.y : s.y + s.h;
      const dot = svgEl('circle', 'canvas-handle');
      setAttrs(dot, { cx, cy, r: 6 / cam.zoom, 'stroke-width': 2 / cam.zoom });
      const hit = svgEl('circle', 'canvas-handle-hit');
      setAttrs(hit, { cx, cy, r: 15 / cam.zoom, 'data-corner': corner });
      hit.style.cursor = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
      handleLayer.append(dot, hit);
    }
  }

  function select(shapeId: string | null, arrowId: string | null): void {
    const oldShape = shapeById(selectedShape);
    const oldArrow = arrowById(selectedArrow);
    selectedShape = shapeId;
    selectedArrow = arrowId;
    if (oldShape) updateShape(oldShape);
    if (oldArrow) updateArrow(oldArrow);
    const s = shapeById(shapeId);
    const a = arrowById(arrowId);
    if (s) updateShape(s);
    if (a) updateArrow(a);
    drawHandles();
    drawInspector();
  }

  // ---------- كتابة النص ----------

  let textBefore = '';

  function startEditing(id: string): void {
    const s = shapeById(id);
    const v = shapeViews.get(id);
    if (!s || !v || editing === id) return;
    stopEditing();
    if (selectedShape !== id) select(id, null);
    editing = id;
    textBefore = snapshot();
    v.text.classList.add('editing');
    setPlainEditable(v.text);
    v.text.oninput = () => {
      s.text = editableText(v.text);
      onChange(structuredClone(model));
    };
    v.text.onblur = () => stopEditing();
    drawHandles();
    v.text.focus({ preventScroll: true });
    window.getSelection()?.selectAllChildren(v.text);
  }

  function stopEditing(): void {
    if (!editing) return;
    const v = shapeViews.get(editing);
    editing = null;
    if (v) {
      v.text.onblur = null;
      v.text.oninput = null;
      v.text.removeAttribute('contenteditable');
      v.text.classList.remove('editing');
      v.text.scrollTop = 0;
    }
    commit(textBefore);
    drawHandles();
  }

  // ---------- الماوس واللمس ----------

  svg.addEventListener('pointerdown', (e) => {
    const target = e.target as Element;
    if (editing && target.closest('.editing')) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    stopEditing();
    wrapper.focus({ preventScroll: true });
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.setPointerCapture(e.pointerId);

    if (pointers.size === 2) {
      startPinch();
      return;
    }
    if (pointers.size > 2) return;

    const start = { x: e.clientX, y: e.clientY };
    const corner = target.getAttribute('data-corner') as Corner | null;
    const shape = shapeById(target.closest('[data-shape]')?.getAttribute('data-shape') ?? null);
    const arrowId = target.getAttribute('data-arrow');
    const selected = shapeById(selectedShape);

    if (e.button !== 1 && corner && selected) {
      gesture = { kind: 'resize', shape: selected, corner, start, box: { ...selected }, before: snapshot() };
    } else if (e.button !== 1 && shape && connecting) {
      connectTo(shape.id);
    } else if (e.button !== 1 && shape) {
      if (selectedShape !== shape.id) select(shape.id, null);
      gesture = { kind: 'move', shape, start, x: shape.x, y: shape.y, moved: false, before: snapshot() };
    } else if (e.button !== 1 && arrowId && !connecting) {
      select(null, arrowId);
    } else {
      gesture = { kind: 'pan', start, camX: cam.x, camY: cam.y, moved: false };
    }
  }, { signal });

  function startPinch(): void {
    // إصبع ثانٍ أثناء سحب شكل: نُلغي السحب ونبدأ zoom
    if (gesture?.kind === 'move') {
      gesture.shape.x = gesture.x;
      gesture.shape.y = gesture.y;
      updateMoved(gesture.shape);
    } else if (gesture?.kind === 'resize') {
      Object.assign(gesture.shape, gesture.box);
      updateMoved(gesture.shape);
    }
    const [a, b] = [...pointers.values()];
    gesture = {
      kind: 'pinch',
      distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      zoom: cam.zoom,
      world: toWorld({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
    };
    autoFit = false;
  }

  let frame = 0;
  svg.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; applyGesture(); });
  }, { signal });

  function applyGesture(): void {
    const g = gesture;
    const p = pointers.values().next().value as Point | undefined;
    if (!g || !p) return;

    if (g.kind === 'pinch') {
      const [a, b] = [...pointers.values()];
      if (!b) return;
      const mid = local({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      cam.zoom = clampZoom((g.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / g.distance);
      cam.x = g.world.x - mid.x / cam.zoom;
      cam.y = g.world.y - mid.y / cam.zoom;
      applyCamera();
      return;
    }

    const px = p.x - g.start.x;
    const py = p.y - g.start.y;
    if (g.kind !== 'resize' && !g.moved) {
      if (Math.hypot(px, py) < TAP_SLOP) return;
      g.moved = true;
      if (g.kind === 'pan') svg.classList.add('panning');
    }
    if (g.kind === 'pan') {
      autoFit = false;
      cam.x = g.camX - px / cam.zoom;
      cam.y = g.camY - py / cam.zoom;
      applyCamera();
      return;
    }

    autoFit = false;
    const dx = px / cam.zoom;
    const dy = py / cam.zoom;
    const s = g.shape;
    if (g.kind === 'move') {
      s.x = Math.round(g.x + dx);
      s.y = Math.round(g.y + dy);
    } else {
      const west = g.corner.endsWith('w');
      const north = g.corner.startsWith('n');
      s.w = Math.round(Math.max(MIN_W, g.box.w + (west ? -dx : dx)));
      s.h = Math.round(Math.max(MIN_H, g.box.h + (north ? -dy : dy)));
      s.x = west ? g.box.x + g.box.w - s.w : g.box.x;
      s.y = north ? g.box.y + g.box.h - s.h : g.box.y;
    }
    updateMoved(s);
  }

  function endPointer(e: PointerEvent): void {
    if (!pointers.has(e.pointerId)) return;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    applyGesture();
    pointers.delete(e.pointerId);
    const g = gesture;
    svg.classList.remove('panning');

    if (g?.kind === 'pinch') {
      // الإصبع الباقي يكمل كتحريك للمساحة
      const rest = pointers.values().next().value as Point | undefined;
      gesture = rest ? { kind: 'pan', start: { ...rest }, camX: cam.x, camY: cam.y, moved: true } : null;
      return;
    }
    gesture = null;
    if (!g) return;
    if (g.kind === 'pan') {
      if (!g.moved && !connecting) select(null, null);
      return;
    }
    if (g.kind === 'move' && !g.moved) {
      const now = Date.now();
      const isDouble = lastTap.id === g.shape.id && now - lastTap.at < DOUBLE_TAP_MS;
      lastTap = { id: g.shape.id, at: now };
      if (isDouble && e.type === 'pointerup') startEditing(g.shape.id);
      return;
    }
    commit(g.before);
  }
  svg.addEventListener('pointerup', endPointer, { signal });
  svg.addEventListener('pointercancel', endPointer, { signal });

  svg.addEventListener('wheel', (e) => {
    const full = wrapper.classList.contains('canvas-full');
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0022)), { x: e.clientX, y: e.clientY });
    } else if (full) {
      // خارج ملء الشاشة نترك العجلة لتمرير الصفحة
      e.preventDefault();
      autoFit = false;
      const unit = e.deltaMode ? 20 : 1;
      cam.x += ((e.shiftKey ? e.deltaY : e.deltaX) * unit) / cam.zoom;
      cam.y += ((e.shiftKey ? 0 : e.deltaY) * unit) / cam.zoom;
      applyCamera();
    }
  }, { signal, passive: false });

  // ---------- لوحة المفاتيح ----------

  wrapper.addEventListener('keydown', (e) => {
    // لا تصل مفاتيح اللوحة إلى محرر النص المحيط (عريض/مائل/…)
    e.stopPropagation();
    if (editing || e.target instanceof HTMLInputElement) return;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (mod && e.code === 'KeyZ') (e.shiftKey ? redo : undo)();
    else if (mod && e.code === 'KeyY') redo();
    else if (e.target instanceof HTMLButtonElement) handled = false;
    else if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
    else if (e.key === 'Enter' && selectedShape) startEditing(selectedShape);
    else handled = false;
    if (handled) e.preventDefault();
  }, { signal });

  // window + capture: قبل مستمعي Esc الآخرين، حتى لا تُغلق نافذة التعديل
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !wrapper.isConnected) return;
    if (editing) {
      stopEditing();
      wrapper.focus({ preventScroll: true });
    } else if (connecting) setConnecting(false);
    else if (wrapper.classList.contains('canvas-full')) setFull(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, { signal, capture: true });

  // ---------- الخصائص ----------

  function colorRow(label: string, value: string, set: (v: string) => void): HTMLElement {
    const row = document.createElement('label');
    row.className = 'canvas-inspector-row';
    const span = document.createElement('span');
    span.textContent = label;
    const input = document.createElement('input');
    input.type = 'color';
    input.value = /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : '#141826';
    // لون واحد = خطوة undo واحدة، مهما تحرك المؤشر داخل منتقي الألوان
    let before: string | null = null;
    input.oninput = () => {
      before ??= snapshot();
      set(input.value);
    };
    input.onchange = () => {
      if (before !== null) commit(before);
      before = null;
    };
    row.append(span, input);
    return row;
  }

  function drawInspector(): void {
    inspector.replaceChildren();
    const id = selectedShape;
    const s = shapeById(id);
    const a = arrowById(selectedArrow);
    const hint = (text: string): void => {
      const el = document.createElement('span');
      el.className = 'canvas-hint';
      el.textContent = text;
      inspector.append(el);
    };
    if (connecting) {
      hint(connectFrom ? 'الآن اضغط على الشكل الثاني' : 'اضغط على الشكل الأول');
      return;
    }
    if (!s && !a) {
      hint('اضغط مرتين على الشكل لكتابة النص، واسحب المساحة الفارغة لتحريك اللوحة');
      return;
    }
    if (s && id) {
      const paint = (key: 'fill' | 'border' | 'textColor') => (v: string): void => {
        const shape = shapeById(id);
        if (!shape) return;
        shape[key] = v;
        updateShape(shape);
      };
      const mono = button(s.mono ? '</> كود ✓' : '</> كود', 'عرض النص بخط الكود', () => {
        change(() => {
          const shape = shapeById(id);
          if (shape) shape.mono = !shape.mono;
        });
        drawInspector();
      });
      inspector.append(
        button('✎ النص', 'تعديل النص', () => startEditing(id)),
        colorRow('الحشو', s.fill, paint('fill')),
        colorRow('الحدود', s.border, paint('border')),
        colorRow('لون النص', s.textColor, paint('textColor')),
        mono,
      );
    } else if (a) {
      const arrowId = a.id;
      inspector.append(colorRow('لون السهم', a.color, (v) => {
        const arrow = arrowById(arrowId);
        if (!arrow) return;
        arrow.color = v;
        updateArrow(arrow);
      }));
    }
    const del = button('🗑 حذف', s ? 'حذف الشكل (Delete)' : 'حذف السهم (Delete)', removeSelected);
    del.className = 'btn sm danger';
    inspector.append(del);
  }

  draw();
  drawInspector();
  syncHistoryButtons();

  return () => {
    controller.abort();
    observer.disconnect();
    if (frame) cancelAnimationFrame(frame);
  };
}
