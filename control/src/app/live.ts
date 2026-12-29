import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import cityData from '@city';
import { reasonText } from '@scene/format';
import { openLive } from '@scene/live';
import type { City, Snapshot } from '@scene/types';
import { auditTime, catchError, EMPTY, exhaustMap, Observable, startWith, Subject, switchMap, timer } from 'rxjs';
import { Api, Order, State } from './api';
import { News, newsBetween } from './news';

export const city = cityData as City;

/** Everything on the board that changes by itself. Lives as long as the board. */
@Injectable()
export class Live {
  private api = inject(Api);
  private changed = new Subject<void>();
  private lastNews = 0;

  readonly snapshot = signal<Snapshot | null>(null);
  readonly state = signal<State | null>(null);
  readonly orders = signal<Order[]>([]);
  readonly news = signal<(News & { id: number; at: Date })[]>([]);
  readonly online = signal(true);

  constructor() {
    const quiet = <T>(source: Observable<T>) => source.pipe(catchError(() => EMPTY)); // the next round will try again
    timer(0, 2000)
      .pipe(exhaustMap(() => this.api.state().pipe(quiet)), takeUntilDestroyed())
      .subscribe((s) => this.state.set(s));
    // In rush hours events come many times a second: one request a second is enough.
    this.changed
      .pipe(auditTime(1000), startWith(undefined), switchMap(() => this.api.orders().pipe(quiet)), takeUntilDestroyed())
      .subscribe((list) => this.orders.set(list));

    const close = openLive('/api/control/live', {
      city: (next) => {
        const before = this.snapshot();
        if (before) newsBetween(before, next, city).forEach((n) => this.tell(n));
        this.snapshot.set(next);
      },
      order: (e) => {
        this.changed.next();
        if (e.status === 'cancelled') this.tell({ text: `Замовлення ${e.orderId.slice(0, 8)} скасовано: ${reasonText[e.reason] ?? e.reason}`, kind: 'plain' });
      },
      connected: () => {
        this.online.set(true);
        this.changed.next();
      },
      lost: () => this.online.set(false),
    });
    inject(DestroyRef).onDestroy(close);
  }

  tell(news: News) {
    this.news.update((list) => [{ ...news, id: ++this.lastNews, at: new Date() }, ...list].slice(0, 30));
  }
}
