import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Observable } from 'rxjs';
import { Api } from './api';

@Component({
  selector: 'app-login',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <h2>Пульт управления городом</h2>
      <p>Отключите оплату, закройте мост, потеряйте курьера и проверьте, что деньги всё равно сойдутся.</p>
      <button type="button" class="button" [disabled]="busy()" (click)="enter(api.demo())">Войти без пароля</button>
      <details>
        <summary>Войти с паролем</summary>
        <form (ngSubmit)="enter(api.login(password))">
          <label for="password">Пароль оператора</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required [(ngModel)]="password" />
          <button class="button" [disabled]="busy()">Войти</button>
        </form>
      </details>
      @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
    </section>
  `,
  styles: `
    :host { display: grid; place-items: center; min-height: calc(100dvh - 120px - var(--note, 0px)); padding: 16px; }
    .panel { max-width: 440px; padding: 32px; }
    h2 { font-size: 26px; }
    p { margin: 10px 0 22px; color: var(--soft); }
    .button { width: 100%; }
    details { margin-top: 20px; }
    summary { cursor: pointer; }
    form { display: grid; gap: 8px; margin-top: 12px; }
    label { font-size: 14px; }
    input { padding: 12px; border: 1px solid var(--soft); border-radius: var(--radius); background: var(--panel); }
    .problem { margin: 16px 0 0; color: var(--accent); }
  `,
})
export class Login {
  readonly api = inject(Api);
  readonly busy = signal(false);
  readonly problem = signal('');
  password = '';

  enter(request: Observable<unknown>) {
    this.busy.set(true);
    this.problem.set('');
    request.subscribe({
      error: (e: HttpErrorResponse) => {
        this.busy.set(false);
        this.problem.set(
          e.status === 401 ? 'Неверный пароль.' : e.status === 403 ? 'Вход без пароля отключён. Войдите с паролем.' : 'Сервер не отвечает. Повторите через несколько секунд.',
        );
      },
    });
  }
}
