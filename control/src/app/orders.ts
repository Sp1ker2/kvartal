import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, model } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { reasonText, uah, statusText } from '@scene/format';
import { of } from 'rxjs';
import { Api, Order } from './api';
import { city, Live } from './live';

const shops: Record<number, string> = { 1: 'Пекарня «Скоринка»', 2: 'Овочі біля дому', 3: 'Сирна крамниця' };
const addresses = new Map(city.houses.map((h) => [h.id, h.address]));

@Component({
  selector: 'app-orders',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Останні замовлення</h2>
    <div class="scroll" tabindex="0" role="region" aria-label="Таблиця замовлень">
      <table>
        <thead><tr><th>Замовлення</th><th>Звідки</th><th>Куди</th><th class="num">Сума</th><th>Стан</th></tr></thead>
        <tbody>
          @for (o of live.orders(); track o.id) {
            <tr [class.open]="o.id === selected()">
              <td><button type="button" [attr.aria-expanded]="o.id === selected()" (click)="toggle(o)">{{ o.id.slice(0, 8) }}</button></td>
              <td>{{ shops[o.shopId] }}</td>
              <td>{{ addresses.get(o.address) ?? 'самовивіз' }}</td>
              <td class="num">{{ uah(o.total) }}</td>
              <td><span [class]="o.status">{{ statusText[o.status] }}</span>@if (o.reason) {<span class="why">, {{ reasonText[o.reason] ?? o.reason }}</span>}</td>
            </tr>
            @if (o.id === selected()) {
              <tr class="open">
                <td colspan="5">
                  <ol>
                    @for (h of history.value(); track h.version) {
                      <li><time>{{ h.at | date: 'HH:mm:ss.SSS' }}</time> {{ statusText[h.status] }}</li>
                    }
                  </ol>
                </td>
              </tr>
            }
          } @empty {
            <tr><td colspan="5">Замовлень поки немає. Покупці з’являться за кілька секунд.</td></tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: `
    .scroll { overflow: auto; max-height: 420px; margin-top: 12px; }
    table { width: 100%; min-width: 700px; border-collapse: collapse; font-size: 15px; }
    th { position: sticky; top: 0; background: var(--panel); text-align: left; font-weight: 500; font-size: 14px; color: var(--soft); }
    th, td { padding: 8px 16px 8px 0; white-space: nowrap; }
    td { border-top: 1px solid var(--line); }
    .open + .open td { border-top: 0; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    button { border: 0; background: none; padding: 4px 0; font-variant-numeric: tabular-nums; text-decoration: underline; text-underline-offset: 3px; }
    .open button { font-weight: 650; }
    .completed { color: var(--good); }
    .cancelled, .cancelling, .why { color: var(--soft); }
    .awaiting_payment { color: var(--warn); }
    .delivering, .paid, .delivered { color: var(--accent); }
    ol { display: flex; flex-wrap: wrap; gap: 6px 24px; padding-bottom: 8px; }
    time { color: var(--soft); font-variant-numeric: tabular-nums; margin-right: 4px; }
  `,
})
export class Orders {
  readonly live = inject(Live);
  private api = inject(Api);
  readonly selected = model<string | null>(null);
  readonly history = rxResource({
    // The status is a parameter too: the history grows together with it.
    params: () => ({ id: this.selected(), status: this.live.orders().find((o) => o.id === this.selected())?.status }),
    stream: ({ params }) => (params.id ? this.api.history(params.id) : of([])),
    defaultValue: [],
  });
  readonly shops = shops;
  readonly addresses = addresses;
  readonly uah = uah;
  readonly statusText = statusText;
  readonly reasonText = reasonText;

  toggle(o: Order) {
    this.selected.update((id) => (id === o.id ? null : o.id));
  }
}
