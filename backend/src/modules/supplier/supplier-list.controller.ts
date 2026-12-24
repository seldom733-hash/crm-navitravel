import { Controller, Get, Query } from "@nestjs/common";
import { RequirePermissions } from "../../security/auth/decorators";
import { SupplierAggregatorService } from "./supplier-aggregator.service";

/**
 * Codes of the connected suppliers per service, for the markup rule form's
 * «Поставщики» picker. Staff only: the anonymous public/supplier/* surface of
 * the former storefront is gone.
 * GET /supplier/suppliers?service=tours
 */
@Controller("supplier")
export class SupplierListController {
  constructor(private readonly aggregator: SupplierAggregatorService) {}

  @Get("suppliers")
  @RequirePermissions("pricing.markup.read")
  list(@Query("service") service?: string) {
    return this.aggregator.listSuppliersOfService(service ?? "tours");
  }
}
