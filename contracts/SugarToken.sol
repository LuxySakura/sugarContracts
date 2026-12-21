// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISugarPriceOracle {
    function getLatestPrice() external view returns (uint256);
    function getLatestSugarUsdPricePerTon() external view returns (uint256);
}

contract SugarToken is ERC20, ERC20Burnable, AccessControl {
    using SafeERC20 for IERC20;

    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant CAPACITY_MANAGER_ROLE = keccak256("CAPACITY_MANAGER_ROLE");
    bytes32 public constant FINANCIAL_ROLE = keccak256("FINANCIAL_ROLE");

    uint256 public maxMintableCapacity;

    ISugarPriceOracle public sugarOracle;
    IERC20Metadata public usdc;
    IERC20Metadata public usdt;
    uint256 public tokensPerTon;

    event SugarRedeemed(address indexed redeemer, uint256 amount, string deliveryOrderId);
    event CapacityUpdated(uint256 oldCapacity, uint256 newCapacity);
    event TokensPurchased(address indexed buyer, uint256 amount, uint256 totalCost, address paymentAsset); // 购买事件
    event OracleUpdated(address oldOracle, address newOracle);
    event UsdcUpdated(address oldUsdc, address newUsdc);
    event UsdtUpdated(address oldUsdt, address newUsdt);
    event ExchangeRateUpdated(uint256 oldRate, uint256 newRate);

    constructor(
        address defaultAdmin,
        address _oracleAddress,
        address _usdcAddress,
        address _usdtAddress,
        uint256 _tokensPerTon
    ) ERC20("Sugar Token", "SGRT") {
        require(defaultAdmin != address(0), "SugarToken: Invalid admin");
        require(_oracleAddress != address(0), "SugarToken: Invalid oracle address");
        require(_usdcAddress != address(0), "SugarToken: Invalid USDC address");
        require(_usdtAddress != address(0), "SugarToken: Invalid USDT address");
        require(_tokensPerTon > 0, "SugarToken: Tokens per ton must be > 0");

        _grantRole(DEFAULT_ADMIN_ROLE, defaultAdmin);
        _grantRole(MINTER_ROLE, defaultAdmin);
        _grantRole(CAPACITY_MANAGER_ROLE, defaultAdmin);
        _grantRole(FINANCIAL_ROLE, defaultAdmin);

        sugarOracle = ISugarPriceOracle(_oracleAddress);
        usdc = IERC20Metadata(_usdcAddress);
        usdt = IERC20Metadata(_usdtAddress);
        tokensPerTon = _tokensPerTon;
    }

    function updateCapacity(uint256 newCapacity) external onlyRole(CAPACITY_MANAGER_ROLE) {
        require(newCapacity >= totalSupply(), "SugarToken: Capacity below total supply");
        uint256 oldCapacity = maxMintableCapacity;
        maxMintableCapacity = newCapacity;
        emit CapacityUpdated(oldCapacity, newCapacity);
    }

    function setOracle(address _oracleAddress) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_oracleAddress != address(0), "SugarToken: Invalid oracle address");
        address oldOracle = address(sugarOracle);
        sugarOracle = ISugarPriceOracle(_oracleAddress);
        emit OracleUpdated(oldOracle, _oracleAddress);
    }

    function setUsdc(address _usdcAddress) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_usdcAddress != address(0), "SugarToken: Invalid USDC address");
        address oldUsdc = address(usdc);
        usdc = IERC20Metadata(_usdcAddress);
        emit UsdcUpdated(oldUsdc, _usdcAddress);
    }

    function setUsdt(address _usdtAddress) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_usdtAddress != address(0), "SugarToken: Invalid USDT address");
        address oldUsdt = address(usdt);
        usdt = IERC20Metadata(_usdtAddress);
        emit UsdtUpdated(oldUsdt, _usdtAddress);
    }

    function setTokensPerTon(uint256 _tokensPerTon) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(_tokensPerTon > 0, "SugarToken: Tokens per ton must be > 0");
        uint256 oldRate = tokensPerTon;
        tokensPerTon = _tokensPerTon;
        emit ExchangeRateUpdated(oldRate, _tokensPerTon);
    }

    function buyTokens(uint256 amount) external payable {
        buyTokensWithETH(amount);
    }

    function buyTokensWithETH(uint256 amount) public payable {
        require(amount > 0, "SugarToken: Buy amount must be > 0");
        _validateCapacity(amount);

        uint256 pricePerTon = sugarOracle.getLatestPrice();
        require(pricePerTon > 0, "SugarToken: Invalid oracle price");

        uint256 totalCost = _calculateCost(amount, pricePerTon);

        require(msg.value >= totalCost, "SugarToken: Insufficient funds sent");

        _mint(msg.sender, amount);
        emit TokensPurchased(msg.sender, amount, totalCost, address(0));

        uint256 excess = msg.value - totalCost;
        if (excess > 0) {
            (bool success, ) = payable(msg.sender).call{value: excess}("");
            require(success, "SugarToken: Refund failed");
        }
    }

    function buyTokensWithUSDC(uint256 amount) external {
        _buyTokensWithStablecoin(amount, usdc);
    }

    function buyTokensWithUSDT(uint256 amount) external {
        _buyTokensWithStablecoin(amount, usdt);
    }

    function _buyTokensWithStablecoin(uint256 amount, IERC20Metadata paymentToken) internal {
        require(amount > 0, "SugarToken: Buy amount must be > 0");
        _validateCapacity(amount);

        uint256 sugarUsdPricePerTon = sugarOracle.getLatestSugarUsdPricePerTon();
        require(sugarUsdPricePerTon > 0, "SugarToken: Invalid oracle price");

        uint256 totalUsdCost18 = _calculateCost(amount, sugarUsdPricePerTon);
        uint256 totalStablecoinCost = _scaleFrom18(totalUsdCost18, paymentToken.decimals());

        IERC20(address(paymentToken)).safeTransferFrom(msg.sender, address(this), totalStablecoinCost);

        _mint(msg.sender, amount);
        emit TokensPurchased(msg.sender, amount, totalStablecoinCost, address(paymentToken));
    }

    function withdrawFunds(address payable to) external onlyRole(FINANCIAL_ROLE) {
        uint256 balance = address(this).balance;
        _withdrawFunds(to, balance);
    }

    function withdrawFundsAmount(address payable to, uint256 amount) external onlyRole(FINANCIAL_ROLE) {
        _withdrawFunds(to, amount);
    }

    function withdrawERC20(address token, address to) external onlyRole(FINANCIAL_ROLE) {
        require(token != address(0), "SugarToken: Invalid token address");
        uint256 balance = IERC20(token).balanceOf(address(this));
        _withdrawERC20(token, to, balance);
    }

    function withdrawERC20Amount(address token, address to, uint256 amount) external onlyRole(FINANCIAL_ROLE) {
        _withdrawERC20(token, to, amount);
    }

    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        require(totalSupply() + amount <= maxMintableCapacity, "SugarToken: Exceeds physical collateral capacity limit");
        _mint(to, amount);
    }

    function redeemPhysicalSugar(uint256 amount, string calldata deliveryOrderId) external {
        require(amount > 0, "SugarToken: Redeem amount must be greater than zero");
        _burn(msg.sender, amount);
        emit SugarRedeemed(msg.sender, amount, deliveryOrderId);
    }

    function _validateCapacity(uint256 amount) internal view {
        require(totalSupply() + amount <= maxMintableCapacity, "SugarToken: Exceeds physical capacity");
    }

    function _withdrawFunds(address payable to, uint256 amount) internal {
        require(to != address(0), "SugarToken: Invalid withdraw recipient");
        require(amount > 0, "SugarToken: No funds to withdraw");
        require(address(this).balance >= amount, "SugarToken: Insufficient funds");

        (bool success, ) = to.call{value: amount}("");
        require(success, "SugarToken: Withdraw failed");
    }

    function _withdrawERC20(address token, address to, uint256 amount) internal {
        require(token != address(0), "SugarToken: Invalid token address");
        require(to != address(0), "SugarToken: Invalid withdraw recipient");
        require(amount > 0, "SugarToken: No token funds to withdraw");
        require(IERC20(token).balanceOf(address(this)) >= amount, "SugarToken: Insufficient token funds");

        IERC20(token).safeTransfer(to, amount);
    }

    function _calculateCost(uint256 amount, uint256 pricePerTon) internal view returns (uint256) {
        return (amount * pricePerTon) / (tokensPerTon * 10 ** decimals());
    }

    function _scaleFrom18(uint256 amount18, uint8 targetDecimals) internal pure returns (uint256) {
        if (targetDecimals == 18) {
            return amount18;
        }

        if (targetDecimals < 18) {
            uint256 divisor = 10 ** (18 - targetDecimals);
            return (amount18 + divisor - 1) / divisor;
        }

        return amount18 * (10 ** (targetDecimals - 18));
    }
}
