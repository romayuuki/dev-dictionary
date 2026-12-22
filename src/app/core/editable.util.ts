/**
 * أدوات الحقول النصية متعددة الأسطر داخل المحرر (الكود / المخطط / نص أشكال اللوحة).
 */

/** يجعل العنصر قابلاً للتحرير كنص خام: Enter سطر جديد، واللصق بلا تنسيق */
export function setPlainEditable(el: HTMLElement): void {
  try {
    el.contentEditable = 'plaintext-only';
  } catch {
    el.contentEditable = 'true'; // متصفح قديم — editableText يحفظ الأسطر أيضاً
  }
}

/** نص العنصر مع الأسطر: textContent يُسقط <br> و<div> التي يُنشئها المتصفح عند Enter */
export function editableText(root: Node): string {
  let out = '';
  const isBlock = (n: Node | null): boolean => !!n && /^(DIV|P)$/.test(n.nodeName);
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.textContent ?? '';
      } else if (child.nodeName === 'BR') {
        // آخر <br> داخل سطر مجرد حافظ مكان، ليس سطراً إضافياً
        if (node === root || child.nextSibling) out += '\n';
      } else if (isBlock(child)) {
        if (child.previousSibling && child.previousSibling.nodeName !== 'BR') out += '\n';
        walk(child);
        const next = child.nextSibling;
        if (next && !isBlock(next) && next.nodeName !== 'BR') out += '\n';
      } else {
        walk(child);
      }
    }
  };
  walk(root);
  return out.replace(/\n+$/, '');
}
