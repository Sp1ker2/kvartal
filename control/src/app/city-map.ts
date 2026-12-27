import { ChangeDetectionStrategy, Component, DestroyRef, effect, ElementRef, inject, input, viewChild, afterNextRender } from '@angular/core';
import { CityScene } from '@scene/scene';
import { city, Live } from './live';

@Component({
  selector: 'app-city-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #canvas role="img" aria-label="Карта города с курьерами"></canvas>`,
  styles: `
    :host { display: block; min-width: 0; }
    canvas { display: block; width: 100%; height: 100%; cursor: grab; touch-action: pan-y; }
  `,
})
export class CityMap {
  readonly dark = input.required<boolean>();
  readonly selected = input<string | null>(null);
  private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private live = inject(Live);
  private scene?: CityScene;

  constructor() {
    afterNextRender(() => {
      this.scene = new CityScene(this.canvas().nativeElement, city);
      this.scene.setZoom(this.canvas().nativeElement.clientWidth < 600 ? 1.6 : 1);
      this.show();
    });
    effect(() => {
      this.dark();
      this.selected();
      this.live.snapshot();
      this.show();
    });
    inject(DestroyRef).onDestroy(() => this.scene?.destroy());
  }

  private last?: unknown;
  private night?: boolean;

  private show() {
    const [scene, snapshot, order] = [this.scene, this.live.snapshot(), this.selected()];
    if (!scene) return;
    if (this.night !== this.dark()) scene.setNight((this.night = this.dark()));
    if (snapshot && snapshot !== this.last) scene.update(snapshot);
    this.last = snapshot;
    const address = order && this.live.orders().find((o) => o.id === order)?.address;
    scene.setFocus({ house: address || null, orders: order ? [order.slice(0, 8)] : [] });
  }
}
