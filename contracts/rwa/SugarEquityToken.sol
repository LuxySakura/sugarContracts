// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract SugarEquityToken is ERC20 {
    constructor(string memory name_, string memory symbol_, address reserve, uint256 supply) ERC20(name_, symbol_) {
        require(supply != 0, "Zero supply");
        _mint(reserve, supply);
    }
}
