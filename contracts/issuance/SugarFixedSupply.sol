// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {SugarCalendar} from "./SugarCalendar.sol";

interface ILaunchVault {
    function vestingToken() external view returns (address);
    function onTge() external;
}

/// @notice Before launch only the designated vesting proxy issues presale
/// receipts. All six formal grants are minted together on confirmed TGE.
contract SugarFixedSupply is ERC20Burnable, AccessControl {
    using SugarCalendar for uint256;

    uint256 public constant INITIAL_SUPPLY = 2_000_000_000 ether;
    uint64 public tgeTimestamp;
    uint8 public immutable privateCliff;
    uint8 public immutable privateTerm;
    enum Group { Community, Treasury, Team, Presale, Liquidity, PrivateSale }
    struct Grant { uint256 amount; uint256 start; uint256 end; }
    address[6] public allocationWallets;
    mapping(address => Grant) public grants;

    event PresaleVaultBound(address indexed vault);
    event TgeConfirmed(uint64 timestamp, address indexed vault);
    event Allocated(Group indexed group, address indexed wallet, uint256 amount, uint256 start, uint256 end);

    /// @dev wallets = community, DAO treasury, team, liquidity, private sale.
    /// The presale grant can only go to the separately bound claim proxy.
    constructor(address admin, address[5] memory wallets, uint8 cliff, uint8 term) ERC20("SUGAR Coin", "SUGAR") {
        require(admin != address(0), "Invalid issuance");
        require(cliff >= 9 && cliff <= 12 && term >= 21 && term <= 24, "Private terms");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        privateCliff = cliff;
        privateTerm = term;
        for (uint256 i; i < 5; ++i) {
            require(wallets[i] != address(0) && wallets[i] != address(this), "Invalid wallet");
            for (uint256 j; j < i; ++j) require(wallets[i] != wallets[j], "Invalid wallet");
            allocationWallets[i < 3 ? i : i + 1] = wallets[i];
        }
    }

    function presaleVault() public view returns (address) {
        return allocationWallets[uint256(Group.Presale)];
    }

    function bindPresaleVault(ILaunchVault vault) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(presaleVault() == address(0) && vault.vestingToken() == address(this), "Invalid vault");
        for (uint256 i; i < 6; ++i) require(allocationWallets[i] != address(vault), "Invalid wallet");
        allocationWallets[uint256(Group.Presale)] = address(vault);
        emit PresaleVaultBound(address(vault));
    }

    /// @notice The execution block fixes the date. No backdating or rescheduling.
    /// A failed presale reconciliation reverts issuance and all schedule changes.
    function confirmTge() external onlyRole(DEFAULT_ADMIN_ROLE) {
        address vault = presaleVault();
        require(tgeTimestamp == 0 && vault != address(0), "Launch unavailable");
        tgeTimestamp = uint64(block.timestamp);
        _allocate(Group.Community, 850_000_000 ether, 0, 48);
        _allocate(Group.Treasury, 360_000_000 ether, 0, 0);
        _allocate(Group.Team, 360_000_000 ether, 12, 36);
        _allocate(Group.Presale, 250_000_000 ether, 0, 0);
        _allocate(Group.Liquidity, 140_000_000 ether, 0, 0);
        _allocate(Group.PrivateSale, 40_000_000 ether, privateCliff, privateTerm);
        ILaunchVault(vault).onTge();
        assert(totalSupply() == INITIAL_SUPPLY);
        emit TgeConfirmed(tgeTimestamp, vault);
    }

    function _allocate(Group group, uint256 amount, uint256 cliff, uint256 term) private {
        address wallet = allocationWallets[uint256(group)];
        uint256 start = uint256(tgeTimestamp).addMonths(cliff);
        uint256 end = start.addMonths(term);
        grants[wallet] = Grant(amount, start, end);
        _mint(wallet, amount);
        emit Allocated(group, wallet, amount, start, end);
    }

    function lockedGrant(address wallet) public view returns (uint256) {
        Grant memory grant = grants[wallet];
        if (block.timestamp >= grant.end) return 0;
        if (block.timestamp <= grant.start) return grant.amount;
        return grant.amount - grant.amount * (block.timestamp - grant.start) / (grant.end - grant.start);
    }

    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0)) require(tgeTimestamp != 0, "TGE pending");
        super._update(from, to, amount);
        if (from != address(0)) require(balanceOf(from) >= lockedGrant(from), "Grant locked");
    }
}
