import { ExecutionContext, CallHandler } from "@nestjs/common";
import { lastValueFrom, of, throwError } from "rxjs";
import { SupplierSyncGuardInterceptor } from "./supplier-sync-guard.interceptor";
import { resetSupplierGuards, supplierGuard } from "./supplier-http-guard";

function contextWithPath(url: string): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ url }) }),
  } as unknown as ExecutionContext;
}

describe("SupplierSyncGuardInterceptor — общее правило для всех синок", () => {
  afterEach(() => resetSupplierGuards());

  it("создаёт guard для нового поставщика по маршруту и держит circuit breaker", async () => {
    const interceptor = new SupplierSyncGuardInterceptor();
    const handleFn = jest.fn()
      .mockReturnValueOnce(throwError(() => new Error("HTTP 403 for /search")))
      .mockReturnValueOnce(of({ ok: true }));
    const handle = { handle: handleFn } as unknown as CallHandler;
    const ctx = contextWithPath("/api/v1/supplier/newsupplier/sync");

    await expect(lastValueFrom(interceptor.intercept(ctx, handle))).rejects.toThrow(/403/);
    expect(supplierGuard("NEWSUPPLIER").isBlocked).toBe(true);

    await expect(lastValueFrom(interceptor.intercept(ctx, handle))).rejects.toThrow(/NEWSUPPLIER temporarily unavailable/);
    expect(handleFn).toHaveBeenCalledTimes(1); // второй вызов не дошёл до синка
  });

  it("не применяет правило к FSTRAVEL", async () => {
    const interceptor = new SupplierSyncGuardInterceptor();
    const handleFn = jest.fn().mockReturnValue(of({ ok: true }));
    const handle = { handle: handleFn } as unknown as CallHandler;
    const ctx = contextWithPath("/api/v1/supplier/fstravel/sync");

    await expect(lastValueFrom(interceptor.intercept(ctx, handle))).resolves.toEqual({ ok: true });
    expect(supplierGuard("FSTRAVEL").isBlocked).toBe(false);
  });

  it("не трогает не-sync маршруты", async () => {
    const interceptor = new SupplierSyncGuardInterceptor();
    const handleFn = jest.fn().mockReturnValue(of({ ok: true }));
    const handle = { handle: handleFn } as unknown as CallHandler;

    await expect(
      lastValueFrom(interceptor.intercept(contextWithPath("/api/v1/public/supplier/search"), handle)),
    ).resolves.toEqual({ ok: true });
    expect(handleFn).toHaveBeenCalledTimes(1);
  });
});
