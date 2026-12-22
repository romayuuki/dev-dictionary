import { Injectable, computed, signal } from '@angular/core';

const LS_INSTALLED = 'dev-dictionary-installed';

/** حدث Chrome/Edge غير الموجود في أنواع TypeScript القياسية */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

/** المتصفح الحالي — يحدد خطوات التثبيت اليدوي المعروضة */
export type InstallBrowser = 'edge' | 'chromium' | 'ios' | 'safari' | 'firefox';

/** تثبيت القاموس كبرنامج مستقل (PWA) على الكمبيوتر أو الموبايل */
@Injectable({ providedIn: 'root' })
export class InstallService {
  private readonly event = signal<InstallPromptEvent | null>(
    (window as any).__installPrompt ?? null,
  );
  private readonly installed = signal(localStorage.getItem(LS_INSTALLED) === '1');
  /** مفتوح الآن كبرنامج مستقل، لا داخل تبويب متصفح */
  private readonly standalone =
    matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;

  /** وصول الحدث يعني أن البرنامج غير مثبّت، حتى لو ثُبّت سابقاً ثم حُذف */
  readonly available = computed(() => !this.standalone && (!!this.event() || !this.installed()));

  readonly browser: InstallBrowser = this.detectBrowser();

  constructor() {
    addEventListener('beforeinstallprompt', (e) => this.event.set(e as InstallPromptEvent));
    addEventListener('appinstalled', () => {
      this.event.set(null);
      this.installed.set(true);
      localStorage.setItem(LS_INSTALLED, '1');
    });
  }

  /** يفتح نافذة التثبيت الأصلية. false = غير متاحة في هذا المتصفح الآن */
  async prompt(): Promise<boolean> {
    const event = this.event();
    if (!event) return false;
    // الحدث صالح لمرة واحدة، والمتصفح يرسل غيره إن رُفض التثبيت
    this.event.set(null);
    await event.prompt();
    return true;
  }

  private detectBrowser(): InstallBrowser {
    const ua = navigator.userAgent;
    // iPad الحديث يعرّف نفسه كـ Mac، ويميّزه اللمس
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
      return 'ios';
    }
    if (/Edg/.test(ua)) return 'edge';
    if (/Firefox/.test(ua)) return 'firefox';
    if (/Chrome/.test(ua)) return 'chromium';
    return 'safari';
  }
}
