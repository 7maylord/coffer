import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  CsrfGuard,
  OrganizationPermissionGuard,
  RequireOrganizationPermission,
  requestPrincipal,
  SessionGuard,
} from '../auth/auth.guards.js';
import { InvoiceError } from '../invoices/invoice.types.js';
import { InvoiceService } from '../invoices/invoice.service.js';
import type { Address } from './vault-chain.js';
import { RampService } from './ramp.js';
import { VaultService } from './vault.service.js';

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => value.toLowerCase() as Address);
const bindSchema = z
  .object({
    vaultAddress: address,
    signature: z
      .string()
      .regex(/^0x[0-9a-fA-F]{2,20000}$/)
      .transform((v) => v as `0x${string}`),
  })
  .strict();
const billSchema = z
  .object({
    vendorRef: z.string().trim().min(1).max(128),
    address,
    amountAtomic: z.string().regex(/^[1-9][0-9]{0,28}$/),
    documentSha256: z.string().regex(/^[0-9a-f]{64}$/),
    dueAt: z
      .string()
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .optional(),
  })
  .strict();
const confirmSchema = z
  .object({ note: z.string().trim().min(10).max(500) })
  .strict();
const quoteSchema = z
  .object({
    fiatCurrency: z.literal('NGN'),
    // Kobo: 1,000 to 10,000,000 naira.
    fiatAmountMinor: z
      .string()
      .regex(/^[1-9][0-9]{0,10}$/)
      .transform((value) => BigInt(value))
      .refine((value) => value >= 100_000n && value <= 1_000_000_000n),
  })
  .strict();
const uuid = z.string().uuid();
const idempotencyKey = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);
const csrfHeader = { name: 'X-CSRF-Token', required: true } as const;

@ApiTags('vault')
@ApiCookieAuth()
@UseGuards(SessionGuard, CsrfGuard, OrganizationPermissionGuard)
@Controller('v1/orgs/:orgId/vault')
export class VaultController {
  constructor(
    @Inject(VaultService) private readonly vaults: VaultService,
    @Inject(RampService) private readonly ramp: RampService,
  ) {}

  @Post('ramp/quotes')
  @RequireOrganizationPermission('vault:manage')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: 'Quote naira into USDC for the bound vault (ADR-0032)',
  })
  rampQuote(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.ramp.quote(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(quoteSchema, body),
    );
  }

  @Post('ramp/orders')
  @RequireOrganizationPermission('vault:manage')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({ summary: 'Confirm a quote within the daily on-ramp caps' })
  rampOrder(@Param('orgId') organizationId: string, @Body() body: unknown) {
    return this.ramp.confirm(
      parse(uuid, organizationId),
      parse(z.object({ quoteId: uuid }).strict(), body).quoteId,
    );
  }

  @Get('ramp/orders')
  @RequireOrganizationPermission('vault:read')
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({ summary: "On-ramp orders and today's remaining cap" })
  rampOrders(@Param('orgId') organizationId: string) {
    return this.ramp.orders(parse(uuid, organizationId));
  }

  @Get()
  @RequireOrganizationPermission('vault:read')
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: 'Vault binding and what an owner needs to create one',
  })
  overview(@Param('orgId') organizationId: string) {
    return this.vaults.overview(parse(uuid, organizationId));
  }

  @Post('binding')
  @RequireOrganizationPermission('vault:manage')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: "Bind a factory vault, proven by its owner wallet's signature",
  })
  bind(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Body() body: unknown,
  ) {
    return this.vaults.bind(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(bindSchema, body),
    );
  }

  @Get('payees')
  @RequireOrganizationPermission('vault:read')
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: 'Payees, their pinning status and open sanctions findings',
  })
  payees(@Param('orgId') organizationId: string) {
    return this.vaults.payees(parse(uuid, organizationId));
  }

  @Post('payees/:payeeId/confirm-address')
  @RequireOrganizationPermission('vault:manage')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiParam({ name: 'payeeId', type: String })
  @ApiOperation({
    summary:
      'Owner confirms a changed payout address after checking with the supplier',
  })
  confirmAddress(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Param('payeeId') payeeId: string,
    @Body() body: unknown,
  ) {
    return this.vaults.confirmPayeeAddress(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(uuid, payeeId),
      parse(confirmSchema, body).note,
    );
  }

  @Get('bills')
  @RequireOrganizationPermission('vault:read')
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({ summary: 'Vendor bills paid from the vault' })
  bills(@Param('orgId') organizationId: string) {
    return this.vaults.bills(parse(uuid, organizationId));
  }

  @Post('bills')
  @RequireOrganizationPermission('bill:write')
  @ApiHeader(csrfHeader)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: 'Add a vendor bill; a changed payee address is held for the owner',
  })
  createBill(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    const input = parse(billSchema, body);
    return this.vaults.createBill(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(idempotencyKey, key),
      {
        ...input,
        dueAt: input.dueAt ?? null,
      },
    );
  }

  @Post('bills/intake')
  @RequireOrganizationPermission('bill:write')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary:
      'Read a bill photo into an unverified, checked proposal; books nothing (ADR-0028)',
  })
  // ADR-0028: one image, at most 4 MB, held in memory only and never stored.
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: 4 * 1024 * 1024, files: 1 },
    }),
  )
  readBill(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @UploadedFile() file: { buffer: Buffer; mimetype: string } | undefined,
  ) {
    return this.vaults.readBill(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      file,
    );
  }

  @Post('bills/:billId/refresh')
  @RequireOrganizationPermission('bill:write')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiParam({ name: 'billId', type: String })
  @ApiOperation({ summary: 'Re-check a bill against the chain' })
  refresh(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Param('billId') billId: string,
  ) {
    return this.vaults.refresh(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(uuid, billId),
    );
  }

  @Get('invoices')
  @RequireOrganizationPermission('invoice:read')
  @ApiParam({ name: 'orgId', type: String })
  @ApiOperation({
    summary: 'Invoices booked on the vault and their on-chain state',
  })
  invoices(@Param('orgId') organizationId: string) {
    return this.vaults.invoices(parse(uuid, organizationId));
  }

  @Post('invoices/:vaultInvoiceId/reconcile')
  @RequireOrganizationPermission('operations:reconcile')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiParam({ name: 'vaultInvoiceId', type: String })
  @ApiOperation({
    summary:
      'Operator: resolve an UNKNOWN vault invoice by letting the chain decide',
  })
  reconcileInvoice(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Param('vaultInvoiceId') vaultInvoiceId: string,
  ) {
    return this.vaults.reconcileInvoice(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(uuid, vaultInvoiceId),
    );
  }

  @Post('bills/:billId/reconcile')
  @RequireOrganizationPermission('operations:reconcile')
  @ApiHeader(csrfHeader)
  @ApiParam({ name: 'orgId', type: String })
  @ApiParam({ name: 'billId', type: String })
  @ApiOperation({
    summary: 'Operator: resolve an UNKNOWN bill by letting the chain decide',
  })
  reconcile(
    @Req() request: AuthenticatedRequest,
    @Param('orgId') organizationId: string,
    @Param('billId') billId: string,
  ) {
    return this.vaults.reconcile(
      parse(uuid, organizationId),
      requestPrincipal(request).userId,
      parse(uuid, billId),
    );
  }
}

@ApiTags('public-invoices')
@Controller('v1/public/invoices')
export class PublicVaultInvoiceController {
  constructor(
    @Inject(InvoiceService) private readonly invoices: InvoiceService,
    @Inject(VaultService) private readonly vaults: VaultService,
  ) {}

  @Get(':publicToken/vault')
  @ApiParam({ name: 'publicToken', type: String })
  @ApiOperation({
    summary: 'What a wallet needs to pay this invoice into the business vault',
  })
  async vault(@Param('publicToken') publicToken: string) {
    let invoiceId: string;
    try {
      invoiceId = (await this.invoices.publicPaymentContext(publicToken)).id;
    } catch (error) {
      if (error instanceof InvoiceError) throw new NotFoundException();
      throw error;
    }
    return this.vaults.payableInvoice(invoiceId);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException();
  return parsed.data;
}
