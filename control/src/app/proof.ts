import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { uah } from '@scene/format';
import { Live } from './live';

/** Two databases that share no transaction, side by side. */
@Component({
  selector: 'app-proof',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 [class]="verdict().kind" role="status">{{ verdict().text }}</h2>
    <table>
      <thead>
        <tr><th scope="col"><span class="sr">Що звіряємо</span></th><th scope="col">Служба замовлень</th><th scope="col">Служба платежів</th></tr>
      </thead>
      <tbody>
        <tr><th scope="row">Утримано до доставки</th><td>{{ sum(s()?.stock?.heldTotal) }}</td><td>{{ sum(s()?.money?.escrow) }}</td></tr>
        <tr><th scope="row">За доставлені замовлення</th><td>{{ sum(s()?.stock?.settledTotal) }}</td><td>{{ sum(s()?.money?.settled) }}</td></tr>
      </tbody>
    </table>
    <ul>
      <li>Сума всіх рахунків: <b>{{ sum(s()?.money?.totalBalance) }}</b></li>
      <li>Помилок у залишках товару: <b>{{ s()?.stock?.wrongProducts ?? '…' }}</b></li>
      <li>Наша комісія: <b>{{ sum(s()?.money?.revenue) }}</b></li>
    </ul>
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(230px, 1fr) auto minmax(240px, auto); gap: 16px 40px; align-items: center; }
    h2 { font-size: 24px; line-height: 1.2; }
    .good { color: var(--good); } .wait { color: var(--warn); } .bad { color: var(--accent); }
    table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
    th { text-align: left; font-weight: 400; color: var(--soft); font-size: 14px; padding: 3px 28px 3px 0; }
    td { text-align: right; font-weight: 650; font-size: 18px; padding: 3px 0 3px 28px; white-space: nowrap; }
    thead th + th { text-align: right; padding: 0 0 0 28px; }
    ul { font-size: 14px; color: var(--soft); display: grid; gap: 4px; font-variant-numeric: tabular-nums; }
    b { color: var(--ink); font-weight: 650; }
    .sr { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
    @media (max-width: 1000px) { :host { grid-template-columns: 1fr; } }
    @media (max-width: 600px) { th { padding-right: 0; } td, thead th + th { padding-left: 12px; } td { font-size: 16px; } }
  `,
})
export class Proof {
  readonly s = inject(Live).state;
  readonly sum = (v: number | undefined) => (v === undefined ? '…' : uah(v));
  readonly verdict = computed(() => {
    switch (this.s()?.verdict) {
      case 'ok': return { kind: 'good', text: 'Гроші й товар сходяться' };
      case 'moving': return { kind: 'wait', text: 'Тривають платежі, скоро зійдеться' };
      case 'broken': return { kind: 'bad', text: 'Розбіжність! Треба розбиратися' };
      case 'unknown': return { kind: 'wait', text: 'Одна зі служб не відповідає' };
      default: return { kind: 'wait', text: 'Звіряємо…' };
    }
  });
}
