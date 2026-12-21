import type { Item, Problem, Result } from './files';
import Processor from './processor.worker?worker&inline';

// A single worker bounds peak decoding memory, even with 20 large images.
export class ImageQueue {
  private worker?: Worker;
  private active?: Item;
  private pending: Item[] = [];
  private timeout?: number;

  constructor(private changed: (item: Item) => void) {}

  add(item: Item, action: 'scanning' | 'cleaning') {
    item.busy = action;
    item.error = undefined;
    this.pending.push(item);
    this.start();
  }

  cancel(item: Item) {
    this.pending = this.pending.filter((next) => next !== item);
    if (item === this.active) {
      this.stop();
      this.start();
    }
  }

  clear() {
    this.pending = [];
    this.stop();
  }

  private stop() {
    window.clearTimeout(this.timeout);
    this.worker?.terminate();
    this.worker = undefined;
    this.active = undefined;
  }

  private start() {
    if (this.active) return;
    const item = this.pending.shift();
    if (!item) {
      this.stop();
      return;
    }
    this.active = item;
    const finish = (result: Result | { error: Problem }) => {
      if (item !== this.active) return;
      window.clearTimeout(this.timeout);
      if ('error' in result) {
        item.error = result.error;
        this.stop();
      } else if (item.busy === 'cleaning') {
        item.after = result.scan;
        item.copy = result.copy;
      } else {
        item.before = result.scan;
      }
      item.busy = undefined;
      this.active = undefined;
      this.changed(item);
      this.start();
    };

    try {
      this.worker ??= new Processor();
      this.worker.onmessage = (event) => finish(event.data);
      this.worker.onerror = () => finish({ error: 'failed' });
      this.timeout = window.setTimeout(() => finish({ error: 'failed' }), 35_000);
      this.worker.postMessage({ file: item.file, remove: item.busy === 'cleaning' });
    } catch {
      finish({ error: 'failed' });
    }
  }
}
