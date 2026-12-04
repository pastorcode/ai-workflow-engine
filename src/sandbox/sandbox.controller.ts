import { Body, Controller, Get, HttpException, NotFoundException, Param, Post } from '@nestjs/common';

/**
 * Local stand-ins for external systems (a ticketing API, a chat webhook, a
 * flaky partner API) so example workflows run end to end with no accounts.
 * Disabled with SANDBOX=off.
 */
@Controller('sandbox')
export class SandboxController {
  static received: Record<string, any[]> = {};
  private static flakyCalls: Record<string, number> = {};

  private guard() {
    if (process.env.SANDBOX === 'off') throw new NotFoundException();
  }

  @Post('inbox/:name')
  receive(@Param('name') name: string, @Body() body: any) {
    this.guard();
    (SandboxController.received[name] ??= []).push(body);
    return { ok: true, id: `${name}-${SandboxController.received[name].length}` };
  }

  @Get('inbox/:name')
  list(@Param('name') name: string) {
    this.guard();
    return SandboxController.received[name] ?? [];
  }

  /** Fails with 503 the first `failures` times for a given key, then succeeds. */
  @Post('flaky/:key/:failures')
  flaky(@Param('key') key: string, @Param('failures') failures: string, @Body() body: any) {
    this.guard();
    const n = (SandboxController.flakyCalls[key] = (SandboxController.flakyCalls[key] ?? 0) + 1);
    if (n <= Number(failures)) throw new HttpException('temporarily unavailable', 503);
    return { ok: true, attempts: n, echo: body };
  }
}
