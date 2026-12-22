/**
 * أدوات كتلة الكود أثناء التحرير: المسافة البادئة والتلوين الحي.
 */
import { TokenType, tokenize } from './highlight.util';

export const INDENT = '  ';

interface TextPiece { node: Node; start: number; length: number }

/** نص العنصر مع موضع كل عقدة نصية فيه — <br> وبداية <div> تُحسبان سطراً */
function textMap(root: Node): { text: string; pieces: TextPiece[] } {
  let text = '';
  const pieces: TextPiece[] = [];
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const value = child.textContent ?? '';
        pieces.push({ node: child, start: text.length, length: value.length });
        text += value;
      } else if (child.nodeName === 'BR') {
        text += '\n';
      } else {
        if (/^(DIV|P)$/.test(child.nodeName) && text && !text.endsWith('\n')) text += '\n';
        walk(child);
      }
    }
  };
  walk(root);
  return { text, pieces };
}

function pointAt(root: Node, pieces: TextPiece[], offset: number): [Node, number] {
  for (const p of pieces) {
    if (offset <= p.start + p.length) return [p.node, Math.max(0, offset - p.start)];
  }
  const last = pieces[pieces.length - 1];
  return last ? [last.node, last.length] : [root, root.childNodes.length];
}

function offsetOf(root: Node, container: Node, offset: number): number {
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(container, offset);
  const holder = document.createElement('div');
  holder.appendChild(before.cloneContents());
  return textMap(holder).text.length;
}

function select(root: Node, start: number, end: number): void {
  const { pieces } = textMap(root);
  const range = document.createRange();
  range.setStart(...pointAt(root, pieces, start));
  range.setEnd(...pointAt(root, pieces, end));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * يزيد أو يقلل المسافة البادئة للأسطر المحددة. يستخدم execCommand حتى يبقى Ctrl+Z يعمل.
 * يُرجع false إن لم يوجد ما يُزال، ليتصرف Shift+Tab كالمعتاد.
 */
export function indent(el: HTMLElement, outdent: boolean): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const inside = el.contains(range.startContainer) && el.contains(range.endContainer);
  const { text } = textMap(el);
  const start = inside ? offsetOf(el, range.startContainer, range.startOffset) : text.length;
  const end = inside ? offsetOf(el, range.endContainer, range.endOffset) : text.length;
  el.focus();

  if (!outdent && !text.slice(start, end).includes('\n')) {
    select(el, start, end);
    document.execCommand('insertText', false, INDENT);
    return true;
  }

  const from = text.lastIndexOf('\n', start - 1) + 1;
  const lastSelected = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const nextBreak = text.indexOf('\n', lastSelected);
  const to = nextBreak === -1 ? text.length : nextBreak;
  const block = text.slice(from, to);

  if (outdent && start === end) {
    const spaces = /^ {1,2}|^\t/.exec(block)?.[0].length ?? 0;
    if (!spaces) return false;
    select(el, from, from + spaces);
    document.execCommand('delete');
    const caret = Math.max(from, start - spaces);
    select(el, caret, caret);
    return true;
  }

  // سطراً سطراً من الأسفل (حتى لا تتحرك المواضع السابقة) دون لمس فواصل الأسطر
  const starts: number[] = [];
  let at = from;
  for (const line of block.split('\n')) {
    if (line) starts.push(at);
    at += line.length + 1;
  }
  let delta = 0;
  for (const pos of starts.reverse()) {
    if (outdent) {
      const spaces = /^( {1,2}|\t)/.exec(text.slice(pos))?.[0].length ?? 0;
      if (!spaces) continue;
      select(el, pos, pos + spaces);
      document.execCommand('delete');
      delta -= spaces;
    } else {
      select(el, pos, pos);
      document.execCommand('insertText', false, INDENT);
      delta += INDENT.length;
    }
  }
  select(el, from, to + delta);
  return !outdent || delta !== 0;
}

/**
 * تلوين حي داخل المحرر بواسطة CSS Custom Highlight API: لا يغيّر DOM فلا يقفز المؤشر.
 * المتصفحات التي لا تدعمه تعرض الكود بلا ألوان أثناء الكتابة فقط.
 */
export function paintCode(root: HTMLElement): void {
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  if (!registry) return;
  const ranges: Record<TokenType, Range[]> = { c: [], s: [], n: [], k: [], t: [] };
  root.querySelectorAll<HTMLElement>('.code-block').forEach((blockEl) => {
    const code = blockEl.querySelector('code');
    if (!code) return;
    const lang = blockEl.querySelector<HTMLSelectElement>('select.lang-tag')?.value ?? '';
    const { text, pieces } = textMap(code);
    for (const t of tokenize(text, lang)) {
      const range = document.createRange();
      const [node, offset] = pointAt(code, pieces, t.start + 1);
      range.setStart(node, Math.max(0, offset - 1));
      range.setEnd(...pointAt(code, pieces, t.end));
      ranges[t.type].push(range);
    }
  });
  const HighlightCtor = (window as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight;
  (Object.keys(ranges) as TokenType[]).forEach((type) => {
    if (ranges[type].length) registry.set('tok-' + type, new HighlightCtor(...ranges[type]));
    else registry.delete('tok-' + type);
  });
}

export function clearCodePaint(): void {
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  ['c', 's', 'n', 'k', 't'].forEach((t) => registry?.delete('tok-' + t));
}
