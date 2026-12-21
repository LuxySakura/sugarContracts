// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarGovernance} from "./SugarGovernance.sol";

/// @notice Accounts for one treasury currency. No investor funds or dividend
/// reserves are held here. Cash movements use unique approved accounting IDs.
contract SugarTreasury is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Purpose { Buyback, Development, Reserve, Insurance }
    IERC20 public immutable cash;
    ERC20Burnable public immutable sugar;
    SugarGovernance public immutable governance;
    address public immutable collector;
    mapping(bytes32 => bool) public processed;
    mapping(address => mapping(bytes32 => bytes32)) public sellerQuotes;
    uint256[4] public budget;
    uint256 public roundingReserve;
    uint256 public totalBurned;

    event Received(bytes32 indexed id, uint256 treasury, uint256 directBuyback, uint256 performanceBase);
    event Spent(bytes32 indexed id, Purpose indexed purpose, address indexed recipient, uint256 amount);
    event Repurchased(bytes32 indexed id, address indexed seller, uint256 cost, uint256 burned);
    event Quoted(bytes32 indexed id, address indexed seller, uint256 amount, uint256 cost, uint64 expires);
    event QuoteCancelled(bytes32 indexed id, address indexed seller);

    constructor(IERC20 currency, ERC20Burnable token, SugarGovernance authority, address fundingSource) {
        require(address(currency).code.length > 0 && address(token).code.length > 0
            && address(currency) != address(token) && authority.getMinDelay() != 0
            && fundingSource != address(0) && fundingSource != address(this), "Invalid treasury");
        cash = currency;
        sugar = token;
        governance = authority;
        collector = fundingSource;
    }

    modifier approved(bytes32 id) {
        require(msg.sender == address(governance), "Governance only");
        _record(id);
        _;
    }

    function _record(bytes32 id) private {
        require(id != 0 && !processed[id], "Invalid reference");
        processed[id] = true;
    }

    /// @dev amount is a treasury deposit or the realized performance BASE.
    /// For a fee, collect two equal 5% portions, never another 10% on the fee.
    function collect(bytes32 id, uint256 amount, bool performance) external nonReentrant {
        require(msg.sender == collector && amount > 0, "Invalid collection");
        _record(id);
        uint256 share = performance ? amount / 20 : amount;
        uint256 direct = performance ? share : 0;
        require(share != 0, "Below fee precision");
        uint256 beforeBalance = cash.balanceOf(address(this));
        cash.safeTransferFrom(msg.sender, address(this), share + direct);
        require(cash.balanceOf(address(this)) == beforeBalance + share + direct, "Incomplete deposit");
        uint256 available = share + roundingReserve;
        uint256 part = available / 10;
        roundingReserve = available % 10;
        budget[0] += part * 4 + direct;
        budget[1] += part * 3;
        budget[2] += part * 2;
        budget[3] += part;
        emit Received(id, share, direct, performance ? amount : 0);
    }

    function spend(bytes32 id, Purpose purpose, address recipient, uint256 amount)
        external nonReentrant approved(id)
    {
        require(purpose != Purpose.Buyback, "Buyback requires burn");
        _spend(id, purpose, recipient, amount);
    }

    /// @notice ERC-20 allowance alone is never an agreement on the purchase price.
    function quote(bytes32 id, uint256 amount, uint256 cost, uint64 expires) external {
        require(id != 0 && !processed[id] && amount > 0 && cost > 0 && expires > block.timestamp, "Invalid quote");
        sellerQuotes[msg.sender][id] = keccak256(abi.encode(amount, cost, expires));
        emit Quoted(id, msg.sender, amount, cost, expires);
    }

    function cancelQuote(bytes32 id) external {
        require(sellerQuotes[msg.sender][id] != 0, "Missing quote");
        delete sellerQuotes[msg.sender][id];
        emit QuoteCancelled(id, msg.sender);
    }

    /// @notice Execute an agreed spot purchase and burn in the same transaction.
    /// No standing allowance on treasury cash, arbitrary exchange call or price assumption.
    function buyAndBurn(bytes32 id, address seller, uint256 amount, uint256 cost, uint64 expires)
        external nonReentrant approved(id)
    {
        require(block.timestamp <= expires && amount > 0 && seller != address(this), "Invalid purchase");
        require(sellerQuotes[seller][id] == keccak256(abi.encode(amount, cost, expires)), "Missing seller consent");
        delete sellerQuotes[seller][id];
        uint256 beforeBalance = sugar.balanceOf(address(this));
        uint256 supply = sugar.totalSupply();
        IERC20(address(sugar)).safeTransferFrom(seller, address(this), amount);
        require(sugar.balanceOf(address(this)) == beforeBalance + amount, "Incomplete purchase");
        sugar.burn(amount);
        require(sugar.totalSupply() == supply - amount && sugar.balanceOf(address(this)) == beforeBalance, "Incomplete burn");
        totalBurned += amount;
        _spend(id, Purpose.Buyback, seller, cost);
        emit Repurchased(id, seller, cost, amount);
    }

    function _spend(bytes32 id, Purpose purpose, address recipient, uint256 amount) private {
        require(amount > 0 && amount <= budget[uint256(purpose)]
            && recipient != address(0) && recipient != address(this), "Invalid spend");
        budget[uint256(purpose)] -= amount;
        uint256 beforeBalance = cash.balanceOf(recipient);
        uint256 beforeCash = cash.balanceOf(address(this));
        cash.safeTransfer(recipient, amount);
        require(cash.balanceOf(recipient) == beforeBalance + amount
            && cash.balanceOf(address(this)) == beforeCash - amount, "Incomplete payment");
        emit Spent(id, purpose, recipient, amount);
    }
}
