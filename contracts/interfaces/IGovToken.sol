// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Інтерфейс токена голосу, який потрібен контракту голосування
interface IGovToken {
    /// @notice Голоси адреси на кінець вказаного блоку
    function getPastVotes(address account, uint256 timepoint) external view returns (uint256);

    /// @notice Загальна емісія на кінець вказаного блоку
    function getPastTotalSupply(uint256 timepoint) external view returns (uint256);
}
