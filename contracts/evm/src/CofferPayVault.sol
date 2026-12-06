// SPDX-License-Identifier: MIT
// Derived from Syncly's PayVault.sol and InvoiceBook.sol (MIT, Copyright (c) 2026 Syncly, github.com/neromtoobad).
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title CofferPayVault: one business's bill money, which Coffer's agent may spend only inside the owner's rules.
/// @notice The owner funds the vault with one ERC-20 and sets its rules: which payees may be paid automatically, the
/// most per bill and the most per week. The agent books bills (payee, exact amount and document hash are fixed
/// forever) and pays a booked bill to an approved payee under both caps, once. Anything else it can only propose;
/// the owner pays it from here. Only the owner withdraws, changes rules, or rotates/pauses the agent.
/// Invoices the business sends are booked here too (exact amount and document hash, fixed forever); anyone may
/// pay one, once, and the money can only land in this vault.
contract CofferPayVault {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Booked,
        Paid,
        Cancelled
    }

    struct Bill {
        address payee;
        uint96 amount;
        bytes32 docHash;
        Status status;
    }

    enum InvoiceStatus {
        None,
        Open,
        Paid,
        Cancelled
    }

    struct Invoice {
        uint96 amount;
        bytes32 docHash;
        InvoiceStatus status;
    }

    IERC20 public immutable token;
    address public immutable owner;
    bytes32 public immutable orgCommitment;

    address public agent; // address(0) = paused
    uint96 public perBillCap;
    uint96 public weekCap;
    uint96 public spent; // autopaid in the current window
    uint64 public weekStart; // ponytail: fixed 7-day window (Syncly's design); rolling window if owners ask

    mapping(address => bool) public allowed;
    mapping(bytes32 => Bill) public bills;
    mapping(bytes32 => Invoice) public invoices;

    event AgentSet(address agent);
    event LimitsSet(uint96 perBillCap, uint96 weekCap);
    event PayeeSet(address indexed payee, bool allowed);
    event Booked(bytes32 indexed id, address indexed payee, uint96 amount, bytes32 docHash);
    event Autopaid(bytes32 indexed id, address indexed payee, uint96 amount, uint96 spentThisWeek);
    event Proposed(bytes32 indexed id, address indexed payee, uint96 amount, string reason);
    event Approved(bytes32 indexed id, address indexed payee, uint96 amount);
    event Cancelled(bytes32 indexed id, address by);
    event Withdrawn(address indexed to, uint256 amount);
    event InvoiceBooked(bytes32 indexed id, uint96 amount, bytes32 docHash);
    event InvoicePaid(bytes32 indexed id, address indexed payer, uint96 amount);
    event InvoiceCancelled(bytes32 indexed id, address by);

    error NotOwner();
    error NotAgent();
    error NotOwnerOrAgent();
    error BadBill();
    error BillExists();
    error NotBooked();
    error PayeeNotAllowed();
    error OverPerBillCap();
    error OverWeekCap();
    error ZeroAddress();
    error BadInvoice();
    error InvoiceExists();
    error InvoiceNotOpen();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent || agent == address(0)) revert NotAgent();
        _;
    }

    modifier onlyOwnerOrAgent() {
        if (msg.sender != owner && (msg.sender != agent || agent == address(0))) revert NotOwnerOrAgent();
        _;
    }

    constructor(
        IERC20 token_,
        address owner_,
        bytes32 orgCommitment_,
        address agent_,
        uint96 perBillCap_,
        uint96 weekCap_,
        address[] memory payees
    ) {
        if (address(token_) == address(0) || owner_ == address(0)) revert ZeroAddress();
        token = token_;
        owner = owner_;
        orgCommitment = orgCommitment_;
        agent = agent_;
        perBillCap = perBillCap_;
        weekCap = weekCap_;
        weekStart = uint64(block.timestamp);
        emit AgentSet(agent_);
        emit LimitsSet(perBillCap_, weekCap_);
        for (uint256 i = 0; i < payees.length; i++) {
            if (payees[i] == address(0)) revert ZeroAddress();
            allowed[payees[i]] = true;
            emit PayeeSet(payees[i], true);
        }
    }

    // ---------------------------------------------------------------- the agent

    /// Book a bill. Its payee, amount and document hash can never change afterwards.
    function book(bytes32 id, address payee, uint96 amount, bytes32 docHash) external onlyAgent {
        if (payee == address(0) || amount == 0) revert BadBill();
        if (bills[id].status != Status.None) revert BillExists();
        bills[id] = Bill(payee, amount, docHash, Status.Booked);
        emit Booked(id, payee, amount, docHash);
    }

    /// Pay a booked bill automatically: an approved payee, under both caps, once.
    function autopay(bytes32 id) external onlyAgent {
        Bill storage b = bills[id];
        if (b.status != Status.Booked) revert NotBooked();
        if (!allowed[b.payee]) revert PayeeNotAllowed();
        if (b.amount > perBillCap) revert OverPerBillCap();
        if (block.timestamp >= uint256(weekStart) + 7 days) {
            weekStart = uint64(block.timestamp);
            spent = 0;
        }
        if (uint256(spent) + b.amount > weekCap) revert OverWeekCap();
        b.status = Status.Paid;
        spent += b.amount;
        token.safeTransfer(b.payee, b.amount);
        emit Autopaid(id, b.payee, b.amount, spent);
    }

    /// Outside the rules the agent can only ask; the owner decides with `approve`.
    function propose(bytes32 id, string calldata reason) external onlyAgent {
        Bill storage b = bills[id];
        if (b.status != Status.Booked) revert NotBooked();
        emit Proposed(id, b.payee, b.amount, reason);
    }

    // ---------------------------------------------------------------- the owner

    /// The owner pays a booked bill: their own decision, outside the caps.
    function approve(bytes32 id) external onlyOwner {
        Bill storage b = bills[id];
        if (b.status != Status.Booked) revert NotBooked();
        b.status = Status.Paid;
        token.safeTransfer(b.payee, b.amount);
        emit Approved(id, b.payee, b.amount);
    }

    function cancel(bytes32 id) external onlyOwnerOrAgent {
        Bill storage b = bills[id];
        if (b.status != Status.Booked) revert NotBooked();
        b.status = Status.Cancelled;
        emit Cancelled(id, msg.sender);
    }

    function withdraw(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    function setLimits(uint96 perBillCap_, uint96 weekCap_) external onlyOwner {
        perBillCap = perBillCap_;
        weekCap = weekCap_;
        emit LimitsSet(perBillCap_, weekCap_);
    }

    function setPayee(address payee, bool ok) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        allowed[payee] = ok;
        emit PayeeSet(payee, ok);
    }

    /// Rotate the agent key, or pause it with address(0).
    function setAgent(address agent_) external onlyOwner {
        agent = agent_;
        emit AgentSet(agent_);
    }

    // ---------------------------------------------------------------- invoices the business is paid on

    /// Book an invoice. Its amount and document hash can never change; it can only ever be paid into this vault.
    function bookInvoice(bytes32 id, uint96 amount, bytes32 docHash) external onlyOwnerOrAgent {
        if (amount == 0 || docHash == bytes32(0)) revert BadInvoice();
        if (invoices[id].status != InvoiceStatus.None) revert InvoiceExists();
        invoices[id] = Invoice(amount, docHash, InvoiceStatus.Open);
        emit InvoiceBooked(id, amount, docHash);
    }

    /// Pay an open invoice in full, once. The payer approves `amount` of `token` to this vault first.
    function payInvoice(bytes32 id) external {
        Invoice storage inv = invoices[id];
        if (inv.status != InvoiceStatus.Open) revert InvoiceNotOpen();
        inv.status = InvoiceStatus.Paid; // before the transfer: a re-entrant call finds it paid
        token.safeTransferFrom(msg.sender, address(this), inv.amount);
        emit InvoicePaid(id, msg.sender, inv.amount);
    }

    /// Withdraw an unpaid invoice (voided or expired in Coffer), so it can no longer be paid.
    function cancelInvoice(bytes32 id) external onlyOwnerOrAgent {
        Invoice storage inv = invoices[id];
        if (inv.status != InvoiceStatus.Open) revert InvoiceNotOpen();
        inv.status = InvoiceStatus.Cancelled;
        emit InvoiceCancelled(id, msg.sender);
    }
}
