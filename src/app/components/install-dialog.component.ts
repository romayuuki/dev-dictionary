import { ChangeDetectionStrategy, Component, EventEmitter, Output, inject } from '@angular/core';
import { InstallService } from '../core/install.service';

/** خطوات التثبيت اليدوي — تظهر حين لا يوفّر المتصفح نافذة التثبيت مباشرة */
@Component({
  selector: 'app-install-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="overlay open" (click)="onOverlay($event)">
      <div class="modal" style="max-width:480px" role="dialog" aria-modal="true"
           aria-labelledby="install-title">
        <div class="m-h">
          <h3 id="install-title">تثبيت القاموس على جهازك</h3>
          <button class="icon-btn" aria-label="إغلاق" (click)="close.emit()">✕</button>
        </div>
        <div class="m-b">
          @switch (browser) {
            @case ('firefox') {
              <p style="margin:0">
                افتح القاموس في <b>Chrome</b> أو <b>Edge</b>، ثم اضغط زر «تثبيت» من هناك.
              </p>
            }
            @case ('ios') {
              <ol class="steps">
                <li>اضغط زر المشاركة <b>Share</b> في المتصفح.</li>
                <li>اختر <b>Add to Home Screen</b>.</li>
              </ol>
            }
            @case ('safari') {
              <ol class="steps">
                <li>من شريط القوائم افتح <b>File</b>.</li>
                <li>اختر <b>Add to Dock</b>.</li>
              </ol>
            }
            @default {
              <ol class="steps">
                <li>ابحث عن أيقونة التثبيت في آخر شريط العنوان واضغطها.</li>
                <li>
                  إن لم تجدها، افتح قائمة المتصفح
                  @if (browser === 'edge') {
                    <b dir="ltr">⋯</b> ثم <b>Apps</b> ثم <b>Install this site as an app</b>.
                  } @else {
                    <b dir="ltr">⋮</b> وابحث عن <b>Install</b>.
                  }
                </li>
              </ol>
            }
          }
          <div class="note">إن كان القاموس مثبّتاً بالفعل، افتحه من قائمة البرامج على جهازك.</div>
        </div>
        <div class="m-f">
          <button class="btn primary" (click)="close.emit()">فهمت</button>
        </div>
      </div>
    </div>
  `,
})
export class InstallDialogComponent {
  @Output() close = new EventEmitter<void>();

  protected readonly browser = inject(InstallService).browser;

  protected onOverlay(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains('overlay')) this.close.emit();
  }
}
