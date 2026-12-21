// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Wallet-visible proof of outstanding SUGAR rights; only its escrow can issue or redeem it.
contract SugarPresaleReceipt is ERC20 {
    address public immutable issuer;

    constructor(address issuer_) ERC20("Sugar Presale Receipt", "pSUGAR") {
        require(issuer_ != address(0), "Invalid issuer");
        issuer = issuer_;
    }

    modifier onlyIssuer() {
        require(msg.sender == issuer, "Only escrow");
        _;
    }

    function mint(address beneficiary, uint256 amount) external onlyIssuer { _mint(beneficiary, amount); }
    function burn(address beneficiary, uint256 amount) external onlyIssuer { _burn(beneficiary, amount); }

    function approve(address, uint256) public pure override returns (bool) {
        revert("Receipt approvals disabled");
    }

    function _update(address from, address to, uint256 amount) internal override {
        require(from == address(0) || to == address(0), "Receipt is not transferable");
        super._update(from, to, amount);
    }
}
