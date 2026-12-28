import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** At night the windows of the house light up one after another. */
@Component({
  selector: 'app-house-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" role="switch" aria-label="Тёмная тема" title="Тёмная тема" [attr.aria-checked]="dark()" (click)="toggled.emit()">
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle class="moon" cx="32" cy="8" r="4" />
      <path class="left" d="M7 16l13 7v14L7 30z" /><path class="right" d="M33 16l-13 7v14l13-7z" /><path class="roof" d="M20 5l15 10-15 9L5 15z" />
      <g class="windows"><path d="M10 21l3 1.6v4l-3-1.6z" /><path d="M15 23.7l3 1.6v4l-3-1.6z" /><path d="M30 21l-3 1.6v4l3-1.6z" /><path d="M25 23.7l-3 1.6v4l3-1.6z" /></g>
    </svg></button>`,
  styles: `
    button { display: grid; place-items: center; width: 48px; height: 44px; padding: 0; border: 0; border-radius: 12px; background: none; cursor: pointer; }
    button:hover { background: var(--inset); }
    svg { width: 38px; overflow: visible; transition: transform .35s cubic-bezier(.4, 1.8, .5, 1); }
    button:active svg { transform: scale(1.08, .88); }
    .roof { fill: #ff7d55; } .left { fill: #f1d9a8; } .right { fill: #d9b878; }
    .left, .right { transition: filter .5s; }
    .windows path { fill: #6d8790; transition: fill .15s; }
    .moon { fill: #ffe9a8; transform: translateY(22px); opacity: 0; transition: transform .7s cubic-bezier(.3, 1.4, .5, 1), opacity .4s; }
    [aria-checked='true'] .moon { transform: none; opacity: 1; }
    [aria-checked='true'] .left, [aria-checked='true'] .right { filter: brightness(.55) saturate(.8); }
    [aria-checked='true'] .windows path { fill: #ffd76a; }
    [aria-checked='true'] .windows path:nth-child(2) { transition-delay: .18s; } [aria-checked='true'] .windows path:nth-child(3) { transition-delay: .32s; } [aria-checked='true'] .windows path:nth-child(4) { transition-delay: .5s; }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }`,
})
export class HouseSwitch {
  readonly dark = input.required<boolean>();
  readonly toggled = output();
}
