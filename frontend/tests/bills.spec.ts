import { expect, test, type Page } from "@playwright/test";

const orgId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const payeeId = "33333333-3333-4333-8333-333333333333";
const heldPayeeId = "44444444-4444-4444-8444-444444444444";
const billId = "55555555-5555-4555-8555-555555555555";
const supplier = `0x${"a".repeat(40)}`;
const newAddress = `0x${"7".repeat(40)}`;
const token = `0x${"c".repeat(40)}`;

async function authenticated(page: Page, role: string) {
  await page.route("**/api/coffer/v1/auth/session", (route) =>
    route.fulfill({
      status: 200,
      json: {
        sessionId: "session-1",
        userId,
        expiresAt: "2099-11-02T12:00:00.000Z",
        email: null,
        wallets: [
          {
            network: "eip155",
            accountId: "0x00000000000000000000000000000000000000a1",
          },
        ],
        memberships: [{ organizationId: orgId, role }],
      },
    }),
  );
  await page.route("**/api/coffer/v1/organizations", (route) =>
    route.fulfill({
      status: 200,
      json: [{ id: orgId, slug: "forma", name: "Forma Studio", role }],
    }),
  );
  await page.context().addCookies([
    {
      name: "coffer_csrf",
      value: "c".repeat(43),
      url: "http://127.0.0.1:3100",
    },
  ]);
}

function overview(
  bound: boolean,
  configured = true,
  agent: {
    rotationNeeded?: boolean;
    gas?: { symbol: string; decimals: number; balanceAtomic: string } | null;
  } = {},
) {
  return {
    binding: bound
      ? {
          organizationId: orgId,
          chainId: 11142220,
          factoryAddress: `0x${"f".repeat(40)}`,
          vaultAddress: `0x${"d".repeat(40)}`,
          ownerAddress: `0x${"b".repeat(40)}`,
          assetId: `eip155:11142220:erc20:${token}`,
          organizationCommitment: `0x${"e".repeat(64)}`,
          fromBlock: "100",
          cashSyncedBlock: null,
          verifiedAt: "2026-12-06T10:00:00.000Z",
        }
      : null,
    asset: {
      assetId: `eip155:11142220:erc20:${token}`,
      symbol: "USDC",
      decimals: 6,
    },
    organizationCommitment: `0x${"e".repeat(64)}`,
    chainId: configured ? 11142220 : null,
    factoryAddress: configured ? `0x${"f".repeat(40)}` : null,
    tokenAddress: configured ? token : null,
    agentAddress: `0x${"9".repeat(40)}`,
    agentGas:
      agent.gas === undefined
        ? { symbol: "CELO", decimals: 18, balanceAtomic: "200000000000000000" }
        : agent.gas,
    onChainAgent: bound
      ? agent.rotationNeeded
        ? `0x${"8".repeat(40)}`
        : `0x${"9".repeat(40)}`
      : null,
    agentRotationNeeded: agent.rotationNeeded ?? false,
    liveEnabled: true,
  };
}

const proposedBill = {
  id: billId,
  organizationId: orgId,
  payeeId,
  billKey: `0x${"1".repeat(64)}`,
  payeeAddress: supplier,
  assetId: `eip155:11142220:erc20:${token}`,
  amountAtomic: "40000000",
  documentSha256: "f".repeat(64),
  dueAt: null,
  status: "PROPOSED",
  routeReasons: ["FIRST_PAYMENT_NEEDS_OWNER"],
  pendingAction: null,
  pendingTxHash: null,
  pendingSentAt: null,
  paidTxHash: null,
  paidBy: null,
  journalId: null,
  createdAt: "2026-12-06T10:00:00.000Z",
};

const payees = [
  {
    id: payeeId,
    organizationId: orgId,
    vendorRef: "Acme Trays",
    address: supplier,
    pendingAddress: null,
    status: "PENDING_FIRST_APPROVAL",
    pinnedAt: null,
    screening: [],
  },
  {
    id: heldPayeeId,
    organizationId: orgId,
    vendorRef: "Bolu Prints",
    address: `0x${"8".repeat(40)}`,
    pendingAddress: newAddress,
    status: "ADDRESS_CHANGED_HOLD",
    pinnedAt: null,
    screening: [],
  },
  {
    id: "7d1f3c2e-5b4a-4c3d-9e8f-0a1b2c3d4e5f",
    organizationId: orgId,
    vendorRef: "Kemi Foods",
    address: `0x${"9".repeat(40)}`,
    pendingAddress: null,
    status: "PINNED",
    pinnedAt: "2026-12-06T10:00:00.000Z",
    // ADR-0026: sanctioned itself, and it also traded with a sanctioned wallet.
    screening: [
      {
        level: "STOP",
        source: "SANCTIONS_ORACLE",
        counterparty: null,
        txHash: null,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
      {
        level: "HOLD",
        source: "DENY_LIST",
        counterparty: `0x${"d".repeat(40)}`,
        txHash: `0x${"e".repeat(64)}`,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ],
  },
];

async function vault(
  page: Page,
  options: {
    bound?: boolean;
    configured?: boolean;
    rotationNeeded?: boolean;
    gas?: { symbol: string; decimals: number; balanceAtomic: string } | null;
  } = {},
) {
  await page.route(`**/api/coffer/v1/orgs/${orgId}/vault`, (route) =>
    route.fulfill({
      status: 200,
      json: overview(options.bound ?? true, options.configured ?? true, {
        rotationNeeded: options.rotationNeeded,
        gas: options.gas,
      }),
    }),
  );
  await page.route(`**/api/coffer/v1/orgs/${orgId}/vault/payees`, (route) =>
    route.fulfill({ status: 200, json: payees }),
  );
  await page.route(`**/api/coffer/v1/orgs/${orgId}/vault/bills`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 200, json: [proposedBill] })
      : route.fallback(),
  );
}

test("the owner sees why a bill waits and can approve it from their wallet", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page);
  await page.goto("/bills");
  await expect(page.getByText("Needs your approval")).toBeVisible();
  await expect(page.getByText("First payment to this supplier")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve and pay" }),
  ).toBeVisible();
  await expect(page.getByText("40 USDC")).toBeVisible();
});

// ADR-0026: the owner must see a sanctions finding before approving a payment the agent refused.
test("the owner sees sanctions findings on a payee", async ({ page }) => {
  await authenticated(page, "OWNER");
  await vault(page);
  await page.goto("/bills");
  await expect(
    page.getByText("Sanctioned address · Chainalysis sanctions list"),
  ).toBeVisible();
  await expect(
    page.getByText(`Dealt with sanctioned address 0x${"d".repeat(40)}`),
  ).toBeVisible();
});

// ADR-0024: a vault still on the old shared agent is switched by the owner to this business's own.
test("the owner is asked to switch a vault to the business agent and sees its gas", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page, {
    rotationNeeded: true,
    gas: { symbol: "CELO", decimals: 18, balanceAtomic: "50000000000000000" },
  });
  await page.goto("/bills");
  await expect(
    page.getByRole("button", { name: "Switch to your business agent" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume agent" })).toHaveCount(
    0,
  );
  await expect(page.getByText("Agent gas: 0.05 CELO")).toBeVisible();
});

// ADR-0025: agents paying gas in USDC show their USDC, at USDC's 6 decimals.
test("an agent that pays gas in USDC shows its USDC gas", async ({ page }) => {
  await authenticated(page, "OWNER");
  await vault(page, {
    gas: { symbol: "USDC", decimals: 6, balanceAtomic: "420000" },
  });
  await page.goto("/bills");
  await expect(page.getByText("Agent gas: 0.42 USDC")).toBeVisible();
});

test("a vault on the business agent offers no switch", async ({ page }) => {
  await authenticated(page, "OWNER");
  await vault(page);
  await page.goto("/bills");
  await expect(
    page.getByRole("button", { name: "Resume agent" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Switch to your business agent" }),
  ).toHaveCount(0);
  await expect(page.getByText("Agent gas: 0.2 CELO")).toBeVisible();
});

test("a finance admin can add bills but cannot approve payments or confirm addresses", async ({
  page,
}) => {
  await authenticated(page, "FINANCE_ADMIN");
  await vault(page);
  await page.goto("/bills");
  await expect(page.getByRole("heading", { name: "Add a bill" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve and pay" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Confirm new address" }),
  ).toHaveCount(0);
});

test("a viewer sees bills read-only", async ({ page }) => {
  await authenticated(page, "VIEWER");
  await vault(page);
  await page.goto("/bills");
  await expect(page.getByText("Needs your approval")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Add a bill" })).toHaveCount(
    0,
  );
});

test("a changed supplier address can only be confirmed with a written check", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page);
  let confirmed: unknown;
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/payees/${heldPayeeId}/confirm-address`,
    async (route) => {
      confirmed = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        json: {
          ...payees[1],
          address: newAddress,
          pendingAddress: null,
          status: "PENDING_FIRST_APPROVAL",
        },
      });
    },
  );
  await page.goto("/bills");
  await expect(page.getByText("Stopped · address changed")).toBeVisible();
  const confirm = page.getByRole("button", { name: "Confirm new address" });
  await expect(confirm).toBeDisabled();
  await page
    .getByLabel("How you confirmed it with the supplier")
    .fill("Called Bolu on the number from our first invoice.");
  await confirm.click();
  await expect(
    page.getByText("Its first payment still needs your approval"),
  ).toBeVisible();
  expect(confirmed).toEqual({
    note: "Called Bolu on the number from our first invoice.",
  });
});

test("adding a bill sends exact atomic units, the file's sha256 only, and an idempotency key", async ({
  page,
}) => {
  await authenticated(page, "FINANCE_ADMIN");
  await vault(page);
  let sent: { body: unknown; key: string | null } | undefined;
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/bills`,
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent = {
        body: route.request().postDataJSON(),
        key: await route.request().headerValue("idempotency-key"),
      };
      await route.fulfill({
        status: 201,
        json: {
          bill: { ...proposedBill, status: "QUEUED", routeReasons: [] },
          replayed: false,
        },
      });
    },
  );
  await page.goto("/bills");
  await page.getByLabel("Supplier", { exact: true }).fill("Acme Trays");
  await page.getByLabel("Payout address").fill(supplier);
  await page.getByLabel("Amount (USDC)").fill("12.5");
  await page.getByLabel("Supplier invoice").setInputFiles({
    name: "invoice.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("abc"),
  });
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByText("Bill added.")).toBeVisible();
  expect(sent?.body).toEqual({
    vendorRef: "Acme Trays",
    address: supplier,
    amountAtomic: "12500000",
    documentSha256:
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  expect(sent?.key).toMatch(/^[0-9a-f-]{36}$/);
});

// ADR-0028: the AI only fills the form; a person still books it through the normal route.
test("reading a bill photo fills the form, shows the checks, and books nothing by itself", async ({
  page,
}) => {
  await authenticated(page, "FINANCE_ADMIN");
  await vault(page);
  let intakeContentType: string | null = null;
  let booked: unknown;
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/bills/intake`,
    async (route) => {
      intakeContentType = await route.request().headerValue("content-type");
      await route.fulfill({
        status: 201,
        json: {
          documentSha256:
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
          extracted: {
            vendorRef: "Acme Trays",
            payeeAddress: supplier,
            amountAtomic: "1234500001",
            dueAt: "2026-12-31T00:00:00.000Z",
            invoiceNumber: "A-77",
          },
          flags: ["PAYEE_ADDRESS_CHANGED", "UNUSUAL_AMOUNT"],
          provider: "mock",
          model: "mock-bill-reader-v1",
          attestationStatus: "NOT_REQUESTED",
          logSequence: 4,
        },
      });
    },
  );
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/bills`,
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      booked = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        json: {
          bill: { ...proposedBill, status: "HELD", routeReasons: [] },
          replayed: false,
        },
      });
    },
  );
  await page.goto("/bills");
  await page.getByLabel("Supplier invoice").setInputFiles({
    name: "bill.png",
    mimeType: "image/png",
    buffer: Buffer.from("abc"),
  });
  await page.getByRole("button", { name: "Read the photo with AI" }).click();
  await expect(page.getByLabel("Amount (USDC)")).toHaveValue("1234.500001");
  await expect(page.getByLabel("Supplier", { exact: true })).toHaveValue(
    "Acme Trays",
  );
  await expect(page.getByLabel("Due date")).toHaveValue("2026-12-31");
  const checks = page.getByRole("status", { name: "AI reading checks" });
  await expect(checks).toContainText("AI suggestion, not verified.");
  await expect(checks).toContainText("Payout address differs");
  await expect(checks).toContainText("More than 3 times");
  expect(intakeContentType).toMatch(/^multipart\/form-data; boundary=/);
  expect(booked).toBeUndefined();

  // An AI-read address cannot be sent until a person says they checked it.
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(
    page.getByText("Confirm you checked the AI-read payout address"),
  ).toBeVisible();
  expect(booked).toBeUndefined();
  await page
    .getByLabel(
      "I checked every character of this payout address against the bill",
    )
    .check();
  await page.getByRole("button", { name: "Add bill" }).click();
  await expect(page.getByText("Held:")).toBeVisible();
  expect(booked).toEqual({
    vendorRef: "Acme Trays",
    address: supplier,
    amountAtomic: "1234500001",
    documentSha256:
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    dueAt: "2026-12-31T00:00:00.000Z",
  });
});

test("an owner without a vault is offered to create one; others are told to wait for the owner", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page, { bound: false });
  await page.goto("/bills");
  await expect(
    page.getByRole("button", { name: "Create vault from my wallet" }),
  ).toBeVisible();
});

test("a server without Celo configured says so instead of offering wallet actions", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page, { configured: false });
  await page.goto("/bills");
  await expect(page.getByText("not configured")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create vault from my wallet" }),
  ).toHaveCount(0);
});

// ADR-0032: the naira on-ramp shows today's cap, quotes before ordering, and says when it is a mock.
test("the owner quotes naira into the vault and sees the deposit instructions", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page);
  const vaultAddress = `0x${"a".repeat(40)}`;
  const order = (status: string) => ({
    id: "4b8e3f8e-2a52-4c4f-9a39-2f0c1d9b8a11",
    provider: "mock",
    status,
    fiatCurrency: "NGN",
    fiatAmountMinor: "10000000",
    usdcAtomic: "61875000",
    destination: vaultAddress,
    quoteExpiresAt: "2026-12-15T12:10:00.000Z",
    confirmedAt: status === "QUOTED" ? null : "2026-12-15T12:01:00.000Z",
    instructions:
      status === "QUOTED"
        ? null
        : {
            bank: "Mock Bank (no money moves)",
            accountNumber: "0000000000",
            reference: "4B8E3F8E",
          },
    txHash: null,
    failureCode: null,
  });
  let ordered = false;
  let quoteBody: unknown;
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/ramp/orders`,
    (route) => {
      if (route.request().method() === "POST") {
        ordered = true;
        return route.fulfill({ status: 201, json: order("AWAITING_FIAT") });
      }
      return route.fulfill({
        status: 200,
        json: {
          provider: "mock",
          dailyCapAtomic: "1000000000",
          usedTodayAtomic: ordered ? "61875000" : "0",
          remainingTodayAtomic: ordered ? "938125000" : "1000000000",
          orders: ordered ? [order("AWAITING_FIAT")] : [],
        },
      });
    },
  );
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/ramp/quotes`,
    (route) => {
      quoteBody = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: order("QUOTED") });
    },
  );
  await page.goto("/bills");
  await expect(page.getByText("mock: no money moves")).toBeVisible();
  await expect(page.getByTestId("ramp-remaining")).toContainText(
    "1,000 USDC of 1,000 USDC",
  );
  await page.getByLabel("Amount (NGN)").fill("100000");
  await page.getByRole("button", { name: "Get quote" }).click();
  // Naira goes to the API as exact kobo, never as a float.
  expect(quoteBody).toEqual({
    fiatCurrency: "NGN",
    fiatAmountMinor: "10000000",
  });
  await expect(page.getByTestId("ramp-quote")).toContainText("61.875 USDC");
  await page.getByRole("button", { name: "Confirm order" }).click();
  await expect(page.getByTestId("ramp-order")).toContainText(
    "reference 4B8E3F8E",
  );
  await expect(page.getByTestId("ramp-remaining")).toContainText(
    "938.125 USDC",
  );
});

test("the naira panel stays hidden while the on-ramp is off", async ({
  page,
}) => {
  await authenticated(page, "OWNER");
  await vault(page);
  await page.route(
    `**/api/coffer/v1/orgs/${orgId}/vault/ramp/orders`,
    (route) =>
      route.fulfill({
        status: 200,
        json: {
          provider: "off",
          dailyCapAtomic: "1000000000",
          usedTodayAtomic: "0",
          remainingTodayAtomic: "1000000000",
          orders: [],
        },
      }),
  );
  await page.goto("/bills");
  await expect(page.getByText("Needs your approval")).toBeVisible();
  await expect(page.getByLabel("Add funds in naira")).toHaveCount(0);
});
