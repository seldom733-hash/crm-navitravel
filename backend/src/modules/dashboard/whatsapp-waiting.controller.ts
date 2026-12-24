import { Controller, Get } from "@nestjs/common";
import { CurrentUser, RequirePermissions } from "../../security/auth/decorators";
import type { AuthedRequest } from "../../security/auth/jwt-auth.guard";
import { WhatsAppWaitingService } from "./whatsapp-waiting.service";

/**
 * GET /api/v1/dashboard/whatsapp-waiting: dialogs waiting for an answer,
 * how long each waits and a count per manager. A sales manager gets their
 * own dialogs and those without a manager; other roles get all.
 */
@Controller("dashboard/whatsapp-waiting")
export class WhatsAppWaitingController {
  constructor(private readonly waiting: WhatsAppWaitingService) {}

  @Get()
  @RequirePermissions("whatsapp.read")
  report(@CurrentUser() user: AuthedRequest["user"]) {
    return this.waiting.report({ id: user.id, role: user.role });
  }
}
