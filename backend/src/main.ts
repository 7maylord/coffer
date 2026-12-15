import { RampService } from './vault/ramp.js';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { parseEnvironment } from './config/env.js';
import { loadLocalEnvironment } from './config/load-env.js';
import { safeLogger } from './http/safe-logger.js';
import { SettlementOutboxProcessor } from './settlement/settlement-outbox.processor.js';
import { FinanceAgentOutboxProcessor } from './automation/finance-agent-outbox.processor.js';
import { VaultOutboxProcessor } from './vault/vault-outbox.processor.js';
import { ReminderSweep } from './invoices/reminders.js';
import { WeeklyReportSweep } from './automation/weekly-report.js';
import { X402Payments } from './automation/x402-payments.js';

async function bootstrap() {
  loadLocalEnvironment();
  const environment = parseEnvironment();
  const app = await NestFactory.create(AppModule, {
    logger: safeLogger,
    abortOnError: false,
  });
  app.enableShutdownHooks();
  await app.listen(environment.API_PORT, environment.API_HOST);
  app.get(SettlementOutboxProcessor).start();
  app.get(FinanceAgentOutboxProcessor).start();
  app.get(VaultOutboxProcessor).start();
  app.get(ReminderSweep).start();
  app.get(WeeklyReportSweep).start();
  // Null unless AGENT_VENDOR=x402 is configured (ADR-0031).
  app.get(X402Payments, { strict: false })?.start();
  app.get(RampService).start();
  safeLogger.write({ event: 'application_ready', level: 'info' });
}
try {
  await bootstrap();
} catch {
  safeLogger.write({ event: 'startup_failed', level: 'error' });
  process.exitCode = 1;
}
