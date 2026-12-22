import { Category, DictData, DictNode } from '../models/dict.model';

/**
 * دمج ثلاثي لشجرة القاموس عند المزامنة:
 *  base   — آخر نسخة اتفق عليها الجهاز والسيرفر
 *  local  — نسخة هذا الجهاز بعد تعديلات لم تُرفع بعد
 *  remote — نسخة السيرفر الحالية (قد تكون تغيّرت من جهاز آخر)
 *
 * القاعدة: لا يضيع نص كتبه المستخدم. التعديل يغلب الحذف، وإن تعدّل نفس الحقل
 * في الجهتين تبقى نسخة هذا الجهاز في مكانها وتُضاف النسخة الأخرى عقدةً بجوارها.
 */
export interface SyncMergeResult {
  data: DictData;
  /** عدد العقد التي احتُفظ لها بنسختين */
  conflicts: number;
}

type Fields = Record<string, unknown>;

interface Entry {
  fields: Fields;
  parent: string | null;
  children: string[];
}

interface FlatTree {
  nodes: Map<string, Entry>;
  roots: string[];
}

/** حقول محتواها نصّ كتبه المستخدم — تعارضها يستحق الاحتفاظ بالنسختين */
const CONTENT_FIELDS = ['title', 'def', 'examples'];
/** قوائم كلمات — يُدمج التعديلان معاً بدل اختيار أحدهما */
const LIST_FIELDS = ['tags', 'aka'];
const COPY_SUFFIX = ' (نسخة من جهاز آخر)';

/** تمثيل نصي ثابت لا يتأثر بترتيب المفاتيح — Postgres (jsonb) يعيد ترتيبها */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Fields;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const same = (a: unknown, b: unknown): boolean => a === b || canonical(a) === canonical(b);

function flatten(data: DictData | null): FlatTree {
  const nodes = new Map<string, Entry>();
  const visit = (list: DictNode[], parent: string | null): string[] =>
    (list ?? []).map((node) => {
      // معرّف مكرّر أو غائب في بيانات قديمة: نميّزه بترتيب ظهوره كي لا تسقط أي عقدة
      let key = String(node.id ?? '');
      for (let i = 2; nodes.has(key); i++) key = `${node.id ?? ''}#${i}`;
      const { children, ...fields } = node;
      const entry: Entry = { fields: fields as unknown as Fields, parent, children: [] };
      nodes.set(key, entry);
      entry.children = visit(children, key);
      return key;
    });
  const roots = visit(data?.categories ?? [], null);
  return { nodes, roots };
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** يدمج إضافات وحذف الجهتين في قائمة كلمات */
function mergeList(base: unknown, local: unknown, remote: unknown): unknown[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const [b, l, r] = [list(base), list(local), list(remote)];
  const kept = l.filter((x) => r.includes(x) || !b.includes(x));
  return [...kept, ...r.filter((x) => !l.includes(x) && !b.includes(x))];
}

function mergeFields(base: Fields | undefined, local: Fields, remote: Fields) {
  const fields: Fields = {};
  let conflict = false;
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const [b, l, r] = [base?.[key], local[key], remote[key]];
    let value: unknown;
    if (same(l, r) || same(r, b)) value = l;
    else if (same(l, b)) value = r;
    else if (LIST_FIELDS.includes(key)) value = mergeList(b, l, r);
    else {
      value = l;
      if (CONTENT_FIELDS.includes(key)) conflict = true;
    }
    if (value !== undefined) fields[key] = value;
  }
  return { fields, conflict };
}

/** يضيف عناصر القائمة الثانوية الناقصة بعد أقرب شقيق سابق لها */
function mergeOrder(primary: string[], secondary: string[]): string[] {
  const out = [...primary];
  const seen = new Set(primary);
  secondary.forEach((key, i) => {
    if (seen.has(key)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const pos = out.indexOf(secondary[j]);
      if (pos !== -1) {
        at = pos + 1;
        break;
      }
    }
    out.splice(at, 0, key);
    seen.add(key);
  });
  return out;
}

export function mergeForSync(
  base: DictData | null,
  local: DictData,
  remote: DictData,
): SyncMergeResult {
  const B = flatten(base);
  const L = flatten(local);
  const R = flatten(remote);
  const all = [...new Set([...L.nodes.keys(), ...R.nodes.keys()])];

  // ---- موضع كل عقدة: من نقلها هو صاحب القرار، ونقل هذا الجهاز يغلب ----
  const preferLocal = (key: string): string | null => {
    const [b, l, r] = [B.nodes.get(key), L.nodes.get(key), R.nodes.get(key)];
    if (!l) return r!.parent;
    if (!r) return l.parent;
    return b && l.parent === b.parent ? r.parent : l.parent;
  };
  const preferRemote = (key: string): string | null =>
    (R.nodes.get(key) ?? L.nodes.get(key))!.parent;

  const hasCycle = (parentOf: (k: string) => string | null): boolean => {
    const safe = new Set<string>();
    for (const start of all) {
      const chain = new Set<string>();
      for (let k: string | null = start; k !== null && !safe.has(k); k = parentOf(k)) {
        if (chain.has(k)) return true;
        chain.add(k);
      }
      chain.forEach((k) => safe.add(k));
    }
    return false;
  };
  // جهاز أدخل «أ» داخل «ب» والآخر أدخل «ب» داخل «أ» → نعتمد أماكن السيرفر
  const parentOf = hasCycle(preferLocal) ? preferRemote : preferLocal;

  // ---- من يبقى: الحذف يُحترم فقط إن لم تلمس الجهة الأخرى العقدة ----
  const keep = new Set<string>();
  for (const key of all) {
    const [b, l, r] = [B.nodes.get(key), L.nodes.get(key), R.nodes.get(key)];
    const survivor = l && r ? null : (l ?? r)!;
    const untouched =
      survivor && b && survivor.parent === b.parent && same(survivor.fields, b.fields);
    if (untouched) continue;
    // عقدة باقية تُبقي آباءها حتى لو حُذفوا في الجهة الأخرى
    for (let k: string | null = key; k !== null && !keep.has(k); k = parentOf(k)) keep.add(k);
  }

  // ---- المحتوى ----
  const built = new Map<string, DictNode>();
  const copies = new Map<string, DictNode>();
  for (const key of keep) {
    const l = L.nodes.get(key)?.fields;
    const r = R.nodes.get(key)?.fields;
    const merged = l && r ? mergeFields(B.nodes.get(key)?.fields, l, r) : null;
    built.set(key, { ...(merged?.fields ?? l ?? r), children: [] } as unknown as DictNode);
    if (!merged?.conflict || !r) continue;

    const other = r as unknown as DictNode;
    // معرّف مشتق من المحتوى: لو دمجت نافذتان نفس التعارض لا تتكرر النسخة
    const id = `${other.id}-c${hash(canonical(r))}`;
    if (all.includes(id)) continue;
    copies.set(key, {
      id,
      title: (other.title ?? '') + COPY_SUFFIX,
      def: other.def ?? '',
      tags: [...(other.tags ?? [])],
      examples: other.examples ?? [],
      children: [],
    });
  }

  // ---- الترتيب: ترتيب من أعاد الترتيب، ثم إضافات الجهة الأخرى في أماكنها ----
  const childrenOf = new Map<string | null, Set<string>>();
  for (const key of keep) {
    const p = parentOf(key);
    if (!childrenOf.has(p)) childrenOf.set(p, new Set());
    childrenOf.get(p)!.add(key);
  }
  const arrange = (parent: string | null): DictNode[] => {
    const members = childrenOf.get(parent);
    if (!members) return [];
    const listOf = (t: FlatTree) =>
      (parent === null ? t.roots : t.nodes.get(parent)?.children ?? []).filter((k) =>
        members.has(k),
      );
    const [b, l, r] = [listOf(B), listOf(L), listOf(R)];
    const shared = (list: string[], other: string[]) => list.filter((k) => other.includes(k));
    const localReordered = !same(shared(l, b), shared(b, l));
    const order = localReordered ? mergeOrder(l, r) : mergeOrder(r, l);

    return order.flatMap((key) => {
      const node = built.get(key)!;
      node.children = arrange(key);
      const copy = copies.get(key);
      if (!copy) return [node];
      // القسم الرئيسي لا جار له من نوعه — نسخته توضع بداخله
      if (parent === null) {
        node.children = [copy, ...node.children];
        return [node];
      }
      return [node, copy];
    });
  };

  return {
    data: {
      ...remote,
      ...local,
      version: Math.max(local.version ?? 0, remote.version ?? 0),
      categories: arrange(null) as Category[],
    },
    conflicts: copies.size,
  };
}
