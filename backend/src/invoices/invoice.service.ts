import {
  INVOICE_DRAFTER,
  toInvoiceDraft,
  type InvoiceDrafter,
} from './invoice-draft.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AssetRegistry,
  AssetRegistryError,
} from '../treasury/asset-registry.js';
import {
  INVOICE_STORE,
  InvoiceError,
  type CreateInvoiceInput,
  type InvoiceLineItem,
  type InvoiceStore,
  type InvoiceView,
  type PublicInvoiceView,
  type UpdateInvoiceInput,
} from './invoice.types.js';

@Injectable()
export class InvoiceService {
  private readonly now: () => Date;

  constructor(
    @Inject(INVOICE_STORE) private readonly store: InvoiceStore,
    @Inject(AssetRegistry) private readonly assets: AssetRegistry,
    @Optional() @Inject('INVOICE_CLOCK') now?: () => Date,
    @Optional()
    @Inject(INVOICE_DRAFTER)
    private readonly drafter: InvoiceDrafter | null = null,
  ) {
    this.now = now ?? (() => new Date());
  }

  /** ADR-0029: reminders recorded for an invoice this business owns. */
  async reminders(organizationId: string, invoiceId: string) {
    await this.get(organizationId, invoiceId);
    return this.store.reminders(organizationId, invoiceId);
  }

  /** ADR-0029: one sentence to a draft proposal. Creates nothing; the person saves and issues it. */
  async draftFromText(
    organizationId: string,
    actorUserId: string,
    input: { text: string; currency: string },
  ) {
    if (!this.drafter)
      throw new ServiceUnavailableException(
        'Invoice drafting is not configured',
      );
    this.requireAsset(input.currency);
    const asset = this.assets.require(input.currency);
    let reading: Awaited<ReturnType<InvoiceDrafter['draft']>>;
    try {
      reading = await this.drafter.draft(input.text);
    } catch {
      throw new ServiceUnavailableException(
        'The invoice drafter did not answer',
      );
    }
    const draft = toInvoiceDraft(reading.output, asset.decimals);
    if (!draft)
      throw new UnprocessableEntityException(
        'The sentence could not be drafted reliably',
      );
    const proposal = {
      currency: input.currency,
      ...draft,
      provider: this.drafter.provider,
      model: this.drafter.model,
      attestationStatus: 'NOT_REQUESTED' as const,
    };
    // The log is append-only, so it must hold no personal data: no sentence (not even a hash a
    // guess could reverse), no customer name or email, no line descriptions. Amounts only.
    const draftId = randomUUID();
    const entry = await this.store.logInvoiceDraft(organizationId, {
      draftId,
      currency: input.currency,
      lineAmountsAtomic: draft.lineItems.map((item) => item.amountAtomic),
      dueDate: draft.dueDate,
      customerEmailFound: 'email' in draft.customer,
      provider: proposal.provider,
      model: proposal.model,
      attestationStatus: proposal.attestationStatus,
      providerRequestId: reading.id ?? null,
      requestedBy: actorUserId,
    });
    return { ...proposal, draftId, logSequence: entry.sequence };
  }

  async create(
    organizationId: string,
    createdByUserId: string,
    input: CreateInvoiceInput,
  ): Promise<{ invoice: InvoiceView; publicToken: string }> {
    this.requireAsset(input.currency);
    const dueDate = validDueDate(input.dueDate, this.now());
    const totalAmountAtomic = total(input.lineItems);
    validateMetadata(input.metadata);
    const publicToken = randomBytes(32).toString('base64url');
    const invoice = await this.store.create({
      ...input,
      id: randomUUID(),
      organizationId,
      createdByUserId,
      publicTokenHash: hash(publicToken),
      totalAmountAtomic,
      dueDate,
    });
    return { invoice, publicToken };
  }

  list(organizationId: string): Promise<InvoiceView[]> {
    return this.store.list(organizationId);
  }

  async get(organizationId: string, invoiceId: string): Promise<InvoiceView> {
    const invoice = await this.store.get(organizationId, invoiceId);
    if (!invoice)
      throw new InvoiceError('INVOICE_NOT_FOUND', 'Invoice not found');
    return invoice;
  }

  async publicInvoice(publicToken: string): Promise<PublicInvoiceView> {
    const invoice = await this.publicPaymentContext(publicToken);
    return {
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      paymentState: invoice.paymentState,
      currency: invoice.currency,
      totalAmountAtomic: invoice.totalAmountAtomic,
      verifiedReceivedAtomic: invoice.verifiedReceivedAtomic,
      outstandingAmountAtomic: invoice.outstandingAmountAtomic,
      payeeDestination: invoice.payeeDestination,
      lineItems: invoice.lineItems,
      dueDate: invoice.dueDate,
    };
  }

  async publicPaymentContext(publicToken: string): Promise<InvoiceView> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(publicToken)) {
      throw new InvoiceError('INVOICE_NOT_FOUND', 'Invoice not found');
    }
    const invoice = await this.store.getPublic(hash(publicToken));
    if (!invoice || invoice.status === 'DRAFT' || invoice.status === 'VOID') {
      throw new InvoiceError('INVOICE_NOT_FOUND', 'Invoice not found');
    }
    return invoice;
  }

  async update(
    organizationId: string,
    invoiceId: string,
    input: UpdateInvoiceInput,
  ): Promise<InvoiceView> {
    if (input.currency) this.requireAsset(input.currency);
    if (input.metadata) validateMetadata(input.metadata);
    const { dueDate, lineItems, ...patch } = input;
    return this.store.updateDraft({
      organizationId,
      invoiceId,
      patch: {
        ...patch,
        ...(lineItems ? { lineItems } : {}),
        ...(lineItems ? { totalAmountAtomic: total(lineItems) } : {}),
        ...(dueDate ? { dueDate: validDueDate(dueDate, this.now()) } : {}),
      },
    });
  }

  issue(organizationId: string, invoiceId: string): Promise<InvoiceView> {
    return this.store.transition({
      organizationId,
      invoiceId,
      action: 'ISSUE',
      now: this.now(),
    });
  }

  expire(organizationId: string, invoiceId: string): Promise<InvoiceView> {
    return this.store.transition({
      organizationId,
      invoiceId,
      action: 'EXPIRE',
      now: this.now(),
    });
  }

  void(organizationId: string, invoiceId: string): Promise<InvoiceView> {
    return this.store.transition({
      organizationId,
      invoiceId,
      action: 'VOID',
      now: this.now(),
    });
  }

  private requireAsset(assetId: string): void {
    try {
      this.assets.require(assetId);
    } catch (error) {
      if (error instanceof AssetRegistryError) {
        throw new InvoiceError(
          'INVALID_INVOICE',
          'Invoice currency must be a canonical asset',
        );
      }
      throw error;
    }
  }
}

function total(lineItems: InvoiceLineItem[]): string {
  const amount = lineItems
    .reduce((sum, item) => sum + BigInt(item.amountAtomic), 0n)
    .toString();
  if (amount.length > 78) {
    throw new InvoiceError('INVALID_INVOICE', 'Invoice total is too large');
  }
  return amount;
}

function validDueDate(value: string, now: Date): Date {
  const dueDate = new Date(value);
  if (
    !Number.isFinite(dueDate.getTime()) ||
    dueDate.getTime() <= now.getTime()
  ) {
    throw new InvoiceError(
      'INVALID_INVOICE',
      'Invoice due date must be in the future',
    );
  }
  return dueDate;
}

function validateMetadata(metadata: Record<string, string>): void {
  if (Object.keys(metadata).length > 20) {
    throw new InvoiceError('INVALID_INVOICE', 'Invoice metadata is too large');
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
