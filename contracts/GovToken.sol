// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {ERC20Votes} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Votes.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";

/// @title Токен голосу DAO (ERC-20 зі знімками балансів)
/// @notice Голосує не баланс, а делеговані голоси на момент знімка, тому купити голоси після
///         створення пропозиції не вийде. Карбувати може лише MINTER_ROLE, до межі CAP.
contract GovToken is ERC20, ERC20Permit, ERC20Votes, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    uint256 public constant CAP = 10_000_000 ether;

    error CapExceeded(uint256 requested, uint256 available);

    /// @param admin адреса, що отримує ролі адміністратора і мінтера
    constructor(address admin) ERC20("DAO Vote", "VOTE") ERC20Permit("DAO Vote") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, admin);
    }

    /// @notice Карбує токени голосу
    /// @param to отримувач
    /// @param amount кількість у найменших одиницях
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        uint256 left = CAP - totalSupply();
        if (amount > left) revert CapExceeded(amount, left);
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Votes) {
        super._update(from, to, value);
    }

    function nonces(address owner) public view override(ERC20Permit, Nonces) returns (uint256) {
        return super.nonces(owner);
    }
}
