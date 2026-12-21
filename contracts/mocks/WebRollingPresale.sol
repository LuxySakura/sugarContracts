// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarPresale} from "../issuance/SugarPresale.sol";
import {SugarFixedSupply} from "../issuance/SugarFixedSupply.sol";
import {SugarPresaleReceipt} from "../SugarPresaleReceipt.sol";
import {RehearsalOnly} from "./SweetRehearsal.sol";

/// @notice Test-only continuation of the web sale. Existing receipts stay in
/// their original vault. Each new purchase escrows already-issued treasury
/// SUGAR and starts its own clock. No unbounded loops on the claim path.
contract WebRollingPresale is RehearsalOnly, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Purchase { uint256 amount; uint256 claimed; uint256 starts; }

    uint8 public constant currentRoundIndex = 5;
    uint256 public constant CLIFF_SECONDS = 2 minutes;
    uint256 public constant RELEASE_SECONDS = 8 minutes;
    SugarPresale public immutable previousSale;
    SugarFixedSupply public immutable saleToken;
    SugarPresaleReceipt public immutable receiptToken;
    IERC20 public immutable usdc;
    IERC20 public immutable usdt;
    address public immutable treasury;
    bool public enabled = true;
    uint256 public totalAllocated;
    uint256 public totalClaimed;
    mapping(address => Purchase[]) public purchases;
    mapping(address => uint256) public allocations;
    mapping(address => uint256) public claimedAmounts;

    event Enabled(bool enabled);
    event Purchased(address indexed buyer, uint256 indexed id, uint256 amount, uint256 starts, address asset, uint256 paid);
    event Claimed(address indexed buyer, uint256 indexed id, uint256 amount);

    constructor(SugarPresale prior) Ownable(prior.owner()) {
        previousSale = prior;
        SugarFixedSupply token = SugarFixedSupply(address(prior.saleToken()));
        require(token.presaleVault() == address(prior.vesting()) && prior.vesting().presale() == address(prior),
            "Unbound sale");
        saleToken = token;
        treasury = token.allocationWallets(1);
        usdc = prior.usdc();
        usdt = prior.usdt();
        receiptToken = new SugarPresaleReceipt(address(this));
    }

    function setEnabled(bool value) external onlyOwner {
        enabled = value;
        emit Enabled(value);
    }

    function available() public view returns (uint256) {
        if (!enabled || saleToken.tgeTimestamp() == 0 || previousSale.saleClosedAt() == 0) return 0;
        (, uint256 sold, uint256 cap,) = previousSale.rounds(5);
        return Math.min(cap - sold - totalAllocated, Math.min(saleToken.allowance(treasury, address(this)),
            saleToken.balanceOf(treasury)));
    }

    function isRoundOpen() public view returns (bool) { return available() > 0; }

    function rounds(uint8 index) external view returns (uint256 price, uint256 sold, uint256 cap, bool active) {
        (price, sold, cap,) = previousSale.rounds(index);
        if (index == 5) {
            sold += totalAllocated;
            active = isRoundOpen();
        }
    }

    function priceFeed() external view returns (address) { return address(previousSale.priceFeed()); }
    function getLatestETHPrice() public view returns (uint256) { return previousSale.getLatestETHPrice(); }
    function buyWithUSDC(uint256 paid) external nonReentrant { _buyStable(usdc, paid); }
    function buyWithUSDT(uint256 paid) external nonReentrant { _buyStable(usdt, paid); }

    function _buyStable(IERC20 asset, uint256 paid) private {
        uint256 amount = Math.mulDiv(paid, 1e30, previousSale.ROUND_FIVE_PRICE());
        _allocate(amount, address(asset), paid);
        uint256 beforePayment = asset.balanceOf(treasury);
        asset.safeTransferFrom(msg.sender, treasury, paid);
        require(asset.balanceOf(treasury) == beforePayment + paid, "Inexact payment");
    }

    function buyWithETH() external payable nonReentrant {
        _allocate(Math.mulDiv(msg.value, getLatestETHPrice(), previousSale.ROUND_FIVE_PRICE()), address(0), msg.value);
        (bool ok,) = payable(treasury).call{value: msg.value}("");
        require(ok, "Payment failed");
    }

    function _allocate(uint256 amount, address asset, uint256 paid) private {
        require(amount > 0 && amount <= available() && msg.sender != treasury, "Purchase unavailable");
        uint256 beforeBalance = saleToken.balanceOf(address(this));
        IERC20(address(saleToken)).safeTransferFrom(treasury, address(this), amount);
        require(saleToken.balanceOf(address(this)) == beforeBalance + amount, "Incomplete backing");
        uint256 id = purchases[msg.sender].length;
        purchases[msg.sender].push(Purchase(amount, 0, block.timestamp));
        allocations[msg.sender] += amount;
        totalAllocated += amount;
        receiptToken.mint(msg.sender, amount);
        emit Purchased(msg.sender, id, amount, block.timestamp, asset, paid);
    }

    function purchaseCount(address buyer) external view returns (uint256) { return purchases[buyer].length; }

    function claimable(address buyer, uint256 id) public view returns (uint256) {
        Purchase storage p = purchases[buyer][id];
        uint256 cliff = p.starts + CLIFF_SECONDS;
        if (block.timestamp <= cliff) return 0;
        uint256 elapsed = Math.min(block.timestamp - cliff, RELEASE_SECONDS);
        return Math.mulDiv(p.amount, elapsed, RELEASE_SECONDS) - p.claimed;
    }

    function claim(uint256 id) external nonReentrant {
        uint256 due = claimable(msg.sender, id);
        require(due != 0, "Nothing due");
        purchases[msg.sender][id].claimed += due;
        claimedAmounts[msg.sender] += due;
        totalClaimed += due;
        receiptToken.burn(msg.sender, due);
        IERC20(address(saleToken)).safeTransfer(msg.sender, due);
        emit Claimed(msg.sender, id, due);
    }
}
