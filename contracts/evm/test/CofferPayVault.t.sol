// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CofferPayVault} from "../src/CofferPayVault.sol";
import {CofferVaultFactory} from "../src/CofferVaultFactory.sol";

contract USDC is ERC20("USD Coin", "USDC") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// A token whose transfer returns nothing (USDT-style); a plain `IERC20.transfer` call would revert on decoding.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

contract CofferPayVaultTest is Test {
    uint96 constant PER_BILL = 100e6;
    uint96 constant WEEK = 250e6;
    bytes32 constant ORG = keccak256("org-1");

    CofferVaultFactory factory;
    USDC usdc;
    CofferPayVault vault;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address supplier = makeAddr("supplier");
    address stranger = makeAddr("stranger");

    function setUp() public {
        factory = new CofferVaultFactory();
        usdc = new USDC();
        address[] memory payees = new address[](1);
        payees[0] = supplier;
        vm.prank(owner);
        vault = factory.create(IERC20(address(usdc)), ORG, agent, PER_BILL, WEEK, payees);
        usdc.mint(address(vault), 1_000e6);
    }

    function _book(bytes32 id, address payee, uint96 amount) internal {
        vm.prank(agent);
        vault.book(id, payee, amount, keccak256(abi.encode(id)));
    }

    // ---- happy path

    function test_factoryRegistersVaultAndCallerIsOwner() public view {
        assertTrue(factory.isVault(address(vault)));
        assertEq(vault.owner(), owner);
        assertEq(vault.orgCommitment(), ORG);
    }

    function test_agentAutopaysApprovedSupplierWithinCaps() public {
        _book("b1", supplier, 40e6);
        vm.prank(agent);
        vault.autopay("b1");
        assertEq(usdc.balanceOf(supplier), 40e6);
        assertEq(vault.spent(), 40e6);
    }

    // ---- losses the agent must not be able to cause

    function test_agentCannotPayUnapprovedPayee_stopsRedirectedFunds() public {
        _book("b1", stranger, 10e6);
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.PayeeNotAllowed.selector);
        vault.autopay("b1");
    }

    function test_agentCannotExceedPerBillCap() public {
        _book("b1", supplier, PER_BILL + 1);
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.OverPerBillCap.selector);
        vault.autopay("b1");
    }

    function test_agentCannotExceedWeekCap_evenWithSmallBills() public {
        for (uint256 i = 0; i < 3; i++) {
            bytes32 id = bytes32(i + 1);
            _book(id, supplier, 90e6);
            if (i < 2) {
                vm.prank(agent);
                vault.autopay(id);
            }
        }
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.OverWeekCap.selector);
        vault.autopay(bytes32(uint256(3)));
    }

    function test_weekCapResetsAfterSevenDays() public {
        _book("b1", supplier, 90e6);
        _book("b2", supplier, 90e6);
        _book("b3", supplier, 90e6);
        vm.startPrank(agent);
        vault.autopay("b1");
        vault.autopay("b2");
        vm.warp(block.timestamp + 7 days);
        vault.autopay("b3");
        vm.stopPrank();
        assertEq(vault.spent(), 90e6);
    }

    function test_billCannotBePaidTwice_noDoublePayAfterTimeout() public {
        _book("b1", supplier, 10e6);
        vm.startPrank(agent);
        vault.autopay("b1");
        vm.expectRevert(CofferPayVault.NotBooked.selector);
        vault.autopay("b1");
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(CofferPayVault.NotBooked.selector);
        vault.approve("b1");
    }

    function test_bookedBillCannotBeRebookedWithNewPayee_stopsInvoiceSwap() public {
        _book("b1", supplier, 10e6);
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.BillExists.selector);
        vault.book("b1", stranger, 10e6, bytes32(0));
        (address payee,,,) = vault.bills("b1");
        assertEq(payee, supplier);
    }

    function test_cancelledBillCannotBePaid() public {
        _book("b1", supplier, 10e6);
        vm.prank(owner);
        vault.cancel("b1");
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.NotBooked.selector);
        vault.autopay("b1");
    }

    function test_agentCannotWithdrawOrChangeRules() public {
        vm.startPrank(agent);
        vm.expectRevert(CofferPayVault.NotOwner.selector);
        vault.withdraw(agent, 1);
        vm.expectRevert(CofferPayVault.NotOwner.selector);
        vault.setPayee(agent, true);
        vm.expectRevert(CofferPayVault.NotOwner.selector);
        vault.setLimits(type(uint96).max, type(uint96).max);
        vm.expectRevert(CofferPayVault.NotOwner.selector);
        vault.setAgent(stranger);
        vm.expectRevert(CofferPayVault.NotOwner.selector);
        vault.approve("x");
        vm.stopPrank();
    }

    function test_strangerCannotBookPayOrCancel() public {
        _book("b1", supplier, 10e6);
        vm.startPrank(stranger);
        vm.expectRevert(CofferPayVault.NotAgent.selector);
        vault.book("b2", stranger, 1, bytes32(0));
        vm.expectRevert(CofferPayVault.NotAgent.selector);
        vault.autopay("b1");
        vm.expectRevert(CofferPayVault.NotOwnerOrAgent.selector);
        vault.cancel("b1");
        vm.stopPrank();
    }

    function test_ownerPauseStopsAgentImmediately() public {
        _book("b1", supplier, 10e6);
        vm.prank(owner);
        vault.setAgent(address(0));
        vm.prank(agent);
        vm.expectRevert(CofferPayVault.NotAgent.selector);
        vault.autopay("b1");
    }

    // ---- the owner's authority

    function test_ownerApprovesProposedBillOutsideCaps() public {
        _book("big", stranger, 500e6);
        vm.prank(agent);
        vault.propose("big", "over per-bill cap; payee not approved");
        vm.prank(owner);
        vault.approve("big");
        assertEq(usdc.balanceOf(stranger), 500e6);
        assertEq(vault.spent(), 0, "owner payments do not consume the agent's weekly budget");
    }

    function test_onlyOwnerWithdraws() public {
        vm.prank(owner);
        vault.withdraw(owner, 1_000e6);
        assertEq(usdc.balanceOf(owner), 1_000e6);
    }

    function test_nonStandardTokenStillPays() public {
        NoReturnToken t = new NoReturnToken();
        address[] memory payees = new address[](1);
        payees[0] = supplier;
        vm.prank(owner);
        CofferPayVault v = factory.create(IERC20(address(t)), ORG, agent, PER_BILL, WEEK, payees);
        t.mint(address(v), 10e6);
        vm.startPrank(agent);
        v.book("b1", supplier, 10e6, bytes32(0));
        v.autopay("b1");
        vm.stopPrank();
        assertEq(t.balanceOf(supplier), 10e6);
    }

    // ---- invariant: whatever bills the agent books, it never autopays more than weekCap in one window

    function testFuzz_agentNeverExceedsWeekCap(uint96[8] memory amounts) public {
        uint256 paid;
        for (uint256 i = 0; i < amounts.length; i++) {
            uint96 amount = uint96(bound(amounts[i], 1, PER_BILL));
            bytes32 id = bytes32(i + 1);
            _book(id, supplier, amount);
            vm.prank(agent);
            try vault.autopay(id) {
                paid += amount;
            } catch {}
        }
        assertLe(paid, WEEK);
        assertEq(usdc.balanceOf(supplier), paid);
    }
}
