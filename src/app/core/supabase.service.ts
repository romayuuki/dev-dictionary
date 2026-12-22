import { Injectable } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';

/** مهلة الطلب الواحد — اتصال معلّق يُعامل كانقطاع ثم تُعاد المحاولة */
const REQUEST_TIMEOUT_MS = 20_000;

/** النسخة المحفوظة على السيرفر. stamp يميّزها، فلا نكتب فوق نسخة لم نقرأها */
export interface RemoteSnapshot {
  id: unknown;
  data: any;
  stamp: string | null;
}

export type SaveResult =
  | { status: 'saved'; snapshot: RemoteSnapshot }
  /** تغيّرت نسخة السيرفر منذ آخر قراءة — لم يُكتب شيء */
  | { status: 'conflict' }
  | { status: 'failed'; error: string };

@Injectable({ providedIn: 'root' })
export class SupabaseService {
  private client: SupabaseClient;

  constructor() {
    this.client = createClient(environment.supabase.url, environment.supabase.anonKey);
  }

  /**
   * يحفظ فقط إن كانت نسخة السيرفر هي نفسها known (آخر نسخة قرأناها).
   * الشرط داخل أمر التحديث نفسه، فلا يمكن أن يدخل جهاز آخر بين الفحص والكتابة.
   */
  async saveData(data: any, known: RemoteSnapshot | null): Promise<SaveResult> {
    try {
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const table = this.client.from('dictionary');
      if (!known) {
        const { data: row, error } = await table
          .insert([{ data }])
          .select('id, updated_at')
          .abortSignal(signal)
          .single();
        if (error) return { status: 'failed', error: error.message };
        return { status: 'saved', snapshot: { id: row.id, data, stamp: row.updated_at } };
      }

      const update = table
        .update({ data, updated_at: new Date().toISOString() })
        .eq('id', known.id as string);
      const guarded =
        known.stamp === null ? update.is('updated_at', null) : update.eq('updated_at', known.stamp);
      const { data: rows, error } = await guarded.select('id, updated_at').abortSignal(signal);
      if (error) return { status: 'failed', error: error.message };
      if (!rows?.length) return { status: 'conflict' };
      return { status: 'saved', snapshot: { id: known.id, data, stamp: rows[0].updated_at } };
    } catch (err: any) {
      return { status: 'failed', error: err.message };
    }
  }

  /** اقرأ البيانات من Supabase — snapshot فارغ يعني أن الجدول بلا صفوف */
  async loadData(): Promise<{ snapshot: RemoteSnapshot | null; error?: string }> {
    try {
      const { data, error } = await this.client
        .from('dictionary')
        .select('id, data, updated_at')
        .limit(1)
        .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS))
        .maybeSingle();

      if (error) return { snapshot: null, error: error.message };
      return {
        snapshot: data ? { id: data.id, data: data.data, stamp: data.updated_at ?? null } : null,
      };
    } catch (err: any) {
      return { snapshot: null, error: err.message };
    }
  }

  /**
   * يشترك في تغييرات جدول dictionary لحظياً — أي حفظ من جهاز آخر (أو نافذة أخرى)
   * يصل هنا فوراً عبر Supabase Realtime، فيتحقق التزامن بين اللوكل والموقع المنشور.
   */
  subscribeToChanges(onChange: (snapshot: RemoteSnapshot) => void): () => void {
    const channel = this.client
      .channel('dictionary-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dictionary' },
        (payload: any) => {
          const row = payload.new;
          if (row?.data) onChange({ id: row.id, data: row.data, stamp: row.updated_at ?? null });
        },
      )
      .subscribe();

    return () => {
      this.client.removeChannel(channel);
    };
  }
}
