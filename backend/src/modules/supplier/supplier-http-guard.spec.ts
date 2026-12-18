import { SupplierHttpGuard, resetSupplierGuards, supplierGuard } from "./supplier-http-guard";

describe("SupplierHttpGuard", () => {
  afterEach(() => resetSupplierGuards());

  it("403 открывает circuit breaker с понятной ошибкой и кодом поставщика", () => {
    const guard = new SupplierHttpGuard("VOYAGER", { cooldownMs: 60_000, minIntervalMs: 0 });
    guard.noteStatus(403);

    expect(guard.isBlocked).toBe(true);
    expect(() => guard.assertAllowed()).toThrow(/VOYAGER temporarily unavailable.*403 IP restriction/);
  });

  it("другие статусы не блокируют поставщика", () => {
    const guard = new SupplierHttpGuard("KAZUNION", { minIntervalMs: 0 });
    guard.noteStatus(429);
    guard.noteStatus(500);
    guard.noteStatus(200);

    expect(() => guard.assertAllowed()).not.toThrow();
  });

  it("run() сериализует задачи и выдерживает минимальную паузу", async () => {
    const guard = new SupplierHttpGuard("SUMMERTOUR", { minIntervalMs: 400 });
    const order: number[] = [];
    const startedAt = Date.now();

    await Promise.all([
      guard.run(async () => { order.push(1); return 1; }),
      guard.run(async () => { order.push(2); return 2; }),
    ]);

    expect(order).toEqual([1, 2]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(300);
  });

  it("реестр возвращает один guard на код и очищается для тестов", () => {
    const first = supplierGuard("ANEX");
    expect(supplierGuard("ANEX")).toBe(first);
    resetSupplierGuards();
    expect(supplierGuard("ANEX")).not.toBe(first);
  });
});
