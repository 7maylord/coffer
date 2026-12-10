import { expect, test, type Page } from "@playwright/test";

const orgId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const invoiceId = "33333333-3333-4333-8333-333333333333";
const token = "p".repeat(43);
const amountAtomic = "12500001";

async function authenticated(page: Page) {
  await page.route("**/api/coffer/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      json: {
        sessionId: "session-1",
        userId,
        expiresAt: "2026-11-20T12:00:00.000Z",
        email: null,
        wallets: [
          {
            network: "eip155",
            accountId: "0x00000000000000000000000000000000000000a3",
          },
        ],
        memberships: [{ organizationId: orgId, role: "OWNER" }],
      },
    }),
  );
  await page.route("**/api/coffer/v1/organizations", (route) =>
    route.fulfill({
      status: 200,
      json: [{ id: orgId, slug: "forma", name: "Forma Studio", role: "OWNER" }],
    }),
  );
}

function invoice(status: "DRAFT" | "ISSUED" = "DRAFT") {
  return {
    id: invoiceId,
    organizationId: orgId,
    invoiceNumber: "INV-2026-0042",
    status,
    paymentState: "UNPAID",
    currency: "mock:celo:usdc",
    totalAmountAtomic: amountAtomic,
    verifiedReceivedAtomic: "0",
    outstandingAmountAtomic: amountAtomic,
    payeeDestination: "mock-recipient",
    customer: { displayName: "Northstar Labs", email: "pay@northstar.test" },
    lineItems: [{ description: "Protocol design", amountAtomic }],
    metadata: {},
    dueDate: "2026-11-30T23:59:59.000Z",
    revision: 1,
    version: status === "DRAFT" ? 1 : 2,
    createdByUserId: userId,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    issuedAt: status === "DRAFT" ? null : "2026-11-01T10:01:00.000Z",
    expiredAt: null,
    voidedAt: null,
    paidAt: null,
    paymentAttempts: [],
  };
}

test("staff create and issue an exact mock-USDC invoice", async ({
  context,
  page,
}) => {
  await context.addCookies([
    {
      name: "coffer_csrf",
      value: "c".repeat(43),
      domain: "127.0.0.1",
      path: "/",
      sameSite: "Strict",
    },
  ]);
  await authenticated(page);
  let current: ReturnType<typeof invoice> | null = null;
  await page.route(`**/api/coffer/v1/orgs/${orgId}/invoices`, async (route) => {
    if (route.request().method() === "POST") {
      const body = await route.request().postDataJSON();
      expect(route.request().headers()["x-csrf-token"]).toBe("c".repeat(43));
      expect(body.lineItems[0].amountAtomic).toBe(amountAtomic);
      expect(body.currency).toBe("mock:celo:usdc");
      current = invoice();
      await route.fulfill({
        status: 201,
        json: { invoice: current, publicToken: token },
      });
      return;
    }
    await route.fulfill({ status: 200, json: current ? [current] : [] });
  });
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/invoices/${invoiceId}/issue`,
    (route) =>
      route.fulfill({ status: 201, json: (current = invoice("ISSUED")) }),
  );

  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create invoice" }).click();
  await page.getByLabel("Invoice number").fill("INV-2026-0042");
  await page.getByLabel("Due date").fill("2026-11-30");
  await page.getByLabel("Customer name").fill("Northstar Labs");
  await page.getByLabel("Customer email · optional").fill("pay@northstar.test");
  await page.getByLabel("Line item").fill("Protocol design");
  await page.getByLabel("Amount · Mock USDC").fill("12.500001");
  await page.getByLabel("Mock recipient").fill("mock-recipient");
  await page.getByRole("button", { name: "Create draft" }).click();
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await expect(page.getByText("HOSTED PAYMENT")).toBeVisible();
});

test("a hosted mock invoice tells the payer wallet payment moved to Celo", async ({
  page,
}) => {
  await authenticated(page);
  const {
    customer: _customer,
    metadata: _metadata,
    ...publicFields
  } = invoice("ISSUED");
  const publicInvoice = {
    invoiceNumber: publicFields.invoiceNumber,
    status: publicFields.status,
    paymentState: publicFields.paymentState,
    currency: publicFields.currency,
    totalAmountAtomic: publicFields.totalAmountAtomic,
    verifiedReceivedAtomic: publicFields.verifiedReceivedAtomic,
    outstandingAmountAtomic: publicFields.outstandingAmountAtomic,
    payeeDestination: publicFields.payeeDestination,
    lineItems: publicFields.lineItems,
    dueDate: publicFields.dueDate,
  };
  await page.route(`**/api/coffer/v1/public/invoices/${token}`, (route) =>
    route.fulfill({ status: 200, json: publicInvoice }),
  );

  await page.goto(`/pay/${token}`);
  await expect(
    page.getByRole("heading", { name: /Approve the exact invoice amount/ }),
  ).toBeVisible();
  // Only vault invoices are wallet-payable; the payer is told where to go instead.
  await expect(page.getByText(/moving to USDC on Celo/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Pay with wallet/ }),
  ).toHaveCount(0);
});

test("invalid hosted token fails closed without exposing invoice data", async ({
  page,
}) => {
  await page.route(`**/api/coffer/v1/public/invoices/${token}`, (route) =>
    route.fulfill({ status: 404, json: {} }),
  );
  await page.goto(`/pay/${token}`);
  await expect(
    page.getByRole("heading", { name: "Invoice unavailable." }),
  ).toBeVisible();
});

const vaultAddress = `0x${"d".repeat(40)}`;
const usdcToken = `0x${"c".repeat(40)}`;
const usdcAsset = `eip155:11142220:erc20:${usdcToken}`;

function publicUsdcInvoice() {
  return {
    invoiceNumber: "INV-2026-0050",
    status: "ISSUED",
    paymentState: "UNPAID",
    currency: usdcAsset,
    totalAmountAtomic: "75000000",
    verifiedReceivedAtomic: "0",
    outstandingAmountAtomic: "75000000",
    payeeDestination: vaultAddress,
    lineItems: [{ description: "Design work", amountAtomic: "75000000" }],
    dueDate: "2026-12-30T23:59:59.000Z",
  };
}

function payable(status: "BOOKING" | "OPEN") {
  return {
    chainId: 11142220,
    vaultAddress,
    tokenAddress: usdcToken,
    invoiceKey: `0x${"3".repeat(64)}`,
    docHash: `0x${"4".repeat(64)}`,
    amountAtomic: "75000000",
    status,
    paidTxHash: null,
  };
}

test("a vault invoice is paid from the customer's own wallet straight into the business vault", async ({
  page,
}) => {
  await page.route(`**/api/coffer/v1/public/invoices/${token}`, (route) =>
    route.fulfill({ status: 200, json: publicUsdcInvoice() }),
  );
  await page.route(`**/api/coffer/v1/public/invoices/${token}/vault`, (route) =>
    route.fulfill({ status: 200, json: payable("OPEN") }),
  );
  await page.goto(`/pay/${token}`);
  await expect(
    page.getByRole("button", { name: /Pay with wallet/ }),
  ).toBeEnabled();
  await expect(page.getByText("75 USDC")).toBeVisible();
  await expect(page.getByText(vaultAddress).first()).toBeVisible();
});

test("an invoice still being registered on Celo cannot be paid yet", async ({
  page,
}) => {
  await page.route(`**/api/coffer/v1/public/invoices/${token}`, (route) =>
    route.fulfill({ status: 200, json: publicUsdcInvoice() }),
  );
  await page.route(`**/api/coffer/v1/public/invoices/${token}/vault`, (route) =>
    route.fulfill({ status: 200, json: payable("BOOKING") }),
  );
  await page.goto(`/pay/${token}`);
  await expect(
    page.getByText(/Registering this invoice on Celo/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Pay with wallet/ }),
  ).toHaveCount(0);
});

test("with a bound vault, staff bill in USDC and the vault is the only possible recipient", async ({
  context,
  page,
}) => {
  await context.addCookies([
    {
      name: "coffer_csrf",
      value: "c".repeat(43),
      domain: "127.0.0.1",
      path: "/",
      sameSite: "Strict",
    },
  ]);
  await authenticated(page);
  await page.route(`**/api/coffer/v1/orgs/${orgId}/vault`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        binding: {
          organizationId: orgId,
          chainId: 11142220,
          factoryAddress: `0x${"f".repeat(40)}`,
          vaultAddress,
          ownerAddress: `0x${"b".repeat(40)}`,
          assetId: usdcAsset,
          organizationCommitment: `0x${"e".repeat(64)}`,
          fromBlock: "100",
          cashSyncedBlock: null,
          verifiedAt: "2026-12-06T10:00:00.000Z",
        },
        asset: { assetId: usdcAsset, symbol: "USDC", decimals: 6 },
        organizationCommitment: `0x${"e".repeat(64)}`,
        chainId: 11142220,
        factoryAddress: `0x${"f".repeat(40)}`,
        tokenAddress: usdcToken,
        agentAddress: `0x${"9".repeat(40)}`,
        agentGas: null,
        onChainAgent: null,
        agentRotationNeeded: false,
        liveEnabled: true,
      },
    }),
  );
  await page.route(`**/api/coffer/v1/orgs/${orgId}/vault/invoices`, (route) =>
    route.fulfill({ status: 200, json: [] }),
  );
  let sent: Record<string, unknown> | undefined;
  await page.route(`**/api/coffer/v1/orgs/${orgId}/invoices`, async (route) => {
    if (route.request().method() === "POST") {
      sent = await route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        json: {
          invoice: {
            ...invoice(),
            currency: usdcAsset,
            totalAmountAtomic: "12500000",
            outstandingAmountAtomic: "12500000",
            payeeDestination: vaultAddress,
            lineItems: [
              { description: "Design work", amountAtomic: "12500000" },
            ],
          },
          publicToken: token,
        },
      });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });

  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create invoice" }).click();
  await expect(page.getByRole("combobox", { name: /^Paid in/ })).toHaveValue(
    usdcAsset,
  );
  await expect(page.getByLabel("Paid into", { exact: true })).toHaveValue(
    vaultAddress,
  );
  await expect(page.getByLabel("Mock recipient")).toHaveCount(0);
  await page.getByLabel("Invoice number").fill("INV-2026-0050");
  await page.getByLabel("Due date").fill("2026-12-30");
  await page.getByLabel("Customer name").fill("Ada Customer");
  await page.getByLabel("Line item").fill("Design work");
  await page.getByLabel("Amount · USDC").fill("12.5");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect.poll(() => sent).toBeTruthy();
  expect(sent).toMatchObject({
    currency: usdcAsset,
    payeeDestination: vaultAddress,
    lineItems: [{ description: "Design work", amountAtomic: "12500000" }],
  });
});

// ADR-0029: the AI only fills the form; the person still saves a draft through the normal route.
test("a one-sentence draft fills the form with an exact total and creates nothing by itself", async ({
  context,
  page,
}) => {
  await context.addCookies([
    {
      name: "coffer_csrf",
      value: "c".repeat(43),
      domain: "127.0.0.1",
      path: "/",
      sameSite: "Strict",
    },
  ]);
  await authenticated(page);
  let draftBody: unknown;
  let created: {
    lineItems: { amountAtomic: string; description: string }[];
  } | null = null;
  await page.route(`**/api/coffer/v1/orgs/${orgId}/invoices`, async (route) => {
    if (route.request().method() === "POST") {
      created = await route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        json: { invoice: invoice(), publicToken: token },
      });
      return;
    }
    await route.fulfill({ status: 200, json: [] });
  });
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/invoices/draft-from-text`,
    async (route) => {
      draftBody = await route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        json: {
          currency: "mock:celo:usdc",
          customer: { displayName: "Bolu Foods", email: "ap@bolu.test" },
          lineItems: [
            { description: "Catering", amountAtomic: "1200000000" },
            { description: "Delivery", amountAtomic: "500001" },
          ],
          dueDate: "2026-12-31T00:00:00.000Z",
          provider: "mock",
          model: "mock-invoice-drafter-v1",
          attestationStatus: "NOT_REQUESTED",
          draftId: "77777777-7777-4777-8777-777777777777",
          logSequence: 1,
        },
      });
    },
  );

  await page.goto("/invoices");
  await page.getByRole("button", { name: "Create invoice" }).click();
  await page
    .getByLabel("Describe it in one sentence")
    .fill(
      "Bill Bolu Foods 1200 for catering plus 0.500001 delivery, due 31 Dec",
    );
  await page.getByRole("button", { name: "Draft with AI" }).click();
  await expect(page.getByText(/2 lines were combined into one/)).toBeVisible();
  expect(draftBody).toEqual({
    text: "Bill Bolu Foods 1200 for catering plus 0.500001 delivery, due 31 Dec",
    currency: "mock:celo:usdc",
  });
  // Exact integer sum, no thousands separator, so the form's own parser accepts it.
  await expect(page.getByLabel("Amount · Mock USDC")).toHaveValue(
    "1200.500001",
  );
  await expect(page.getByLabel("Customer name")).toHaveValue("Bolu Foods");
  await expect(page.getByLabel("Due date")).toHaveValue("2026-12-31");
  expect(created).toBeNull();

  await page.getByLabel("Invoice number").fill("INV-2026-0043");
  await page.getByLabel("Mock recipient").fill("mock-recipient");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect
    .poll(() => created?.lineItems[0]?.amountAtomic)
    .toBe("1200500001");
  expect(created!.lineItems[0]!.description).toBe("Catering; Delivery");
});

// ADR-0029: until an email provider is approved, a reminder must never look delivered.
test("a recorded reminder says it was not sent", async ({ page }) => {
  await authenticated(page);
  await page.route(`**/api/coffer/v1/orgs/${orgId}/invoices`, (route) =>
    route.fulfill({ status: 200, json: [invoice("ISSUED")] }),
  );
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/invoices/${invoiceId}/reminders`,
    (route) =>
      route.fulfill({
        status: 200,
        json: [
          {
            kind: "DUE_SOON",
            recipientEmail: "pay@northstar.test",
            channel: "mock",
            sentAt: "2026-12-07T09:00:00.000Z",
          },
        ],
      }),
  );
  await page.goto("/invoices");
  await page.getByRole("button", { name: /INV-2026-0042/ }).click();
  await expect(page.getByText("DUE SOON")).toBeVisible();
  await expect(
    page.getByText(/recorded, not sent: no email provider yet/),
  ).toBeVisible();
  await expect(page.getByText(/sent to pay@northstar\.test/)).toHaveCount(0);
});
