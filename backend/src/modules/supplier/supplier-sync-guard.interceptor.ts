import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { catchError, defer, lastValueFrom, type Observable } from "rxjs";
import { noteSupplierHttpError, supplierGuard } from "./supplier-http-guard";

/**
 * Единое правило для ВСЕХ синок: код поставщика выводится из маршрута, поэтому
 * новый `/supplier/:code/sync` получает троттлинг и circuit breaker без правок
 * в контроллере или клиенте поставщика. FSTRAVEL намеренно исключён.
 */
@Injectable()
export class SupplierSyncGuardInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ url?: string }>();
    const pathname = (request?.url ?? "").split("?")[0] ?? "";
    const match = /^\/?api\/v1\/supplier\/([^/]+)\/(?:bulk-|hotel-|tour-)?sync\/?$/i.exec(pathname);
    if (!match) return next.handle();

    const code = match[1]!.toUpperCase();
    if (code === "FSTRAVEL") return next.handle();

    const guard = supplierGuard(code);
    return defer(() => guard.run(() => lastValueFrom(next.handle()))).pipe(
      catchError((error: unknown) => {
        // Даже если HTTP-клиент поставщика не вызвал noteStatus сам, ошибка 403
        // из любого слоя закроет доступ к поставщику на время cooldown.
        noteSupplierHttpError(guard, error);
        throw error;
      }),
    );
  }
}
