import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { OrderStatus } from '@scene/live';
import { MonoTypeOperatorFunction, tap } from 'rxjs';

export interface State {
  stock: { ok: boolean; wrongProducts: number; heldTotal: number; settledTotal: number; orders: Partial<Record<OrderStatus, number>>; unsentEvents: number } | null;
  money: { ok: boolean; totalBalance: number; wrongBalances: number; escrow: number; settled: number; revenue: number; transfers: number } | null;
  delivery: { waiting: number; active: number; couriers: number; lost: number; delivered: number; handovers: number; joined: number; medianSeconds: number; p95Seconds: number } | null;
  verdict: 'ok' | 'moving' | 'broken' | 'unknown';
}

export interface Order {
  id: string;
  shopId: number;
  address: number;
  total: number;
  status: OrderStatus;
  reason: string;
  createdAt: string;
  items: { name: string; quantity: number }[];
}

export interface HistoryEntry {
  version: number;
  status: OrderStatus;
  reason: string;
  at: string;
}

export type Outage = 'refuse' | 'lose_response';

@Injectable({ providedIn: 'root' })
export class Api {
  private http = inject(HttpClient);
  /** null until the first answer of the server. */
  readonly loggedIn = signal<boolean | null>(null);

  state = () => this.http.get<State>('/api/control/state').pipe(this.watchSession());
  orders = () => this.http.get<Order[]>('/api/control/orders').pipe(this.watchSession());
  history = (id: string) => this.http.get<HistoryEntry[]>(`/api/control/orders/${id}/history`);

  demo = () => this.enter('/api/control/demo', {});
  login = (password: string) => this.enter('/api/control/login', { password });

  rush = () => this.http.post('/api/control/rush', {});
  breakCourier = () => this.http.post<{ courierId: number; name: string }>('/api/control/break', {});
  outage = (mode: Outage) => this.http.post('/api/control/outage', { mode });
  closeRoad = (id: number) => this.http.post(`/api/control/roads/${id}/close`, {});

  private enter(url: string, body: unknown) {
    return this.http.post(url, body).pipe(tap(() => this.loggedIn.set(true)));
  }

  private watchSession<T>(): MonoTypeOperatorFunction<T> {
    return tap({
      next: () => this.loggedIn.set(true),
      error: (e: HttpErrorResponse) => e.status === 401 && this.loggedIn.set(false),
    });
  }
}
