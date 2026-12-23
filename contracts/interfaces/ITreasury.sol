// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Інтерфейс скарбниці, через який голосування виконує ухвалені рішення
interface ITreasury {
    /// @notice Призначає виплату отримувачу; кошти він забирає сам через withdraw
    function allocate(address recipient, uint256 amount, uint256 proposalId) external;

    /// @notice Скільки ETH ще не зарезервовано під виплати
    function available() external view returns (uint256);
}
