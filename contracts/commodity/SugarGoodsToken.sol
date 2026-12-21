// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract SugarGoodsToken is ERC20 {
    address private immutable initializer;
    address public controller;
    uint256 public immutable kilogramsPerUnit;
    string public grade;
    event ControllerBound(address indexed controller);

    constructor(string memory name_, string memory symbol_, address initializer_, uint256 kilograms_, string memory grade_)
        ERC20(name_, symbol_)
    {
        require(kilograms_ != 0 && bytes(grade_).length != 0, "Invalid series");
        initializer = initializer_;
        kilogramsPerUnit = kilograms_;
        grade = grade_;
    }

    function decimals() public pure override returns (uint8) { return 0; }

    function bindController(address controller_) external {
        require(msg.sender == initializer && controller == address(0) && controller_.code.length != 0, "Cannot bind");
        controller = controller_;
        emit ControllerBound(controller_);
    }

    function issue(address to, uint256 amount) external {
        require(msg.sender == controller, "Only controller");
        _mint(to, amount);
    }

    function retire(uint256 amount) external {
        require(msg.sender == controller, "Only controller");
        _burn(controller, amount);
    }

    function _update(address from, address to, uint256 amount) internal override {
        require(controller == address(0) || to != controller || msg.sender == controller, "Use pickup request");
        super._update(from, to, amount);
    }
}
