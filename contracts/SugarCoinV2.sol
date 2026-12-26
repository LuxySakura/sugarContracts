// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Pausable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";

/// @notice One-time replacement issue: 200m migration reserve plus the configured fifth round.
contract SugarCoinV2 is ERC20, ERC20Pausable, Ownable {
    uint256 public constant MIGRATION_RESERVE = 200_000_000 ether;
    uint256 public immutable INITIAL_SUPPLY;
    bool public tradingEnabled;
    mapping(address => bool) public transferAgents;

    event TransferAgentSet(address indexed agent, bool enabled);
    event TradingEnabled();

    constructor(string memory tokenName, string memory tokenSymbol, address admin, uint256 fifthRoundCap)
        ERC20(tokenName, tokenSymbol) Ownable(admin)
    {
        require(bytes(tokenName).length > 0 && bytes(tokenSymbol).length > 0, "Invalid metadata");
        require(fifthRoundCap > 0, "Invalid fifth round cap");
        INITIAL_SUPPLY = MIGRATION_RESERVE + fifthRoundCap;
        _mint(admin, INITIAL_SUPPLY);
    }

    function setTransferAgent(address agent, bool enabled) external onlyOwner {
        require(agent != address(0), "Invalid agent");
        transferAgents[agent] = enabled;
        emit TransferAgentSet(agent, enabled);
    }

    function enableTrading() external onlyOwner {
        tradingEnabled = true;
        emit TradingEnabled();
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    function _update(address from, address to, uint256 amount)
        internal override(ERC20, ERC20Pausable)
    {
        if (!tradingEnabled && from != address(0) && to != address(0)) {
            require(from == owner() || to == owner() || transferAgents[from] || transferAgents[to],
                "Trading is currently disabled");
        }
        super._update(from, to, amount);
    }
}
