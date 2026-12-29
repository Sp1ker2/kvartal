import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { CityMap } from './city-map';
import { Live } from './live';
import { Orders } from './orders';
import { Proof } from './proof';
import { TroublePanel } from './trouble';

@Component({
  selector: 'app-board',
  imports: [CityMap, Proof, TroublePanel, Orders, DatePipe],
  providers: [Live],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-proof class="panel" />
    <section class="city">
      <app-city-map [dark]="dark()" [selected]="selected()" />
      <dl>
        @for (n of numbers(); track n.name) { <div><dt>{{ n.name }}</dt><dd>{{ n.value }}</dd></div> }
      </dl>
    </section>
    <div class="side">
      <app-trouble class="panel" />
      <section class="panel news">
        <h2>Що відбувається</h2>
        @if (!live.online()) { <p class="soft">Зв’язок втрачено, з’єднуємося…</p> }
        <ul aria-live="polite">
          @for (n of live.news(); track n.id) {
            <li [class]="n.kind"><time>{{ n.at | date: 'HH:mm:ss' }}</time>{{ n.text }}</li>
          } @empty { <li class="soft">Поки що все спокійно.</li> }
        </ul>
      </section>
    </div>
    <app-orders class="panel orders" [(selected)]="selected" />
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr) 420px; gap: 16px; padding: 0 16px 16px; }
    app-proof, app-orders { grid-column: 1 / -1; }
    .city { position: relative; min-height: 560px; }
    app-city-map { position: absolute; inset: 0; }
    dl { position: absolute; left: 8px; top: 8px; margin: 0; display: grid; gap: 2px; font-size: 14px; pointer-events: none; }
    dl div { display: flex; gap: 8px; }
    dt { color: var(--soft); }
    dd { margin: 0; font-weight: 650; font-variant-numeric: tabular-nums; }
    .side { display: grid; grid-template-rows: auto minmax(200px, 1fr); gap: 16px; min-width: 0; }
    .news { display: flex; flex-direction: column; min-height: 0; }
    .news ul { flex: 1 1 0; min-height: 140px; overflow-y: auto; margin-top: 10px; font-size: 15px; display: grid; gap: 6px; align-content: start; }
    .news li { display: grid; grid-template-columns: 68px 1fr; line-height: 1.35; }
    .news li.soft { display: block; }
    time { color: var(--soft); font-size: 14px; font-variant-numeric: tabular-nums; }
    .bad { color: var(--accent); } .good { color: var(--good); } .soft { color: var(--soft); }
    @media (max-width: 1000px) {
      :host { grid-template-columns: minmax(0, 1fr); padding: 0 12px 12px; }
      .city { min-height: 0; display: grid; gap: 12px; }
      app-city-map { position: static; height: 340px; order: -1; }
      dl { position: static; padding: 0 12px; }
    }
  `,
})
export class Board {
  readonly dark = input.required<boolean>();
  readonly live = inject(Live);
  readonly selected = signal<string | null>(null);
  readonly numbers = computed(() => {
    const d = this.live.state()?.delivery;
    if (!d) return [];
    return [
      { name: 'Кур’єрів на зв’язку', value: `${d.couriers} із ${d.couriers + d.lost}` },
      { name: 'Чекають на кур’єра', value: `${d.waiting}` },
      { name: 'Доставлено за 10 хвилин', value: `${d.delivered}` },
      { name: 'З них дорогою з іншим замовленням', value: `${d.joined}` },
      { name: 'Зазвичай від оплати до дверей', value: `${Math.round(d.medianSeconds)} с` },
      { name: 'Передано іншому кур’єру', value: `${d.handovers}` },
    ];
  });
}
