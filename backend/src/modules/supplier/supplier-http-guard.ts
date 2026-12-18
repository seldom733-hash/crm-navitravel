/**
 * Общая защита HTTP-клиентов поставщиков от WAF/IP-банов.
 *
 * - 403 «Access from this IP address is temporarily restricted» открывает
 *   circuit breaker: последующие запросы к тому же поставщику не выходят в сеть;
 * - опционально сериализует запросы и держит минимальную паузу между ними.
 *
 * Инициализация ленивая, через реестр по коду поставщика: сервисы, создаваемые
 * в тестах через Object.create, не зависят от полей конструктора.
 */

/**
 * Общее правило синк-запросов: поставщики отдадут цены по одной точной дате/ночи,
 * поэтому широкий диапазон ночей = линейный рост запросов и WAF/403.
 * Применяется ВСЕМ синкам, а не только одному поставщику.
 */
export const SUPPLIER_SYNC_NIGHTS_FROM = 2;
export const SUPPLIER_SYNC_NIGHTS_TO = 7;

export interface SupplierGuardOptions {
  /** Минимальная пауза между запросами. 0 — поставщик уже сам пакует запросы. */
  minIntervalMs?: number;
  /** Пауза после HTTP 403 (IP restriction). */
  cooldownMs?: number;
}

export class SupplierHttpGuard {
  private readonly minIntervalMs: number;
  private readonly cooldownMs: number;
  private blockedUntil = 0;
  private lastRequestAt = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly code: string,
    options: SupplierGuardOptions = {},
  ) {
    this.minIntervalMs = options.minIntervalMs ?? 800;
    this.cooldownMs = options.cooldownMs ?? 10 * 60 * 1000;
  }

  get isBlocked(): boolean {
    return Date.now() < this.blockedUntil;
  }

  assertAllowed(): void {
    if (!this.isBlocked) return;
    const seconds = Math.ceil((this.blockedUntil - Date.now()) / 1000);
    throw new Error(
      `${this.code} temporarily unavailable (HTTP 403 IP restriction, retry after ${seconds}s)`,
    );
  }

  noteStatus(status: number | undefined): void {
    if (status !== 403) return;
    this.blockedUntil = Date.now() + this.cooldownMs;
  }

  /** Сериализованный запрос с минимальной паузой (для клиентов без своей очереди). */
  async run<T>(task: () => Promise<T>): Promise<T> {
    this.assertAllowed();
    const previous = this.queue;
    const next = previous.then(async () => {
      const gap = this.minIntervalMs - (Date.now() - this.lastRequestAt);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      this.lastRequestAt = Date.now();
      return task();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}

const registry = new Map<string, SupplierHttpGuard>();

export function supplierGuard(code: string, options?: SupplierGuardOptions): SupplierHttpGuard {
  let guard = registry.get(code);
  if (!guard) {
    guard = new SupplierHttpGuard(code, options);
    registry.set(code, guard);
  }
  return guard;
}

/** Единая обработка ошибки поставщика: 403 из любого HTTP-клиента открывает breaker. */
export function noteSupplierHttpError(guard: SupplierHttpGuard, error: unknown): void {
  if (!(error instanceof Error)) return;
  if (/HTTP\s*403\b|403 IP restriction|status of 403/.test(error.message)) {
    guard.noteStatus(403);
  }
}

/** Только для тестов: сброс коолдаунов между сценариями. */
export function resetSupplierGuards(): void {
  registry.clear();
}
