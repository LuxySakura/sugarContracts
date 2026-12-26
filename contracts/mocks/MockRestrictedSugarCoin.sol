// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Pausable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";

/// @dev Reproduces the legacy mainnet token's transfer restriction for integration tests.
contract MockRestrictedSugarCoin is ERC20, ERC20Burnable, ERC20Pausable, AccessControl {
    bytes32 public constant TRANSFER_ROLE = keccak256("TRANSFER_ROLE");
    bool public tradingEnabled;

    constructor(address admin) ERC20("SugarCoin", "SUGAR") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(TRANSFER_ROLE, admin);
        _mint(admin, 1_000_000_000 ether);
    }

    function enableTrading() external onlyRole(DEFAULT_ADMIN_ROLE) {
        tradingEnabled = true;
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function _update(address from, address to, uint256 amount)
        internal override(ERC20, ERC20Pausable)
    {
        if (!tradingEnabled && from != address(0) && to != address(0)) {
            require(
                hasRole(TRANSFER_ROLE, from) || hasRole(TRANSFER_ROLE, to),
                "Trading is currently disabled"
            );
        }
        super._update(from, to, amount);
    }
}
