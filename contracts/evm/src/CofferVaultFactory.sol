// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CofferPayVault} from "./CofferPayVault.sol";

/// @title CofferVaultFactory: one CofferPayVault per business; the caller becomes its owner.
/// @notice Coffer's backend trusts a vault only if `isVault` on its configured factory says so.
contract CofferVaultFactory {
    mapping(address => bool) public isVault;

    event VaultCreated(bytes32 indexed orgCommitment, address indexed vault, address indexed owner, address token);

    function create(
        IERC20 token,
        bytes32 orgCommitment,
        address agent,
        uint96 perBillCap,
        uint96 weekCap,
        address[] calldata payees
    ) external returns (CofferPayVault vault) {
        vault = new CofferPayVault(token, msg.sender, orgCommitment, agent, perBillCap, weekCap, payees);
        isVault[address(vault)] = true;
        emit VaultCreated(orgCommitment, address(vault), msg.sender, address(token));
    }
}
