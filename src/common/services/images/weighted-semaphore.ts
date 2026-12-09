/**
 * Semáforo en memoria con peso: como máximo `capacity` unidades de trabajo a la vez; el resto
 * espera en orden de llegada. Una tarea más pesada (HEIC) ocupa varias unidades.
 */
export class WeightedSemaphore {
  private inUse = 0;
  private readonly queue: Array<{ weight: number; start: () => void }> = [];

  constructor(private readonly capacity: number) {}

  async run<T>(weight: number, task: () => Promise<T>): Promise<T> {
    const units = Math.min(Math.max(1, weight), this.capacity);
    await this.acquire(units);
    try {
      return await task();
    } finally {
      this.release(units);
    }
  }

  /** Tareas esperando turno (para pruebas y registros). */
  get waiting(): number {
    return this.queue.length;
  }

  private acquire(units: number): Promise<void> {
    if (this.queue.length === 0 && this.inUse + units <= this.capacity) {
      this.inUse += units;
      return Promise.resolve();
    }
    return new Promise(resolve => this.queue.push({ weight: units, start: resolve }));
  }

  private release(units: number): void {
    this.inUse -= units;
    // Respeta el orden: la primera en la cola pasa cuando hay lugar para ella.
    while (this.queue.length && this.inUse + this.queue[0].weight <= this.capacity) {
      const next = this.queue.shift()!;
      this.inUse += next.weight;
      next.start();
    }
  }
}
