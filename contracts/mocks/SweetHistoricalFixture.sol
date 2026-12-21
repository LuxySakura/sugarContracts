// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// Three independent simulated deployments. A continuation's counter includes
/// its predecessor, but its purchase event includes only the incremental sale.
contract SweetHistoricalFixture {
    event RoundStarted(uint8 roundIndex, uint256 price);
    event TokensPurchased(address indexed buyer, uint256 amount, uint256 cost, string currency);

    uint8 private immutable round;
    uint256 private immutable sold;
    uint256 private immutable price;
    uint256 public immutable saleClosedAt;

    constructor(uint8 version, address testBuyer) {
        require(block.chainid == 84532 || block.chainid == 31337, "Test only");
        require(version < 3 && testBuyer != address(0), "Invalid fixture");
        round = version == 0 ? 1 : 5;
        price = version == 0 ? 0.08 ether : 0.75 ether;
        uint256 amount = version == 0 ? 10 ether : 50 ether;
        sold = version == 2 ? 2 * amount : amount;
        saleClosedAt = block.timestamp;
        emit RoundStarted(round, price);
        emit TokensPurchased(testBuyer, amount, amount * price / 1 ether, "MOCK");
    }

    function rounds(uint8 index) external view returns (uint256, uint256, uint256, bool) {
        return (index == round ? price : 0, index == round ? sold : 0, 50_000_000 ether, false);
    }
    function roundWindows(uint8) external pure returns (uint256, uint256) { return (0, 0); }
    function vesting() external view returns (address) { return address(this); }
    function presale() external view returns (address) { return address(this); }
}
