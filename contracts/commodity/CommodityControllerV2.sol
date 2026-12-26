// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SugarPriceOracle} from "../SugarPriceOracle.sol";
import {SugarGoodsToken} from "./SugarGoodsToken.sol";
import {CommoditySupplyPool} from "./CommoditySupplyPool.sol";
import {CommodityFulfillment} from "./CommodityController.sol";

/// @notice The shared oracle publishes the final 18-decimal USD price per tonne.
/// Payment is in the selected asset. Agreed pickup refunds always use USDC (payment).
contract CommodityControllerV2 is CommodityFulfillment {
    SugarPriceOracle public immutable oracle;
    IERC20Metadata public immutable usdt;
    mapping(address => bool) public paymentPaused; // address(0) means ETH

    event PaymentPaused(address indexed asset, bool paused);
    event Purchased(address indexed buyer, address indexed asset, uint256 indexed supplyVersion,
        uint256 units, uint256 paid, uint256 usd18, uint256 pricePerTon, uint256 nativeUsd, bytes32 terms);

    constructor(address admin, CommoditySupplyPool pool_, SugarGoodsToken goods_, IERC20Metadata usdc_,
        IERC20Metadata usdt_, SugarPriceOracle oracle_, address treasury_, bytes32 terms_,
        uint256 saleStep_, uint64 reviewWindow_)
        CommodityFulfillment(admin, pool_, goods_, usdc_, treasury_, terms_, saleStep_, reviewWindow_)
    {
        require(address(usdt_) != address(usdc_) && usdc_.decimals() == 6 && usdt_.decimals() == 6,
            "Invalid stablecoins");
        require(oracle_.TARGET_DECIMALS() == 18, "Invalid oracle scale");
        usdt = usdt_;
        oracle = oracle_;
    }

    function setPaymentPaused(address asset, bool paused) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_supported(asset), "Unsupported payment");
        paymentPaused[asset] = paused;
        emit PaymentPaused(asset, paused);
    }

    function _supported(address asset) private view returns (bool) {
        return asset == address(0) || asset == address(payment) || asset == address(usdt);
    }

    function availableUnits() external view returns (uint256) {
        try oracle.getLatestSugarUsdPricePerTon() returns (uint256 price) {
            return price > 0 ? capacityUnits() : 0;
        } catch { return 0; }
    }

    /// @dev Price the entire lot before rounding up to the smallest payment unit.
    /// ETH/USD is queried only on the native path. Supply is checked at reservation.
    function previewPurchase(uint256 units, address asset) public view
        returns (uint256 pricePerTon, uint256 usd18, uint256 cost, uint256 nativeUsd)
    {
        require(_supported(asset) && !paymentPaused[asset], "Payment unavailable");
        require(units > 0 && units % saleStep == 0, "Invalid step");
        pricePerTon = oracle.getLatestSugarUsdPricePerTon();
        uint256 kg = units * pool.kilogramsPerUnit(address(this));
        require(kg > 0 && pricePerTon > 0, "Invalid series or price");
        usd18 = Math.mulDiv(kg, pricePerTon, 1000, Math.Rounding.Ceil);
        if (asset == address(0)) {
            nativeUsd = oracle.getLatestNativeUsdPrice();
            require(nativeUsd > 0, "Invalid ETH rate");
            cost = Math.mulDiv(usd18, 1 ether, nativeUsd, Math.Rounding.Ceil);
        } else {
            cost = Math.ceilDiv(usd18, 1e12);
        }
    }

    function buyWithUSDC(uint256 units, uint256 expectedPrice, uint256 supplyVersion, uint256 maxCost, uint256 deadline)
        external nonReentrant
    {
        _buy(address(payment), units, expectedPrice, supplyVersion, maxCost, deadline);
    }

    function buyWithUSDT(uint256 units, uint256 expectedPrice, uint256 supplyVersion, uint256 maxCost, uint256 deadline)
        external nonReentrant
    {
        _buy(address(usdt), units, expectedPrice, supplyVersion, maxCost, deadline);
    }

    /// @notice msg.value is the maximum spend. Return any excess to the payer.
    function buyWithETH(uint256 units, uint256 expectedPrice, uint256 supplyVersion, uint256 deadline)
        external payable nonReentrant
    {
        _buy(address(0), units, expectedPrice, supplyVersion, msg.value, deadline);
    }

    function _buy(address asset, uint256 units, uint256 expectedPrice, uint256 supplyVersion, uint256 maxCost,
        uint256 deadline) private
    {
        require(block.timestamp <= deadline, "Purchase expired");
        (uint256 price, uint256 usd18, uint256 cost, uint256 rate) = previewPurchase(units, asset);
        require(price == expectedPrice, "Price changed");
        require(cost <= maxCost, "Cost exceeds limit");
        _reserve(units, supplyVersion, 0);
        if (asset == address(0)) {
            require(msg.sender != treasury, "Self payment");
            _sendETH(treasury, cost);
            if (msg.value > cost) _sendETH(msg.sender, msg.value - cost);
        } else {
            _pay(IERC20Metadata(asset), msg.sender, treasury, cost);
        }
        goods.issue(msg.sender, units);
        emit Purchased(msg.sender, asset, supplyVersion, units, cost, usd18, price, rate, terms);
    }

    function _sendETH(address recipient, uint256 amount) private {
        (bool ok,) = payable(recipient).call{value: amount}("");
        require(ok, "ETH transfer failed");
    }
}
