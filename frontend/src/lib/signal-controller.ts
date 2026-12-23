import type { ReactiveController, ReactiveControllerHost } from 'lit';
import type { Signal } from './signal';

/** Re-render a Lit host whenever a signal changes; unsubscribes on disconnect. */
export class SignalController<T> implements ReactiveController {
  private off: (() => void) | null = null;
  constructor(private readonly host: ReactiveControllerHost, private readonly source: Signal<T>) {
    host.addController(this);
  }
  get value(): T {
    return this.source.get();
  }
  hostConnected(): void {
    this.off = this.source.subscribe(() => this.host.requestUpdate());
  }
  hostDisconnected(): void {
    this.off?.();
    this.off = null;
  }
}
