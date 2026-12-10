import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Hex } from 'viem';
import { APP_ENVIRONMENT, type AppEnvironment } from '../config/env.js';
import { canonicalJson } from '../policy/policy-engine.js';
import { commitment } from '../policy/proposal-digest.js';
import { AssetRegistry } from '../treasury/asset-registry.js';
import { AGENT_SIGNER, type AgentSigner } from './agent-keys.js';
import {
  BILL_READER,
  billImageTypes,
  extractionSchema,
  intakeFlags,
  type BillImageType,
  type BillReader,
} from './bill-intake.js';
import { parseDisplayAmount } from '../treasury/money.js';
import { VAULT_CHAIN, type Address, type VaultChain } from './vault-chain.js';
import {
  VAULT_STORE,
  type BindingRecord,
  type InvoiceToBook,
  type VaultInvoiceRecord,
  VaultConflictError,
  VaultNotFoundError,
  type VaultStore,
} from './vault.types.js';

const UINT96_MAX = (1n << 96n) - 1n;

export function organizationCommitmentHex(organizationId: string): Hex {
  return `0x${commitment('coffer:organization:v1', organizationId).toString('hex')}`;
}

/** On-chain bill id: reveals neither the organization nor the database id. */
export function billKeyFor(organizationId: string, billId: string): Hex {
  return `0x${commitment('coffer:bill:v1', `${organizationId}:${billId}`).toString('hex')}`;
}

/** On-chain invoice id: reveals neither the organization nor the database id. */
export function invoiceKeyFor(organizationId: string, invoiceId: string): Hex {
  return `0x${commitment('coffer:invoice:v1', `${organizationId}:${invoiceId}`).toString('hex')}`;
}

/**
 * Fixed on chain when the invoice is booked: what was billed, to whom, for how much and by when. Anyone holding
 * the invoice can recompute it; changing any line after booking no longer matches.
 */
export function invoiceDocHash(invoice: InvoiceToBook): Hex {
  return `0x${commitment(
    'coffer:invoice-doc:v1',
    canonicalJson({
      invoiceNumber: invoice.invoiceNumber,
      customer: invoice.customer,
      lineItems: invoice.lineItems,
      currency: invoice.currency,
      totalAmountAtomic: invoice.totalAmountAtomic,
      dueDate: invoice.dueDate.toISOString(),
      vault: invoice.vaultAddress,
    }),
  ).toString('hex')}`;
}

export function publicVaultInvoice(row: VaultInvoiceRecord) {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    status: row.status,
    invoiceKey: row.invoiceKey,
    docHash: row.docHash,
    vaultAddress: row.vaultAddress,
    amountAtomic: row.amountAtomic,
    paidTxHash: row.paidTxHash,
    payerAddress: row.payerAddress,
    paidAt: row.paidAt,
    createdAt: row.createdAt,
  };
}

/** What the vault owner's wallet signs to bind their vault to this organization. */
export function bindingMessage(input: {
  organizationCommitment: Hex;
  vaultAddress: Address;
  chainId: number;
  factoryAddress: Address;
}): string {
  return [
    'Coffer vault binding',
    `organization: ${input.organizationCommitment}`,
    `vault: ${input.vaultAddress}`,
    `chain: ${input.chainId}`,
    `factory: ${input.factoryAddress}`,
  ].join('\n');
}

/** JSON-safe binding: block numbers as decimal strings (JSON has no bigint). */
export function publicBinding(binding: BindingRecord) {
  return {
    ...binding,
    fromBlock: binding.fromBlock.toString(),
    cashSyncedBlock: binding.cashSyncedBlock?.toString() ?? null,
  };
}

export interface CreateBillInput {
  vendorRef: string;
  address: Address;
  amountAtomic: string;
  documentSha256: string;
  dueAt: Date | null;
}

@Injectable()
export class VaultService {
  constructor(
    @Inject(VAULT_STORE) private readonly store: VaultStore,
    @Inject(AssetRegistry) private readonly assets: AssetRegistry,
    @Inject(APP_ENVIRONMENT) private readonly environment: AppEnvironment,
    @Optional()
    @Inject(VAULT_CHAIN)
    private readonly chain: VaultChain | null = null,
    @Optional()
    @Inject(AGENT_SIGNER)
    private readonly signer: AgentSigner | null = null,
    @Optional()
    @Inject(BILL_READER)
    private readonly reader: BillReader | null = null,
  ) {}

  /**
   * ADR-0028: reads a bill photo into a checked proposal. Books nothing: a person submits the
   * pre-filled form through createBill, where payee pinning and screening still apply.
   */
  async readBill(
    organizationId: string,
    actorUserId: string,
    file: { buffer: Buffer; mimetype: string } | undefined,
    now = new Date(),
  ) {
    if (!file?.buffer.length)
      throw new BadRequestException('Attach one bill image');
    if (!billImageTypes.includes(file.mimetype as BillImageType))
      throw new UnsupportedMediaTypeException(
        'Use a JPEG, PNG, GIF or WebP image',
      );
    if (!this.reader)
      throw new ServiceUnavailableException('Bill reading is not configured');
    const binding = await this.store.binding(organizationId);
    if (!binding)
      throw new ConflictException('Bind a vault before adding bills');
    const documentSha256 = createHash('sha256')
      .update(file.buffer)
      .digest('hex');
    let reading: Awaited<ReturnType<BillReader['read']>>;
    try {
      reading = await this.reader.read(
        file.buffer,
        file.mimetype as BillImageType,
      );
    } catch {
      throw new ServiceUnavailableException('The bill reader did not answer');
    }
    const parsed = extractionSchema.safeParse(reading.output);
    if (!parsed.success)
      throw new UnprocessableEntityException(
        'The bill could not be read reliably',
      );
    const asset = this.chain
      ? await this.ensureAsset()
      : this.assets.require(binding.assetId);
    let amountAtomic: bigint;
    try {
      amountAtomic = parseDisplayAmount(parsed.data.amount, asset.decimals);
    } catch {
      throw new UnprocessableEntityException('The bill amount is not exact');
    }
    if (amountAtomic <= 0n || amountAtomic > UINT96_MAX)
      throw new UnprocessableEntityException('The bill amount is out of range');
    const context = await this.store.intakeContext(
      organizationId,
      parsed.data.vendorName,
      documentSha256,
    );
    const proposal = {
      documentSha256,
      extracted: {
        // A known vendor keeps its exact name, so booking finds its pinned payee.
        vendorRef: context.vendorRef ?? parsed.data.vendorName,
        payeeAddress: parsed.data.payeeAddress?.toLowerCase() ?? null,
        amountAtomic: amountAtomic.toString(),
        dueAt: parsed.data.dueDate
          ? `${parsed.data.dueDate}T00:00:00.000Z`
          : null,
        invoiceNumber: parsed.data.invoiceNumber,
      },
      flags: intakeFlags(
        { payeeAddress: parsed.data.payeeAddress, amountAtomic },
        context,
        now,
      ),
      provider: this.reader.provider,
      model: this.reader.model,
      attestationStatus: 'NOT_REQUESTED' as const,
    };
    const entry = await this.store.logBillIntake(organizationId, {
      ...proposal,
      providerRequestId: reading.id ?? null,
      requestedBy: actorUserId,
    });
    return { ...proposal, logSequence: entry.sequence };
  }

  /** What the owner's browser needs to create and bind a vault. */
  async overview(organizationId: string) {
    const binding = await this.store.binding(organizationId);
    const asset = this.chain
      ? await this.ensureAsset().catch(() => null)
      : null;
    return {
      binding: binding && publicBinding(binding),
      asset: asset && {
        assetId: asset.assetId,
        symbol: asset.symbol,
        decimals: asset.decimals,
      },
      organizationCommitment: organizationCommitmentHex(organizationId),
      chainId: this.environment.CELO_CHAIN_ID ?? null,
      factoryAddress: this.environment.CELO_VAULT_FACTORY ?? null,
      tokenAddress: this.environment.CELO_USDC_ADDRESS ?? null,
      ...(await this.agent(organizationId, binding?.vaultAddress)),
      liveEnabled: this.environment.CELO_VAULT_ENABLED,
    };
  }

  /** The business's own agent, and whether its bound vault still names another (ADR-0024). */
  private async agent(organizationId: string, vault: Address | undefined) {
    // No key encryption key: no agents can exist (the vault cannot be enabled without one).
    if (!this.chain || !this.signer || !this.environment.ENCRYPTION_KEY_BASE64)
      return {
        agentAddress: null,
        agentGas: null,
        onChainAgent: null,
        agentRotationNeeded: false,
      };
    const agentAddress = (
      await this.signer.accountFor(organizationId)
    ).address.toLowerCase() as Address;
    const onChainAgent = vault
      ? await this.chain
          .vaultState(vault)
          .then((state) => state.agent)
          .catch(() => null)
      : null;
    // Its gas in the fee currency (ADR-0025); null when the chain cannot be read.
    const usdc =
      this.environment.AGENT_FEE_CURRENCY === 'USDC' &&
      this.environment.CELO_USDC_ADDRESS;
    const chain = this.chain;
    const agentGas = await (
      usdc
        ? chain
            .latestBlock()
            .then((block) => chain.tokenBalance(usdc, agentAddress, block))
        : chain.nativeBalance(agentAddress)
    )
      .then((balance) => ({
        symbol: usdc ? 'USDC' : 'CELO',
        decimals: usdc ? 6 : 18,
        balanceAtomic: balance.toString(),
      }))
      .catch(() => null);
    return {
      agentAddress,
      agentGas,
      onChainAgent,
      // Paused (zero) is the owner's choice; the existing resume button already targets agentAddress.
      agentRotationNeeded:
        onChainAgent !== null &&
        onChainAgent !== agentAddress &&
        BigInt(onChainAgent) !== 0n,
    };
  }

  async bind(
    organizationId: string,
    actorUserId: string,
    input: { vaultAddress: Address; signature: Hex },
  ) {
    const { chain, chainId, factory, token } = this.settings();
    const orgCommitment = organizationCommitmentHex(organizationId);
    try {
      if ((await chain.chainId()) !== chainId) throw new Error('Wrong chain');
      if (!(await chain.isVault(factory, input.vaultAddress)))
        throw new ForbiddenException('Not a vault from the configured factory');
      const state = await chain.vaultState(input.vaultAddress);
      if (state.orgCommitment.toLowerCase() !== orgCommitment)
        throw new ForbiddenException(
          'Vault was created for another organization',
        );
      if (state.token !== token)
        throw new ForbiddenException('Vault holds an unsupported token');
      const message = bindingMessage({
        organizationCommitment: orgCommitment,
        vaultAddress: input.vaultAddress,
        chainId,
        factoryAddress: factory,
      });
      if (!(await chain.verifySignature(state.owner, message, input.signature)))
        throw new ForbiddenException('Signature is not from the vault owner');
      const asset = await this.ensureAsset();
      const binding = await this.store.saveBinding({
        organizationId,
        actorUserId,
        chainId,
        factoryAddress: factory,
        vaultAddress: input.vaultAddress,
        ownerAddress: state.owner,
        assetId: asset.assetId,
        organizationCommitment: orgCommitment,
        ownerSignature: input.signature,
        // Bills are booked only after binding, so their payment events can't be older than this block.
        fromBlock: await chain.latestBlock(),
        verifiedAt: new Date(),
      });
      return publicBinding(binding);
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      if (error instanceof VaultConflictError)
        throw new ConflictException(error.message);
      throw new ServiceUnavailableException('Vault could not be verified');
    }
  }

  payees(organizationId: string) {
    return this.store.payees(organizationId);
  }

  bills(organizationId: string) {
    return this.store.bills(organizationId);
  }

  async createBill(
    organizationId: string,
    actorUserId: string,
    idempotencyKey: string,
    input: CreateBillInput,
  ) {
    const binding = await this.store.binding(organizationId);
    if (!binding)
      throw new ConflictException('Bind a vault before adding bills');
    if (BigInt(input.amountAtomic) > UINT96_MAX)
      throw new BadRequestException('Amount exceeds the vault limit');
    const id = randomUUID();
    const requestDigest = createHash('sha256')
      .update(
        JSON.stringify([
          input.vendorRef,
          input.address,
          input.amountAtomic,
          input.documentSha256,
          input.dueAt?.toISOString() ?? null,
        ]),
      )
      .digest('hex');
    try {
      return await this.store.createBill({
        id,
        organizationId,
        actorUserId,
        vendorRef: input.vendorRef,
        address: input.address,
        billKey: billKeyFor(organizationId, id),
        assetId: binding.assetId,
        amountAtomic: input.amountAtomic,
        documentSha256: input.documentSha256,
        dueAt: input.dueAt,
        idempotencyKey,
        requestDigest,
      });
    } catch (error) {
      if (error instanceof VaultConflictError)
        throw new ConflictException(error.message);
      throw error;
    }
  }

  async confirmPayeeAddress(
    organizationId: string,
    actorUserId: string,
    payeeId: string,
    note: string,
  ) {
    try {
      return await this.store.confirmPayeeAddress({
        organizationId,
        payeeId,
        actorUserId,
        note,
      });
    } catch (error) {
      if (error instanceof VaultNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof VaultConflictError)
        throw new ConflictException(error.message);
      throw error;
    }
  }

  /** Re-check a bill against the chain, e.g. after the owner approved it from their wallet. */
  async refresh(organizationId: string, actorUserId: string, billId: string) {
    const bill = await this.store.bill(organizationId, billId);
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status === 'UNKNOWN')
      throw new ConflictException(
        'Bill outcome is unknown; an operator must reconcile it',
      );
    return this.requeue(organizationId, actorUserId, billId, 'refresh');
  }

  /**
   * Operator decision for an UNKNOWN bill: forget the unconfirmed transaction and let the chain decide. Safe because
   * the vault refuses a second booking or payment of the same bill, so a late-landing original can't double-pay.
   */
  async invoices(organizationId: string) {
    return (await this.store.vaultInvoices(organizationId)).map(
      publicVaultInvoice,
    );
  }

  /** What a customer's wallet needs to pay an invoice into the vault; nothing else about the organization. */
  async payableInvoice(invoiceId: string) {
    const row = await this.store.vaultInvoiceFor(invoiceId);
    const binding = row && (await this.store.binding(row.organizationId));
    if (!row || !binding || binding.vaultAddress !== row.vaultAddress)
      throw new NotFoundException('Invoice is not payable on chain');
    return {
      chainId: binding.chainId,
      vaultAddress: row.vaultAddress,
      tokenAddress: binding.assetId.split(':').at(-1) as Address,
      invoiceKey: row.invoiceKey,
      docHash: row.docHash,
      amountAtomic: row.amountAtomic,
      status: row.status,
      paidTxHash: row.paidTxHash,
    };
  }

  /** Operator: an UNKNOWN invoice goes back to the processor, which reads the chain before doing anything. */
  async reconcileInvoice(
    organizationId: string,
    actorUserId: string,
    id: string,
  ) {
    const row = await this.store.vaultInvoice(organizationId, id);
    if (!row) throw new NotFoundException('Invoice not found');
    if (row.status !== 'UNKNOWN')
      throw new ConflictException('Invoice is not unknown');
    await this.store.settleInvoice({ organizationId, id, status: 'BOOKING' });
    await this.store.requeueInvoice(
      organizationId,
      id,
      actorUserId,
      'operator-reconcile',
    );
    return publicVaultInvoice({ ...row, status: 'BOOKING' });
  }

  async reconcile(organizationId: string, actorUserId: string, billId: string) {
    const bill = await this.store.bill(organizationId, billId);
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status !== 'UNKNOWN')
      throw new ConflictException('Bill is not unknown');
    await this.store.settle({ organizationId, billId, status: 'QUEUED' });
    return this.requeue(
      organizationId,
      actorUserId,
      billId,
      'operator-reconcile',
    );
  }

  /** Registers the vault token from its on-chain metadata so the ledger accepts it. */
  async ensureAsset() {
    const { chain, chainId, token } = this.settings();
    const metadata = await chain.token(token);
    return this.assets.registerCeloToken({
      chainId,
      address: token,
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      mainnet: chainId === 42220,
    });
  }

  private async requeue(
    organizationId: string,
    actorUserId: string,
    billId: string,
    reason: string,
  ) {
    try {
      await this.store.requeue(organizationId, billId, actorUserId, reason);
      return { queued: true };
    } catch (error) {
      if (error instanceof VaultNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof VaultConflictError)
        throw new ConflictException(error.message);
      throw error;
    }
  }

  private settings() {
    const { CELO_CHAIN_ID, CELO_VAULT_FACTORY, CELO_USDC_ADDRESS } =
      this.environment;
    if (
      !this.chain ||
      !CELO_CHAIN_ID ||
      !CELO_VAULT_FACTORY ||
      !CELO_USDC_ADDRESS
    )
      throw new ServiceUnavailableException('Celo vault is not configured');
    return {
      chain: this.chain,
      chainId: CELO_CHAIN_ID,
      factory: CELO_VAULT_FACTORY,
      token: CELO_USDC_ADDRESS,
    };
  }
}
