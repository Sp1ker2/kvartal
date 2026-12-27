import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { isDark, onSystemTheme, toggleTheme } from '@scene/theme';
import { catchError, EMPTY, retry, timer } from 'rxjs';
import { Api } from './api';
import { Board } from './board';
import { Login } from './login';

@Component({
  selector: 'app-root',
  imports: [Board, Login],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h1><img src="favicon.svg" alt="" width="30" height="30" />Квартал, пульт</h1>
      <a href="/">Сайт</a>
      <a href="https://github.com/Sp1ker2/kvartal">Код</a>
      <button type="button" (click)="toggle()">{{ dark() ? 'День' : 'Ночь' }}</button>
    </header>
    <main>
      @switch (api.loggedIn()) {
        @case (true) { <app-board [dark]="dark()" /> }
        @case (false) { <app-login /> }
        @default { <p class="wait">Соединяемся…</p> }
      }
    </main>
  `,
  styles: `
    header { display: flex; align-items: center; gap: 24px; height: 64px; padding: 0 24px; }
    h1 { flex: 1; display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: 750; letter-spacing: -.01em; }
    a { padding: 10px 0; }
    button { min-width: 72px; padding: 9px 14px; border: 1px solid var(--soft); border-radius: var(--radius); background: none; }
    .wait { padding: 80px 24px; text-align: center; color: var(--soft); }
    @media (max-width: 600px) { header { padding: 0 16px; gap: 16px; } h1 { font-size: 18px; } }
  `,
})
export class App {
  readonly api = inject(Api);
  readonly dark = signal(isDark());

  constructor() {
    onSystemTheme((on) => this.dark.set(on));
    // Asks who we are; a 401 opens the login page, anything else is repeated.
    this.api
      .state()
      .pipe(retry({ delay: (e) => (e.status === 401 ? EMPTY : timer(3000)) }), catchError(() => EMPTY))
      .subscribe();
  }

  toggle() {
    this.dark.set(toggleTheme());
  }
}
