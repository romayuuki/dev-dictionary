/**
 * SPEC-003 §5/§7 (تحديث) — لوحة رسم تفاعلية على طراز Obsidian Canvas:
 * أشكال (مربع/دائرة/مثلث) قابلة للسحب، كل شكل له لون حشو/حدود/نص مستقل ويمكن أن
 * يحوي نصاً أو كوداً، وأسهم بينها بلون مستقل. لا مكتبة خارجية — SVG + DOM عاديّان.
 *
 * البيانات تُخزَّن كـ JSON داخل كتلة كود ```canvas``` في `def` (نفس فكرة Mermaid) —
 * فتبقى نصّاً عادياً قابلاً للتصدير والبحث (مبدأ P4)، ويُعاد رسمها من الصفر عند العرض.
 */

export type ShapeType = 'rect' | 'ellipse' | 'triangle';

export interface CanvasShape {
  id: string;
  type: ShapeType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fill: string;
  border: string;
  textColor: string;
  mono?: boolean; // كود بدل نص عادي
}

export interface CanvasArrow {
  id: string;
  fromId: string;
  toId: string;
  color: string;
}

export interface CanvasModel {
  width: number;
  height: number;
  shapes: CanvasShape[];
  arrows: CanvasArrow[];
}

export const canvasUid = (): string => 'c' + Math.random().toString(36).slice(2, 9);

export function emptyCanvasModel(): CanvasModel {
  const a: CanvasShape = {
    id: canvasUid(), type: 'rect', x: 30, y: 40, w: 150, h: 70,
    text: 'الفكرة الأولى', fill: '#6366f11a', border: '#6366f1', textColor: 'var(--fg)',
  };
  const b: CanvasShape = {
    id: canvasUid(), type: 'rect', x: 320, y: 40, w: 150, h: 70,
    text: 'الفكرة الثانية', fill: '#10b9811a', border: '#10b981', textColor: 'var(--fg)',
  };
  return {
    width: 560, height: 220,
    shapes: [a, b],
    arrows: [{ id: canvasUid(), fromId: a.id, toId: b.id, color: '#6b7280' }],
  };
}

export function parseCanvasModel(json: string): CanvasModel | null {
  try {
    const m = JSON.parse(json) as Partial<CanvasModel>;
    if (!Array.isArray(m.shapes)) return null;
    return {
      width: m.width ?? 560,
      height: m.height ?? 220,
      shapes: m.shapes,
      arrows: Array.isArray(m.arrows) ? m.arrows : [],
    };
  } catch {
    return null;
  }
}

export function serializeCanvasModel(m: CanvasModel): string {
  // ``` داخل نص شكل كان سيُغلق كتلة التخزين مبكراً — نخزّنها كـ \u0060 ويقرأها JSON كما هي
  return JSON.stringify(m).replace(/`/g, '\\u0060');
}

// ---------- هندسة بسيطة: نقطة اتصال السهم عند حافة الشكل باتجاه الشكل الآخر ----------

export function edgePoint(from: CanvasShape, to: CanvasShape): { x: number; y: number } {
  const cx1 = from.x + from.w / 2;
  const cy1 = from.y + from.h / 2;
  const cx2 = to.x + to.w / 2;
  const cy2 = to.y + to.h / 2;
  const dx = cx2 - cx1;
  const dy = cy2 - cy1;
  if (dx === 0 && dy === 0) return { x: cx1, y: cy1 };
  const halfW = from.w / 2;
  const halfH = from.h / 2;
  const scale = 1 / Math.max(Math.abs(dx) / halfW, Math.abs(dy) / halfH);
  return { x: cx1 + dx * scale, y: cy1 + dy * scale };
}

export function shapePath(s: CanvasShape): { tag: string; attrs: Record<string, string> } {
  if (s.type === 'ellipse') {
    return {
      tag: 'ellipse',
      attrs: {
        cx: String(s.x + s.w / 2), cy: String(s.y + s.h / 2),
        rx: String(s.w / 2), ry: String(s.h / 2),
      },
    };
  }
  if (s.type === 'triangle') {
    const p1 = `${s.x + s.w / 2},${s.y}`;
    const p2 = `${s.x},${s.y + s.h}`;
    const p3 = `${s.x + s.w},${s.y + s.h}`;
    return { tag: 'polygon', attrs: { points: `${p1} ${p2} ${p3}` } };
  }
  return { tag: 'rect', attrs: { x: String(s.x), y: String(s.y), width: String(s.w), height: String(s.h), rx: '10' } };
}

const esc = (s: string): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/**
 * المساحة الظاهرة من اللوحة. الرسومات القديمة (كل أشكالها داخل المقاس المحفوظ) تظهر كما كانت؛
 * وإن خرج شكل عن المقاس نحسب الحدود من المحتوى حتى لا يختفي شيء.
 */
export function canvasView(m: CanvasModel): { x: number; y: number; w: number; h: number } {
  const inside = m.shapes.every((s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= m.width && s.y + s.h <= m.height);
  if (inside) return { x: 0, y: 0, w: m.width, h: m.height };

  const pad = 30;
  const left = Math.min(...m.shapes.map((s) => s.x)) - pad;
  const top = Math.min(...m.shapes.map((s) => s.y)) - pad;
  const right = Math.max(...m.shapes.map((s) => s.x + s.w)) + pad;
  const bottom = Math.max(...m.shapes.map((s) => s.y + s.h)) + pad;
  const w = Math.max(right - left, 560);
  const h = Math.max(bottom - top, 220);
  return { x: (left + right - w) / 2, y: (top + bottom - h) / 2, w, h };
}

/** رسم ثابت للعرض فقط (بلا تفاعل) — تُستخدَم في formatDefinition / dict-node */
export function renderCanvasSvg(m: CanvasModel): string {
  const view = canvasView(m);
  const defs = m.arrows
    .map(
      (a) =>
        `<marker id="arrow-${a.id}" markerWidth="9" markerHeight="9" refX="7" refY="4" orient="auto">` +
        `<path d="M0,0 L8,4 L0,8 Z" fill="${esc(a.color)}" /></marker>`,
    )
    .join('');

  const arrowEls = m.arrows
    .map((a) => {
      const from = m.shapes.find((s) => s.id === a.fromId);
      const to = m.shapes.find((s) => s.id === a.toId);
      if (!from || !to) return '';
      const p1 = edgePoint(from, to);
      const p2 = edgePoint(to, from);
      return `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="${esc(a.color)}" stroke-width="2" marker-end="url(#arrow-${a.id})" />`;
    })
    .join('');

  const shapeEls = m.shapes
    .map((s) => {
      const { tag, attrs } = shapePath(s);
      const attrStr = Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ');
      const fontFamily = s.mono ? 'var(--mono)' : 'inherit';
      const label =
        `<foreignObject x="${s.x + 6}" y="${s.y + 6}" width="${s.w - 12}" height="${s.h - 12}">` +
        `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;` +
        `text-align:center;font-size:12.5px;line-height:1.4;color:${esc(s.textColor)};font-family:${fontFamily};` +
        `overflow:hidden;word-break:break-word;white-space:pre-wrap">${esc(s.text)}</div></foreignObject>`;
      return `<${tag} ${attrStr} fill="${esc(s.fill)}" stroke="${esc(s.border)}" stroke-width="2" />${label}`;
    })
    .join('');

  return (
    `<svg class="canvas-svg" viewBox="${view.x} ${view.y} ${view.w} ${view.h}" xmlns="http://www.w3.org/2000/svg" ` +
    `style="width:100%;height:auto;max-height:420px"><defs>${defs}</defs>${arrowEls}${shapeEls}</svg>`
  );
}
