/**
 * تلوين كود خفيف بلا مكتبة: تعليقات ونصوص وأرقام وكلمات محجوزة ووسوم.
 * ليس محلّلاً كاملاً للغة — يكفي لقراءة أوضح دون أي حمل على حجم التطبيق.
 */
export type TokenType = 'c' | 's' | 'n' | 'k' | 't';
export interface Token { start: number; end: number; type: TokenType }

export const CODE_LANGS = [
  'text', 'js', 'ts', 'jsx', 'tsx', 'html', 'css', 'scss', 'json', 'bash', 'sql',
  'python', 'java', 'c', 'c++', 'c#', 'php', 'go', 'rust', 'yaml', 'xml',
];

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

/** حد أقصى للتلوين حتى لا تتباطأ الكتابة في المقاطع الضخمة */
const MAX_LENGTH = 20000;

const KEYWORDS =
  'abstract|and|as|async|await|bool|boolean|break|case|catch|char|class|const|continue|def|default|defer|delete|do|double|' +
  'elif|else|enum|export|extends|false|False|final|finally|float|fn|for|foreach|from|func|function|go|if|impl|implements|' +
  'import|in|instanceof|int|interface|is|let|long|match|mod|mut|namespace|new|nil|None|not|null|number|of|or|package|pass|' +
  'private|protected|pub|public|raise|readonly|return|self|static|string|struct|super|switch|this|throw|throws|trait|true|' +
  'True|try|type|typeof|undefined|use|using|var|void|while|with|yield|echo|fi|then|done|esac|local';

const SQL_KEYWORDS =
  'select|from|where|insert|into|values|update|set|delete|create|table|alter|drop|join|left|right|inner|outer|on|group|by|' +
  'order|having|limit|offset|and|or|not|null|as|distinct|union|primary|key|foreign|references|index|view|case|when|then|else|end';

const STRING = `"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'`;
const NUMBER = '\\b\\d+(?:\\.\\d+)?(?:px|rem|em|%|ms|s|vh|vw)?(?![\\w])';

function rules(lang: string): RegExp | null {
  const l = lang.toLowerCase();
  if (!l || l === 'text') return null;
  let comment = '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  let keyword = `\\b(?:${KEYWORDS})\\b`;
  let tag = '(?!)';
  let flags = 'g';
  if (['python', 'py', 'bash', 'sh', 'shell', 'yaml', 'yml'].includes(l)) comment = '(?<![^\\s])#[^\\n]*';
  else if (l === 'sql') {
    comment = '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
    keyword = `\\b(?:${SQL_KEYWORDS})\\b`;
    flags = 'gi';
  } else if (['html', 'xml', 'vue'].includes(l)) {
    comment = '<!--[\\s\\S]*?-->';
    keyword = '(?!)';
    tag = '<\\/?[A-Za-z][\\w:-]*|\\/?>';
  } else if (['css', 'scss'].includes(l)) {
    if (l === 'css') comment = '\\/\\*[\\s\\S]*?\\*\\/';
    keyword = '@[a-z-]+|[a-z-]+(?=\\s*:[^{}\\n]*(?:;|\\n|\\}|$))';
  } else if (l === 'json') {
    comment = '(?!)';
    keyword = '\\b(?:true|false|null)\\b';
  }
  const str = ['js', 'ts', 'jsx', 'tsx', 'go'].includes(l) ? `\\\`(?:\\\\.|[^\\\`\\\\])*\\\`|${STRING}` : STRING;
  return new RegExp(`(${comment})|(${str})|(${tag})|(${keyword})|(${NUMBER})`, flags);
}

const GROUPS: TokenType[] = ['c', 's', 't', 'k', 'n'];

export function tokenize(code: string, lang: string): Token[] {
  const re = code.length <= MAX_LENGTH ? rules(lang) : null;
  if (!re) return [];
  const out: Token[] = [];
  for (const m of code.matchAll(re)) {
    const group = GROUPS.findIndex((_, i) => m[i + 1] !== undefined);
    if (group >= 0 && m[0]) out.push({ start: m.index!, end: m.index! + m[0].length, type: GROUPS[group] });
  }
  return out;
}

/** HTML آمن: كل النص يُهرَّب، والوسوم الوحيدة المضافة هي spans التلوين */
export function highlightHtml(code: string, lang: string): string {
  let out = '';
  let last = 0;
  for (const t of tokenize(code, lang)) {
    out += escapeHtml(code.slice(last, t.start)) +
      '<span class="tok-' + t.type + '">' + escapeHtml(code.slice(t.start, t.end)) + '</span>';
    last = t.end;
  }
  return out + escapeHtml(code.slice(last));
}
