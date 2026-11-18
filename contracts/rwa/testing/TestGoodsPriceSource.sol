// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

contract TestGoodsPriceSource is AccessControl {
    bytes32 public constant PUBLISHER_ROLE = keccak256("PUBLISHER_ROLE");

    struct Quote {
        uint64 version;
        uint64 publishedAt;
        uint64 expires;
        uint256 pricePerUnit;
        uint256 feePerUnit;
    }

    Quote public quote;
    event QuotePublished(uint64 indexed version, uint64 publishedAt, uint64 expires, uint256 pricePerUnit, uint256 feePerUnit);

    constructor(address admin, address publisher) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PUBLISHER_ROLE, publisher);
    }

    function publishQuote(uint64 version, uint64 expires, uint256 pricePerUnit, uint256 feePerUnit)
        external onlyRole(PUBLISHER_ROLE)
    {
        require(version > quote.version && expires > block.timestamp && pricePerUnit != 0, "Invalid quote");
        uint64 publishedAt = uint64(block.timestamp);
        quote = Quote(version, publishedAt, expires, pricePerUnit, feePerUnit);
        emit QuotePublished(version, publishedAt, expires, pricePerUnit, feePerUnit);
    }
}
