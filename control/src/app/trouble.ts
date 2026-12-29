import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { interval, map, Observable } from 'rxjs';
import { Api } from './api';
import { city, Live } from './live';

interface Trouble {
  id: string;
  title: string;
  about: string;
  seconds: number;
  start: () => Observable<unknown>;
  news?: string;
}

@Component({
  selector: 'app-trouble',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Зламайте щось</h2>
    <p class="lead">Усе полагодиться саме. Стежте за сумами.</p>
    <ul>
      @for (t of troubles; track t.id) {
        <li>
          <button type="button" (click)="run(t)" [disabled]="left(t) > 0" [class.on]="left(t) > 0">
            <b>{{ t.title }}</b>
            <span>{{ left(t) > 0 ? 'ще ' + left(t) + ' с' : t.about }}</span>
          </button>
        </li>
      }
    </ul>
    @if (failed()) { <p class="failed" role="alert">Не вийшло. Повторіть за кілька секунд.</p> }
  `,
  styles: `
    .lead { color: var(--soft); font-size: 15px; margin: 2px 0 14px; }
    ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; }
    li { display: grid; }
    li:first-child { grid-column: 1 / -1; }
    button { text-align: left; padding: 11px 14px; border: 0; border-radius: var(--radius); background: var(--inset); display: grid; align-content: start; gap: 1px; }
    button:hover:not(:disabled) { background: var(--line); }
    b { font-weight: 600; }
    span { font-size: 14px; line-height: 1.35; color: var(--soft); font-variant-numeric: tabular-nums; }
    .on { opacity: 1; background: var(--accent); color: var(--on-accent); }
    .on span { color: inherit; }
    .failed { margin-top: 10px; color: var(--accent); font-size: 15px; }
  `,
})
export class TroublePanel {
  private api = inject(Api);
  private live = inject(Live);
  private until = signal<Record<string, number>>({});
  private now = toSignal(interval(500).pipe(map(() => Date.now())), { initialValue: Date.now() });
  private bridges = city.edges.filter((e) => e.bridge);
  readonly failed = signal(false);

  readonly troubles: Trouble[] = [
    { id: 'rush', title: 'Година пік', about: 'у 8 разів більше замовлень', seconds: 30, start: () => this.api.rush(), news: 'Година пік: замовлення посипалися' },
    { id: 'break', title: 'Кур’єр зник', about: 'з посилкою в сумці', seconds: 25, start: () => this.api.breakCourier() },
    { id: 'refuse', title: 'Оплата не відповідає', about: 'замовлення чекають і повторюють', seconds: 20, start: () => this.api.outage('refuse'), news: 'Службу платежів вимкнено' },
    { id: 'lose_response', title: 'Відповіді губляться', about: 'гроші пішли, але ніхто не дізнався', seconds: 20, start: () => this.api.outage('lose_response'), news: 'Платежі проходять, але відповіді губляться' },
    ...this.bridges.map((b) => ({ id: `road${b.id}`, title: `Закрити ${b.bridge!.toLowerCase()}`, about: 'кур’єри поїдуть в об’їзд', seconds: 40, start: () => this.api.closeRoad(b.id) })),
  ];
  private destroyed = takeUntilDestroyed();

  private ends = computed(() => {
    const now = this.now();
    return Object.fromEntries(Object.entries(this.until()).map(([id, end]) => [id, Math.max(0, Math.ceil((end - now) / 1000))]));
  });
  left = (t: Trouble) => this.ends()[t.id] ?? 0;

  run(t: Trouble) {
    this.failed.set(false);
    t.start().pipe(this.destroyed).subscribe({
      next: () => {
        // The payment service has one switch: a new outage replaces the old one.
        const off: Record<string, number> = t.id === 'refuse' ? { lose_response: 0 } : t.id === 'lose_response' ? { refuse: 0 } : {};
        this.until.update((u) => ({ ...u, ...off, [t.id]: Date.now() + t.seconds * 1000 }));
        if (t.news) this.live.tell({ text: t.news, kind: 'bad' });
      },
      error: () => this.failed.set(true),
    });
  }
}
