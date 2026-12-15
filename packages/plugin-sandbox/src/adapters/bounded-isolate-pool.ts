// Pool acotado de isolates (SEC-03): semáforo/cola FIFO con techo duro.
//
// Este helper es PURO y generico (no importa `isolated-vm`): el adaptador
// node-isolated-vm.ts le inyecta la factoria real (`new Isolate(...)`) y
// sus tests unitarios corren en cualquier Node sin el binding nativo.
//
// Garantías:
//   - Nunca se crean mas de `maxIsolates` instancias vivas: cuando
//     liveCount >= maxIsolates, acquire() encola en vez de crear.
//   - Cola FIFO acotada (`maxQueueSize`, default maxIsolates * 4) con
//     timeout por waiter (`acquireTimeoutMs`, default 5000 ms). Si la cola
//     esta llena o vence el timeout, se rechaza con SandboxBusyError
//     (code === "sandbox_busy"), que functions/admin/api/plugins/run.js
//     traduce a HTTP 503 + Retry-After.
//   - Contabilidad simétrica de liveCount: se incrementa ANTES de crear y
//     se decrementa (idempotente, nunca bajo 0) si la creacion falla, si el
//     isolate se descarta roto o si release() recibe uno disposed.
//   - Al liberar, el isolate se entrega directamente al primer waiter
//     activo (handover, sin cambiar liveCount); si el isolate liberado
//     esta disposed, se decrementa liveCount y el siguiente waiter crea
//     uno nuevo dentro del tope. Un waiter que expiro justo antes de un
//     release() ya no esta en la cola (o queda marcado done) y se salta
//     sin fugar cupo.
//   - Doble release() del mismo isolate es no-op idempotente: el pool
//     lleva un Set de isolates en checkout y solo libera lo que entrego,
//     asi que dos acquire() nunca reciben la misma instancia.

export const DEFAULT_ACQUIRE_TIMEOUT_MS = 5000;

export class SandboxBusyError extends Error {
  readonly code = "sandbox_busy";
  constructor(message = "sandbox_busy: pool de isolates lleno y espera agotada") {
    super(message);
    this.name = "SandboxBusyError";
  }
}

export interface BoundedIsolatePoolOptions<T> {
  maxIsolates: number;
  /** Factoria SINCRONA de la instancia (p.ej. `() => new ivm.Isolate(...)`). */
  createIsolate: () => T;
  isDisposed: (value: T) => boolean;
  dispose?: (value: T) => void;
  acquireTimeoutMs?: number;
  maxQueueSize?: number;
}

interface Waiter<T> {
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  done: boolean;
}

export class BoundedIsolatePool<T> {
  private idle: T[] = [];
  private liveCount = 0;
  private waiters: Waiter<T>[] = [];
  /** Isolates actualmente entregados (en uso). Doble release() es no-op. */
  private checkedOut = new Set<T>();

  private readonly maxIsolates: number;
  private readonly maxQueueSize: number;
  private readonly acquireTimeoutMs: number;

  constructor(private readonly options: BoundedIsolatePoolOptions<T>) {
    if (!Number.isInteger(options.maxIsolates) || options.maxIsolates < 1) {
      throw new Error("BoundedIsolatePool: maxIsolates debe ser un entero >= 1");
    }
    this.maxIsolates = options.maxIsolates;
    this.acquireTimeoutMs = options.acquireTimeoutMs ?? DEFAULT_ACQUIRE_TIMEOUT_MS;
    this.maxQueueSize = options.maxQueueSize ?? Math.max(1, options.maxIsolates * 4);
  }

  get stats(): { idle: number; live: number; max: number; queued: number } {
    return { idle: this.idle.length, live: this.liveCount, max: this.maxIsolates, queued: this.waiters.length };
  }

  async acquire(): Promise<T> {
    // FIFO estricto: si hay waiters pendientes, un acquire nuevo no salta
    // la cola aunque momentaneamente haya capacidad o idle.
    if (!this.hasActiveWaiters()) {
      while (this.idle.length > 0) {
        const candidate = this.idle.pop()!;
        if (!this.options.isDisposed(candidate)) {
          this.checkedOut.add(candidate);
          return candidate;
        }
        this.liveCount = Math.max(0, this.liveCount - 1);
      }
      if (this.liveCount < this.maxIsolates) {
        this.liveCount++;
        try {
          const created = this.options.createIsolate();
          this.checkedOut.add(created);
          return created;
        } catch (err) {
          this.liveCount = Math.max(0, this.liveCount - 1);
          this.pump();
          throw err;
        }
      }
    }
    if (this.waiters.length >= this.maxQueueSize) {
      throw new SandboxBusyError("sandbox_busy: cola de espera del pool llena");
    }
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter<T> = {
        resolve,
        reject,
        done: false,
        timer: setTimeout(() => {
          waiter.done = true;
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(
            new SandboxBusyError(`sandbox_busy: acquireTimeoutMs (${this.acquireTimeoutMs} ms) excedido`)
          );
        }, this.acquireTimeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  release(value: T): void {
    // Doble release del mismo isolate: no-op idempotente. Sin esta guarda,
    // un segundo release lo duplicaria en idle y dos acquire() recibirian
    // la misma instancia (dos ejecuciones concurrentes sobre un isolate).
    // Solo se libera lo que el pool entrego.
    if (!this.checkedOut.delete(value)) return;
    if (this.options.isDisposed(value)) {
      // Isolate roto/destruido: libera su cupo y despierta al siguiente waiter.
      this.liveCount = Math.max(0, this.liveCount - 1);
      this.pump();
      return;
    }
    // Handover directo al primer waiter activo (salta los que ya expiraron).
    const waiter = this.waiters.find((w) => !w.done);
    if (waiter) {
      // deliver() re-marca checkedOut: la pertenencia se transfiere al waiter.
      this.deliver(waiter, value);
      return;
    }
    this.idle.push(value);
  }

  disposeAll(): void {
    const idle = this.idle;
    this.idle = [];
    for (const value of idle) {
      if (!this.options.isDisposed(value) && this.options.dispose) {
        try { this.options.dispose(value); } catch { /* ya liberado */ }
      }
    }
    this.liveCount = 0;
    // Los releases de ejecuciones en vuelo quedan como no-op: el pool murio.
    this.checkedOut.clear();
    const waiters = this.waiters.splice(0);
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.done = true;
      w.reject(new SandboxBusyError("sandbox_busy: pool destruido"));
    }
  }

  private hasActiveWaiters(): boolean {
    return this.waiters.some((w) => !w.done);
  }

  private deliver(waiter: Waiter<T>, value: T): void {
    const idx = this.waiters.indexOf(waiter);
    if (idx >= 0) this.waiters.splice(idx, 1);
    clearTimeout(waiter.timer);
    waiter.done = true;
    // La pertenencia pasa al waiter: su release() posterior debe funcionar.
    this.checkedOut.add(value);
    waiter.resolve(value);
  }

  private deliverError(waiter: Waiter<T>, err: unknown): void {
    const idx = this.waiters.indexOf(waiter);
    if (idx >= 0) this.waiters.splice(idx, 1);
    clearTimeout(waiter.timer);
    waiter.done = true;
    waiter.reject(err);
  }

  /** Entrega isolates a los waiters en cola mientras haya capacidad o idle. */
  private pump(): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters[0]!;
      if (waiter.done) {
        this.waiters.shift();
        continue;
      }
      let value: T | null = null;
      while (this.idle.length > 0) {
        const candidate = this.idle.pop()!;
        if (!this.options.isDisposed(candidate)) {
          value = candidate;
          break;
        }
        this.liveCount = Math.max(0, this.liveCount - 1);
      }
      if (!value) {
        if (this.liveCount >= this.maxIsolates) return;
        this.liveCount++;
        try {
          value = this.options.createIsolate();
        } catch (err) {
          this.liveCount = Math.max(0, this.liveCount - 1);
          this.deliverError(waiter, err);
          continue;
        }
      }
      this.deliver(waiter, value);
    }
  }
}
