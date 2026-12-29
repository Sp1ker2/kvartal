import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Api, State } from './api';
import { Login } from './login';
import { Live } from './live';
import { Proof } from './proof';
import { signal } from '@angular/core';

const state = (verdict: State['verdict']) => ({ stock: { heldTotal: 12000 }, money: { escrow: 12000 }, delivery: null, verdict }) as unknown as State;

describe('Proof', () => {
  const show = (s: State | null) => {
    TestBed.configureTestingModule({ providers: [{ provide: Live, useValue: { state: signal(s) } }] });
    const f = TestBed.createComponent(Proof);
    f.detectChanges();
    return f.nativeElement.textContent as string;
  };
  it('says when the sums agree', () => {
    const text = show(state('ok'));
    expect(text).toContain('Гроші й товар сходяться');
    expect(text.match(/120\s₴/g)).toHaveLength(2);
  });
  it('never calls a mismatch fine', () => expect(show(state('broken'))).toContain('Розбіжність'));
  it('does not promise anything before the first answer', () => expect(show(null)).toContain('Звіряємо'));
});

describe('Api and Login', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] }));

  it('goes to the login page when the session ends', () => {
    const api = TestBed.inject(Api);
    api.state().subscribe({ error: () => {} });
    TestBed.inject(HttpTestingController).expectOne('/api/control/state').flush(null, { status: 401, statusText: '' });
    expect(api.loggedIn()).toBe(false);
  });
  it('explains a wrong password and lets try again', () => {
    const f = TestBed.createComponent(Login);
    f.componentInstance.enter(f.componentInstance.api.login('x'));
    TestBed.inject(HttpTestingController).expectOne('/api/control/login').flush(null, { status: 401, statusText: '' });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Неправильний пароль');
    expect(f.componentInstance.busy()).toBe(false);
  });
});
