// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";
import {IPresaleVesting} from "./interfaces/IPresaleVesting.sol";

/// @notice Independent round-five sale with fixed historical statistics and unified vesting.
contract PresaleV2 is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant MAX_ROUNDS = 5;
    uint256 public constant ROUND_CAP = 50_000_000 ether;
    uint256 public immutable TOTAL_CAP;
    uint256 public immutable FIFTH_CAP;
    uint256 public constant ROUND_FIVE_PRICE = 0.75 ether;

    IERC20 public immutable saleToken;
    IERC20 public immutable usdt;
    IERC20 public immutable usdc;
    AggregatorV3Interface public immutable priceFeed;
    IPresaleVesting public vesting;
    address public immutable previousPresale;
    uint256 public immutable legacyTokensSold;
    uint256 public immutable legacySnapshotChainId;
    uint256 public immutable legacySnapshotBlock;
    uint256 public immutable maxEthPriceAge;
    uint256 private immutable ethPriceScale;

    // Preserve the original rounds(uint8) return shape for existing integrations.
    struct RoundInfo {
        uint256 price;
        uint256 totalSold;
        uint256 cap;
        bool isActive;
    }

    struct RoundConfig {
        uint256 price;
        uint256 startTime;
        uint256 endTime;
    }

    struct RoundWindow {
        uint256 startTime;
        uint256 endTime;
    }

    // Supplied from archival reads at one fixed block; no calls to the old presale.
    struct LegacySnapshot {
        address source;
        uint256 chainId;
        uint256 blockNumber;
        uint256[4] soldByRound;
    }

    mapping(uint8 => RoundInfo) public rounds;
    mapping(uint8 => RoundWindow) public roundWindows;
    mapping(address => uint256) public purchasedTokens;
    uint8 public currentRoundIndex;
    uint256 public totalTokensSold;

    event TokensPurchased(address indexed buyer, uint256 amount, uint256 cost, string currency);
    event RoundStarted(uint8 roundIndex, uint256 price);
    event RoundPaused(uint8 roundIndex);
    event FundsWithdrawn(address indexed owner, uint256 amount);
    event LegacySalesImported(address indexed previousPresale, uint256 totalSold);
    event VestingBound(address indexed vesting);

    constructor(
        address token,
        address usdt_,
        address usdc_,
        address feed,
        address vesting_,
        LegacySnapshot memory snapshot,
        address admin,
        uint256 maxPriceAge,
        RoundConfig[5] memory configs,
        uint256 fifthRoundCap
    ) Ownable(admin) {
        require(token != usdt_ && token != usdc_ && usdt_ != usdc_, "Duplicate tokens");
        require(IERC20Metadata(token).decimals() == 18, "SUGAR must use 18 decimals");
        require(
            IERC20Metadata(usdt_).decimals() == 6 && IERC20Metadata(usdc_).decimals() == 6,
            "Stablecoins must use 6 decimals"
        );
        require(maxPriceAge > 0, "Invalid price age");
        require(fifthRoundCap > 0, "Invalid fifth round cap");
        FIFTH_CAP = fifthRoundCap;
        TOTAL_CAP = 4 * ROUND_CAP + fifthRoundCap;
        saleToken = IERC20(token);
        usdt = IERC20(usdt_);
        usdc = IERC20(usdc_);
        priceFeed = AggregatorV3Interface(feed);
        uint8 feedDecimals = priceFeed.decimals();
        require(feedDecimals <= 18, "Unsupported feed decimals");
        ethPriceScale = 10 ** (18 - feedDecimals);
        maxEthPriceAge = maxPriceAge;
        require(configs[4].price == ROUND_FIVE_PRICE, "Invalid fifth round price");

        for (uint8 i = 0; i < MAX_ROUNDS; ++i) {
            RoundConfig memory config = configs[i];
            bool undated = i == 4 && config.startTime == 0 && config.endTime == 0
                && vesting_ != address(0) && IPresaleVesting(vesting_).tgeTimestamp() == 0;
            require(config.price > 0 && (undated || config.startTime < config.endTime), "Invalid round config");
            if (i > 0 && !undated) require(config.startTime >= configs[i - 1].endTime, "Overlapping rounds");
            rounds[i + 1] = RoundInfo(config.price, 0, i == 4 ? fifthRoundCap : ROUND_CAP, false);
            roundWindows[i + 1] = RoundWindow(config.startTime, config.endTime);
        }
        if (vesting_ != address(0)) _bindVesting(vesting_);

        previousPresale = snapshot.source;
        legacySnapshotChainId = snapshot.chainId;
        legacySnapshotBlock = snapshot.blockNumber;
        currentRoundIndex = 5;
        if (snapshot.source != address(0)) {
            require(snapshot.chainId == block.chainid, "Snapshot chain mismatch");
            require(snapshot.blockNumber > 0 && snapshot.blockNumber < block.number, "Invalid snapshot block");
        } else {
            require(snapshot.chainId == 0 && snapshot.blockNumber == 0, "Invalid empty snapshot");
        }
        for (uint8 i = 0; i < 4; ++i) {
            uint256 sold = snapshot.soldByRound[i];
            require(sold <= ROUND_CAP, "Invalid legacy round");
            require(snapshot.source != address(0) || sold == 0, "Invalid empty snapshot");
            rounds[i + 1].totalSold = sold;
            totalTokensSold += sold;
        }
        legacyTokensSold = totalTokensSold;
        emit LegacySalesImported(snapshot.source, totalTokensSold);
    }

    /// @notice Allows deployment before the escrow exists. Binding is permanent and required to open sales.
    function setVesting(address vesting_) external onlyOwner {
        require(address(vesting) == address(0), "Vesting already bound");
        _bindVesting(vesting_);
    }

    function _bindVesting(address vesting_) private {
        require(vesting_.code.length > 0, "Invalid vesting");
        IPresaleVesting escrow = IPresaleVesting(vesting_);
        require(escrow.vestingToken() == address(saleToken), "Vesting token mismatch");
        require(escrow.tgeTimestamp() == roundWindows[5].endTime, "TGE must follow sale");
        vesting = escrow;
        emit VestingBound(vesting_);
    }

    /// @dev Prices and schedules are immutable. The price argument preserves the old selector.
    function startRound(uint8 round, uint256 price) public virtual onlyOwner {
        require(round >= 1 && round <= MAX_ROUNDS, "Invalid round");
        require(round == 5, "Historical round");
        require(price == rounds[round].price, "Price is fixed");
        require(!_roundHasEnded(round), "Round ended");
        require(address(vesting) != address(0) && vesting.presale() == address(this), "Bind vesting first");
        require(_inventoryReady(round), "Fund round inventory first");
        rounds[currentRoundIndex].isActive = false;
        currentRoundIndex = round;
        rounds[round].isActive = true;
        emit RoundStarted(round, price);
    }

    function _inventoryReady(uint8 round) internal view virtual returns (bool) {
        return saleToken.balanceOf(address(this)) >= rounds[round].cap - rounds[round].totalSold;
    }

    function pauseRound() public virtual onlyOwner {
        rounds[currentRoundIndex].isActive = false;
        emit RoundPaused(currentRoundIndex);
    }

    function isRoundOpen() public view returns (bool) {
        RoundWindow memory window = roundWindows[currentRoundIndex];
        return rounds[currentRoundIndex].isActive
            && block.timestamp >= window.startTime && !_roundHasEnded(currentRoundIndex);
    }

    function _roundHasEnded(uint8 round) internal view virtual returns (bool) {
        return block.timestamp >= roundWindows[round].endTime;
    }

    function buyWithUSDT(uint256 amount) external nonReentrant {
        _buyWithStablecoin(amount, usdt, "USDT");
    }

    function buyWithUSDC(uint256 amount) external nonReentrant {
        _buyWithStablecoin(amount, usdc, "USDC");
    }

    function _buyWithStablecoin(uint256 amount, IERC20 token, string memory currency) private {
        require(isRoundOpen(), "Round not open");
        require(amount > 0, "Amount must be > 0");
        uint256 tokens = _tokensForUsd6(amount);
        _recordPurchase(msg.sender, tokens);
        uint256 balanceBefore = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        require(token.balanceOf(address(this)) - balanceBefore == amount, "Unsupported transfer fee");
        _allocateTokens(msg.sender, tokens, amount, currency);
    }

    function buyWithETH() external payable nonReentrant {
        require(isRoundOpen(), "Round not open");
        require(msg.value > 0, "Send ETH");
        uint256 tokens = Math.mulDiv(msg.value, getLatestETHPrice(), rounds[currentRoundIndex].price);
        _recordPurchase(msg.sender, tokens);
        _allocateTokens(msg.sender, tokens, msg.value, "ETH");
    }

    function _tokensForUsd6(uint256 amount) internal view returns (uint256) {
        return Math.mulDiv(amount, 1e30, rounds[currentRoundIndex].price);
    }

    function _recordPurchase(address beneficiary, uint256 amount) internal {
        require(amount > 0, "Token amount is zero");
        RoundInfo storage round = rounds[currentRoundIndex];
        require(round.totalSold + amount <= round.cap, "Round cap exceeded");
        require(totalTokensSold + amount <= TOTAL_CAP, "Total cap exceeded");
        round.totalSold += amount;
        totalTokensSold += amount;
        purchasedTokens[beneficiary] += amount;
    }

    function _fundAllocation(uint256 amount) internal virtual {
        saleToken.safeTransfer(address(vesting), amount);
    }

    function _allocateTokens(address beneficiary, uint256 amount, uint256 cost, string memory currency) internal {
        _fundAllocation(amount);
        vesting.registerPurchase(beneficiary, currentRoundIndex, amount);
        emit TokensPurchased(beneficiary, amount, cost, currency);
    }

    function getLatestETHPrice() public view returns (uint256) {
        (, int256 price, , uint256 updatedAt, ) = priceFeed.latestRoundData();
        require(price > 0, "Invalid ETH price");
        require(updatedAt > 0 && updatedAt <= block.timestamp, "Invalid oracle timestamp");
        require(block.timestamp - updatedAt <= maxEthPriceAge, "ETH price stale");
        return uint256(price) * ethPriceScale;
    }

    function getTokensAmountPerETH() external view returns (uint256) {
        if (!isRoundOpen()) return 0;
        return Math.mulDiv(getLatestETHPrice(), 1e18, rounds[currentRoundIndex].price);
    }

    function withdrawFunds(address token) external onlyOwner nonReentrant {
        uint256 amount;
        if (token == address(0)) {
            amount = address(this).balance;
            (bool success, ) = payable(owner()).call{value: amount}("");
            require(success, "ETH withdrawal failed");
        } else {
            if (token == address(saleToken)) {
                require(
                    !rounds[currentRoundIndex].isActive
                        || _roundHasEnded(currentRoundIndex),
                    "Pause round before withdrawing inventory"
                );
            }
            amount = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransfer(owner(), amount);
        }
        emit FundsWithdrawn(owner(), amount);
    }
}
