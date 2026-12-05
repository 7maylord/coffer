// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {CofferVaultFactory} from "../src/CofferVaultFactory.sol";

/// Deploys the factory only. Vaults are created by each business owner's own wallet.
/// Run against Celo Sepolia only after explicit approval:
///   forge script script/Deploy.s.sol --rpc-url $CELO_RPC_URL --account <keystore> --broadcast
contract Deploy is Script {
    function run() external returns (CofferVaultFactory factory) {
        vm.startBroadcast();
        factory = new CofferVaultFactory();
        vm.stopBroadcast();
        console.log("CofferVaultFactory", address(factory));
    }
}
