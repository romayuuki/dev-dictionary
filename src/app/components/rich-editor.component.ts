import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DictionaryStore } from '../core/dictionary.store';
import { buildEditableCanvas } from '../core/canvas-editor.util';
import { DiagramLoadError, DiagramService } from '../core/diagram.service';
import { DIAGRAM_TEMPLATES } from '../core/diagram-templates';
import { clearCodePaint, indent, paintCode } from '../core/code-editing.util';
import { CODE_LANGS } from '../core/highlight.util';
import { editableText, setPlainEditable } from '../core/editable.util';
import { sanitizeHtml } from '../core/sanitize.util';
import { ARROW_CHARS, TEXT_SIZE_TOKENS, escapeHtml, formatDefinition, htmlToMarkup } from '../core/text.util';
import {
  CanvasModel,
  emptyCanvasModel,
  parseCanvasModel,
  serializeCanvasModel,
} from '../core/canvas-block.util';

/**
 * محرر مرئي (WYSIWYG) لحقل التعريف — SPEC-003 REQ-4 / مبدأ P3 في STORY-003:
 * التنسيق يظهر فوراً في مكانه (لون فعلي، سهم حقيقي، كتلة كود منسَّقة)، بلا أي
 * رمز نصّي ظاهر أثناء الكتابة مثل {color:#..} أو ```lang```.
 *
 * المصدر الوحيد أثناء التحرير هو DOM نفسه (contenteditable) — لا رندر متكرر
 * من نص إلى HTML أثناء الكتابة، تجنّباً لقفز المؤشر. الهيدرات (نص → HTML) تحدث
 * مرة واحدة فقط عند فتح المحرر (تغيّر resetKey)، والتسلسل العكسي (HTML → نص)
 * يحدث عند الطلب فقط عبر getMarkup() — نمط "غير متحكَّم فيه" بعد أول هيدرات.
 */
@Component({
  selector: 'app-rich-editor',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="re" [class.full]="full()">
    <div class="fmt-toolbar">
      <span class="fmt-group" title="تنسيق النص">
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="wrapTag('strong')">B</button>
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="wrapTag('em')" style="font-style:italic">I</button>
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="wrapTag('code')" title="كود مضمَّن">&lt;/&gt;</button>
      </span>

      <span class="fmt-sep"></span>

      <span class="fmt-group" title="لوّن النص المحدَّد">
        <label class="color-swatch" [style.background]="lastColor">
          <input type="color" [(ngModel)]="lastColor" [ngModelOptions]="{standalone:true}"
                 (mousedown)="keepFocus($event)" (change)="applyColor(lastColor)" />
        </label>
      </span>

      <span class="fmt-group" title="حجم النص المحدَّد">
        @for (s of sizeOptions; track s.key) {
          <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="applySize(s.key)">{{ s.label }}</button>
        }
      </span>

      <span class="fmt-sep"></span>

      <span class="fmt-group" title="قوائم">
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="insertList('ul')">• قائمة</button>
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="insertList('ol')">1. ترقيم</button>
      </span>

      <span class="fmt-sep"></span>

      <span class="fmt-group arrow-picker">
        <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="arrowMenuOpen.set(!arrowMenuOpen())">
          ⟶ سهم
        </button>
        @if (arrowMenuOpen()) {
          <div class="arrow-menu">
            @for (a of arrows; track a) {
              <button type="button" (mousedown)="keepFocus($event)" (click)="insertArrow(a)">{{ a }}</button>
            }
          </div>
        }
      </span>

      <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="toggleLinkPicker()">
        🔗 إشارة إلى شرح موجود
      </button>

      <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="insertCodeBlock()">
        🧱 كتلة كود
      </button>

      <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="insertMermaid()">
        📊 مخطط
      </button>

      <button type="button" class="btn sm ghost" (mousedown)="keepFocus($event)" (click)="insertCanvas()">
        🖼 لوحة رسم
      </button>

      <button type="button" class="btn sm ghost re-full-btn" (mousedown)="keepFocus($event)" (click)="toggleFull()"
              [attr.aria-pressed]="full()">
        {{ full() ? '🗗 تصغير' : '⛶ تكبير' }}
      </button>
    </div>

    @if (linkPickerOpen()) {
      <div class="link-picker">
        <input class="inp" [(ngModel)]="linkQuery" placeholder="ابحث عن العنصر المراد الإشارة إليه…" />
        <div class="link-results">
          @for (n of linkMatches(); track n.id) {
            <button type="button" class="link-result" (click)="insertLink(n)">{{ n.title }}</button>
          } @empty {
            <div class="link-empty">لا نتائج</div>
          }
        </div>
      </div>
    }

    <div #editorEl class="rich-editor inp" contenteditable="true" spellcheck="false"
         (paste)="onPaste($event)" (keydown)="onKeydown($event)" (click)="onEditorClick($event)"
         (mousedown)="onEditorMousedown($event)"
         (input)="onEditorInput($event)" (change)="onEditorChange($event)"></div>
    </div>
  `,
})
export class RichEditorComponent {
  private readonly store = inject(DictionaryStore);
  private readonly diagrams = inject(DiagramService);
  private readonly previewTimers = new Map<HTMLElement, number>();

  /** أي قيمة جديدة (مرجعياً) تُعيد بناء محتوى المحرر من الصفر — تُستخدم عند فتح نافذة تعديل جديدة */
  readonly resetKey = input<unknown>(null);
  readonly initialMarkup = input<string>('');
  /** عقدة تُستبعد من نتائج البحث (العقدة قيد التعديل نفسها) */
  readonly excludeId = input<string | null>(null);

  private readonly editorEl = viewChild.required<ElementRef<HTMLDivElement>>('editorEl');

  protected lastColor = '#e11d48';
  protected readonly sizeOptions: { key: keyof typeof TEXT_SIZE_TOKENS; label: string }[] = [
    { key: 'sm', label: 'A صغير' },
    { key: 'lg', label: 'A كبير' },
    { key: 'xl', label: 'A أكبر' },
  ];
  protected readonly arrows = ARROW_CHARS;
  protected readonly arrowMenuOpen = signal(false);
  protected readonly linkPickerOpen = signal(false);
  protected readonly full = signal(false);
  protected linkQuery = '';

  /** آخر Range فعّال داخل المحرر — يُحفَظ عند كل تغيّر تحديد حتى لا يضيع عند الضغط على أزرار شريط الأدوات */
  private savedRange: Range | null = null;

  /** النص المحمَّل كما هو، وصورته بعد المرور بالمحرر — لمعرفة هل غيّر المستخدم شيئاً */
  private loadedMarkup = '';
  private baselineMarkup = '';

  /** دوال تنظيف مستمعي كل لوحة رسم تفاعلية حالية — تُستدعى عند إعادة الهيدرات أو تدمير المكوّن */
  private canvasDisposers: (() => void)[] = [];

  constructor() {
    // إعادة الهيدرات فقط عند تغيّر مرجع resetKey (فتح نافذة جديدة) — لا عند كل حرف يُكتب
    effect(() => {
      this.resetKey();
      queueMicrotask(() => this.hydrate(this.initialMarkup()));
    });

    document.addEventListener('selectionchange', this.onSelectionChange);
    document.addEventListener('keydown', this.onEscape, true);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('selectionchange', this.onSelectionChange);
      document.removeEventListener('keydown', this.onEscape, true);
      this.disposeCanvases();
      cancelAnimationFrame(this.paintFrame);
      clearCodePaint();
      this.previewTimers.forEach((t) => clearTimeout(t));
    });
  }

  private disposeCanvases(): void {
    for (const dispose of this.canvasDisposers) dispose();
    this.canvasDisposers = [];
  }

  private readonly onSelectionChange = (): void => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (this.isInsideEditor(range.commonAncestorContainer)) this.savedRange = range.cloneRange();
  };

  private hydrate(markup: string): void {
    this.disposeCanvases();
    const el = this.editorEl().nativeElement;
    el.innerHTML = formatDefinition(markup) || '<p><br></p>';
    this.normalizeForEditing(el);
    this.savedRange = null;
    this.loadedMarkup = markup;
    this.baselineMarkup = htmlToMarkup(el);
  }

  /** يحوّل كتل الكود والمخططات المعروضة (للقراءة) إلى صيغتها القابلة للتحرير المباشر */
  private normalizeForEditing(container: HTMLElement): void {
    (Array.from(container.querySelectorAll('.code-block')) as HTMLElement[]).forEach((el) => {
      const lang = el.getAttribute('data-lang') || 'text';
      const codeText = el.querySelector('code')?.textContent ?? '';
      el.contentEditable = 'false';
      this.fillCodeBlock(el, lang, codeText);
    });
    (Array.from(container.querySelectorAll('.mermaid-figure')) as HTMLElement[]).forEach((el) => {
      const codeText = el.querySelector('.mermaid-src')?.textContent ?? el.getAttribute('data-mermaid') ?? '';
      el.contentEditable = 'false';
      el.removeAttribute('data-mermaid');
      el.innerHTML = '<pre class="mermaid-src">' + escapeHtml(codeText) + '</pre>';
      setPlainEditable(el.querySelector('pre')!);
    });
    (Array.from(container.querySelectorAll('.canvas-figure')) as HTMLElement[]).forEach((el) => {
      const json = el.getAttribute('data-canvas') ?? '';
      this.mountCanvas(el, parseCanvasModel(json) ?? emptyCanvasModel());
    });
    container.querySelectorAll<HTMLElement>('.mermaid-figure').forEach((el) => this.addMermaidHeader(el));
    this.schedulePaint();
  }

  // ---------- محتوى كتلة الكود: اللغة + المسافة البادئة + التلوين ----------

  private fillCodeBlock(block: HTMLElement, lang: string, code: string): void {
    block.innerHTML = '<div class="code-block-h"></div><pre><code>' + escapeHtml(code) + '</code></pre>';
    setPlainEditable(block.querySelector('code')!);

    const select = document.createElement('select');
    select.className = 'lang-tag';
    select.setAttribute('aria-label', 'لغة الكود');
    // لغة محفوظة من قبل وليست في القائمة تبقى كما هي
    for (const value of CODE_LANGS.includes(lang) ? CODE_LANGS : [lang, ...CODE_LANGS]) {
      select.add(new Option(value, value, value === lang, value === lang));
    }

    const spacer = document.createElement('span');
    block.querySelector('.code-block-h')!.append(
      select,
      spacer,
      this.indentButton(false),
      this.indentButton(true),
      this.deleteButton(),
    );
  }

  /** للموبايل: لا يوجد زر Tab في لوحة المفاتيح */
  private indentButton(outdent: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm ghost code-indent';
    btn.dataset['outdent'] = outdent ? '1' : '';
    btn.textContent = outdent ? '⇤' : '⇥';
    btn.title = outdent ? 'تقليل المسافة (Shift+Tab)' : 'زيادة المسافة (Tab)';
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }

  private paintFrame = 0;

  protected schedulePaint(): void {
    cancelAnimationFrame(this.paintFrame);
    this.paintFrame = requestAnimationFrame(() => paintCode(this.editorEl().nativeElement));
  }

  // ---------- حذف كتلة (كود / مخطط / لوحة) ----------

  private deleteButton(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm ghost block-del';
    btn.contentEditable = 'false';
    btn.textContent = '🗑 حذف';
    return btn;
  }

  private addMermaidHeader(figure: HTMLElement): void {
    const head = document.createElement('div');
    head.className = 'block-head';
    const name = document.createElement('span');
    name.textContent = 'مخطط';

    const templates = document.createElement('select');
    templates.className = 'diagram-template';
    templates.setAttribute('aria-label', 'قوالب المخطط');
    templates.add(new Option('قوالب…', ''));
    DIAGRAM_TEMPLATES.forEach((t, i) => templates.add(new Option(t.label, String(i))));

    head.append(name, templates, this.deleteButton());
    figure.prepend(head);

    const preview = document.createElement('div');
    preview.className = 'diagram-preview';
    preview.innerHTML = '<p class="diagram-error" role="status" hidden></p><div class="diagram-canvas"></div>';
    figure.append(preview);
    this.schedulePreview(figure, 0);
  }

  // ---------- معاينة المخطط أثناء الكتابة ----------

  protected onEditorInput(e: Event): void {
    this.schedulePaint();
    const figure = (e.target as HTMLElement).closest?.<HTMLElement>('.mermaid-figure');
    if (figure) this.schedulePreview(figure);
  }

  protected onEditorChange(e: Event): void {
    this.schedulePaint();
    const select = e.target as HTMLSelectElement;
    if (!select.classList.contains('diagram-template')) return;
    const template = DIAGRAM_TEMPLATES[Number(select.value)];
    const figure = select.closest<HTMLElement>('.mermaid-figure');
    const src = figure?.querySelector<HTMLElement>('.mermaid-src');
    if (select.value && template && figure && src) {
      // insertText حتى يُرجع Ctrl+Z ما كان مكتوباً قبل القالب
      src.focus();
      window.getSelection()?.selectAllChildren(src);
      document.execCommand('insertText', false, template.code);
      this.schedulePreview(figure, 0);
    }
    select.value = '';
  }

  private schedulePreview(figure: HTMLElement, delay = 500): void {
    clearTimeout(this.previewTimers.get(figure));
    this.previewTimers.set(figure, window.setTimeout(() => void this.renderPreview(figure), delay));
  }

  private async renderPreview(figure: HTMLElement): Promise<void> {
    const src = figure.querySelector<HTMLElement>('.mermaid-src');
    const error = figure.querySelector<HTMLElement>('.diagram-error');
    const canvas = figure.querySelector<HTMLElement>('.diagram-canvas');
    if (!src || !error || !canvas) return;

    const code = editableText(src);
    if (!code.trim()) {
      canvas.innerHTML = '';
      error.hidden = true;
      return;
    }
    try {
      const svg = await this.diagrams.toSvg(code);
      if (editableText(src) !== code) return; // تغيّر النص أثناء الرسم
      canvas.innerHTML = svg;
      error.hidden = true;
    } catch (e) {
      if (editableText(src) !== code) return;
      // آخر رسمة صحيحة تبقى ظاهرة تحت رسالة الخطأ
      const line = /line (\d+)/i.exec(String((e as Error)?.message ?? ''))?.[1];
      error.textContent = e instanceof DiagramLoadError
        ? e.message
        : 'خطأ في صياغة المخطط' + (line ? ' عند السطر ' + line : '') + '. راجع الأسهم والأقواس.';
      error.hidden = false;
    }
  }

  protected onEditorMousedown(e: MouseEvent): void {
    if ((e.target as HTMLElement).closest('.block-del, .code-indent')) e.preventDefault();
  }

  /** ضغطتان: الأولى تطلب التأكيد والثانية تحذف — لا حذف بالخطأ */
  protected onEditorClick(e: MouseEvent): void {
    const step = (e.target as HTMLElement).closest<HTMLButtonElement>('.code-indent');
    if (step) {
      const code = step.closest('.code-block')?.querySelector('code');
      if (code) indent(code, !!step.dataset['outdent']);
      return;
    }
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.block-del');
    if (!btn) return;
    if (!btn.classList.contains('danger')) {
      btn.classList.add('danger');
      btn.textContent = 'تأكيد الحذف؟';
      setTimeout(() => {
        btn.classList.remove('danger');
        btn.textContent = '🗑 حذف';
      }, 3000);
      return;
    }
    btn.closest('.code-block, .mermaid-figure, .canvas-figure')?.remove();
    this.schedulePaint();
    const el = this.editorEl().nativeElement;
    if (!el.firstElementChild) el.insertAdjacentHTML('beforeend', '<p><br></p>');
  }

  // ---------- تكبير مساحة الكتابة ----------

  protected toggleFull(): void {
    this.full.update((v) => !v);
    this.focusEditor();
  }

  /** Esc يُصغّر أولاً بدل أن يغلق نافذة التعديل ويضيع ما كُتب */
  private readonly onEscape = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.full()) return;
    e.stopPropagation();
    this.full.set(false);
  };

  /** يبني لوحة الرسم التفاعلية داخل figure معطى، ويُبقي data-canvas متزامناً مع كل تعديل */
  private mountCanvas(figure: HTMLElement, model: CanvasModel): void {
    figure.contentEditable = 'false';
    figure.setAttribute('data-canvas', serializeCanvasModel(model));
    figure.innerHTML = '';
    const dispose = buildEditableCanvas(figure, model, (next) => {
      figure.setAttribute('data-canvas', serializeCanvasModel(next));
    });
    this.canvasDisposers.push(dispose);
    figure.querySelector('.canvas-toolbar')?.appendChild(this.deleteButton());
  }

  /** يُقرأ من الأب (node-editor) عند الحفظ — نقطة السحب الوحيدة لتحويل DOM إلى نصّ مُعلَّم */
  getMarkup(): string {
    const current = htmlToMarkup(this.editorEl().nativeElement);
    // بلا أي تغيير: نُعيد النص الأصلي حرفياً، فلا يُعاد تنسيقه عند الحفظ
    return current === this.baselineMarkup ? this.loadedMarkup : current;
  }

  /** يُعيد بناء محتوى المحرر بالكامل من نصّ مُعلَّم جديد — تُستخدم بعد عملية تُعدّل def خارجياً (مثل تقسيم إلى عقد) */
  setMarkup(markup: string): void {
    this.hydrate(markup);
  }

  /** يُدرج نصّاً عادياً عند موضع المؤشر — تُستخدم من نافذة الإدراج بعد OCR */
  insertPlainText(text: string): void {
    this.focusEditor();
    const range = this.currentRangeOrEnd();
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    this.applyRange(range);
  }

  // ---------- أدوات التحديد ----------

  protected keepFocus(e: MouseEvent): void {
    // يمنع فقدان تحديد النص عند الضغط على زر شريط الأدوات (mousedown يسبق blur)
    e.preventDefault();
  }

  private isInsideEditor(node: Node | null): boolean {
    const el = this.editorEl()?.nativeElement;
    return !!el && !!node && el.contains(node);
  }

  private currentRangeOrEnd(): Range {
    if (this.savedRange && this.isInsideEditor(this.savedRange.commonAncestorContainer)) {
      return this.savedRange.cloneRange();
    }
    const el = this.editorEl().nativeElement;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    return range;
  }

  /** موضع إدراج كتلة: لو المؤشر داخل كتلة أخرى توضع الجديدة بعدها لا داخلها (وإلا تضيع عند الحفظ) */
  private blockInsertRange(): Range {
    const range = this.currentRangeOrEnd();
    const node = range.startContainer;
    const host = (node instanceof Element ? node : node.parentElement)?.closest(
      '.code-block, .mermaid-figure, .canvas-figure',
    );
    if (host && this.isInsideEditor(host)) {
      range.setStartAfter(host);
      range.collapse(true);
    }
    return range;
  }

  private applyRange(range: Range): void {
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
    this.savedRange = range.cloneRange();
  }

  private focusEditor(): void {
    this.editorEl().nativeElement.focus();
  }

  // ---------- تنسيق مضمَّن: عريض / مائل / كود ----------

  protected wrapTag(tag: 'strong' | 'em' | 'code'): void {
    const range = this.currentRangeOrEnd();
    if (range.collapsed || !this.isInsideEditor(range.commonAncestorContainer)) {
      this.toastHint();
      return;
    }
    const el = document.createElement(tag);
    el.appendChild(range.extractContents());
    range.insertNode(el);

    const after = document.createRange();
    after.selectNodeContents(el);
    this.applyRange(after);
    this.focusEditor();
  }

  private wrapStyle(style: string): void {
    const range = this.currentRangeOrEnd();
    if (range.collapsed || !this.isInsideEditor(range.commonAncestorContainer)) {
      this.toastHint();
      return;
    }
    const span = document.createElement('span');
    span.setAttribute('style', style);
    span.appendChild(range.extractContents());
    range.insertNode(span);

    const after = document.createRange();
    after.selectNodeContents(span);
    this.applyRange(after);
    this.focusEditor();
  }

  protected applyColor(hex: string): void {
    if (!/^#[0-9a-fA-F]{3,8}$/.test(hex)) return;
    this.wrapStyle('color:' + hex);
  }

  protected applySize(key: keyof typeof TEXT_SIZE_TOKENS): void {
    this.wrapStyle('font-size:' + TEXT_SIZE_TOKENS[key]);
  }

  /** تلميح بسيط داخل نفس العنصر بدل الاعتماد على toast خارجي (المحرر مستقل بذاته) */
  private toastHint(): void {
    this.focusEditor();
  }

  // ---------- قوائم ----------

  protected insertList(kind: 'ul' | 'ol'): void {
    const range = this.currentRangeOrEnd();
    if (!this.isInsideEditor(range.commonAncestorContainer)) return;

    const text = range.toString();
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const list = document.createElement(kind);
    for (const line of lines.length ? lines : ['']) {
      const li = document.createElement('li');
      li.textContent = line;
      list.appendChild(li);
    }

    range.deleteContents();
    range.insertNode(list);

    const lastLi = list.lastElementChild;
    if (lastLi) {
      const after = document.createRange();
      after.selectNodeContents(lastLi);
      after.collapse(false);
      this.applyRange(after);
    }
    this.focusEditor();
  }

  // ---------- أسهم ----------

  protected insertArrow(char: string): void {
    this.arrowMenuOpen.set(false);
    const range = this.currentRangeOrEnd();
    const span = document.createElement('span');
    span.className = 'arrow';
    span.textContent = char;
    range.deleteContents();
    range.insertNode(span);
    range.setStartAfter(span);
    range.collapse(true);
    this.applyRange(range);
    this.focusEditor();
  }

  // ---------- كتلة كود ----------

  protected insertCodeBlock(): void {
    const range = this.blockInsertRange();
    const wrapper = document.createElement('div');
    wrapper.className = 'code-block';
    wrapper.contentEditable = 'false';
    this.fillCodeBlock(wrapper, 'js', '// اكتب الكود هنا');

    range.deleteContents();
    range.insertNode(wrapper);
    const after = document.createElement('p');
    after.innerHTML = '<br>';
    wrapper.after(after);

    const codeEl = wrapper.querySelector('code');
    if (codeEl) {
      const sel = document.createRange();
      sel.selectNodeContents(codeEl);
      this.applyRange(sel);
      (codeEl as HTMLElement).focus();
    }
    this.schedulePaint();
  }

  // ---------- مخطط Mermaid ----------

  protected insertMermaid(): void {
    const range = this.blockInsertRange();
    const figure = document.createElement('figure');
    figure.className = 'mermaid-figure';
    figure.contentEditable = 'false';
    figure.innerHTML = '<pre class="mermaid-src">graph TD\n  A[البداية] --&gt; B[النهاية]</pre>';
    setPlainEditable(figure.querySelector('pre')!);
    this.addMermaidHeader(figure);

    range.deleteContents();
    range.insertNode(figure);
    const after = document.createElement('p');
    after.innerHTML = '<br>';
    figure.after(after);

    const pre = figure.querySelector('.mermaid-src');
    if (pre) {
      const sel = document.createRange();
      sel.selectNodeContents(pre);
      this.applyRange(sel);
      (pre as HTMLElement).focus();
    }
  }

  // ---------- لوحة رسم تفاعلية (أشكال + أسهم + ألوان) ----------

  protected insertCanvas(): void {
    const range = this.blockInsertRange();
    const figure = document.createElement('figure');
    figure.className = 'canvas-figure';

    range.deleteContents();
    range.insertNode(figure);
    const after = document.createElement('p');
    after.innerHTML = '<br>';
    figure.after(after);

    this.mountCanvas(figure, emptyCanvasModel());
    this.focusEditor();
  }

  // ---------- روابط داخلية ----------

  protected toggleLinkPicker(): void {
    this.linkQuery = '';
    this.linkPickerOpen.update((v) => !v);
  }

  protected linkMatches(): { id: string; title: string }[] {
    const q = this.linkQuery.trim().toLowerCase();
    const currentId = this.excludeId();
    const results: { id: string; title: string }[] = [];
    for (const cat of this.store.categories()) {
      this.store.walk(cat.children, (n) => {
        if (n.id === currentId) return;
        if (!q || n.title.toLowerCase().includes(q)) results.push({ id: n.id, title: n.title });
      });
    }
    return results.slice(0, 30);
  }

  protected insertLink(n: { id: string; title: string }): void {
    const range = this.currentRangeOrEnd();
    const a = document.createElement('a');
    a.className = 'ref-link';
    a.setAttribute('data-ref-id', n.id);
    a.textContent = n.title;
    range.deleteContents();
    range.insertNode(a);
    range.setStartAfter(a);
    range.collapse(true);
    this.applyRange(range);

    this.linkPickerOpen.set(false);
    this.linkQuery = '';
    this.focusEditor();
  }

  // ---------- لصق آمن ----------

  /** يمنع لصق HTML خام من Word/الويب — يُنقّى بقائمة سماح مغلقة أولاً (NFR-5) */
  protected onPaste(e: ClipboardEvent): void {
    // داخل الكود/المخطط/أشكال اللوحة اللصق نص خام يتكفّل به المتصفح
    if ((e.target as HTMLElement).closest?.('.code-block, .mermaid-figure, .canvas-figure')) return;
    e.preventDefault();
    const html = e.clipboardData?.getData('text/html');
    const range = this.currentRangeOrEnd();
    range.deleteContents();

    if (html) {
      const clean = sanitizeHtml(html);
      const frag = document.createRange().createContextualFragment(clean);
      range.insertNode(frag);
    } else {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      range.insertNode(document.createTextNode(text));
    }
    range.collapse(false);
    this.applyRange(range);
  }

  protected onKeydown(e: KeyboardEvent): void {
    // Tab داخل الكود والمخطط مسافة بادئة بدل الانتقال لعنصر آخر
    const field = (e.target as HTMLElement).closest?.<HTMLElement>('.code-block code, .mermaid-src');
    if (field && e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (indent(field, e.shiftKey)) e.preventDefault();
      return;
    }
    if (field) {
      // Ctrl+A يحدد الكود وحده — وإلا يحدد المحرر كله فيُمسح مع أول حرف
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') {
        e.preventDefault();
        window.getSelection()?.selectAllChildren(field);
      }
      return; // لا عريض/مائل داخل الكود
    }
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      this.wrapTag('strong');
    } else if (e.key.toLowerCase() === 'i') {
      e.preventDefault();
      this.wrapTag('em');
    }
  }
}
