// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Навмисно вразлива копія скарбниці для демонстрації атаки повторного входу
/// @notice withdraw спершу надсилає ETH і лише потім обнуляє борг, без ReentrancyGuard.
///         НЕ використовувати поза тестами.
contract VulnerableTreasury {
    mapping(address => uint256) public owed;
    uint256 public totalOwed;
    address public immutable executor;

    error NothingToWithdraw();
    error TransferFailed();
    error NotExecutor();

    constructor(address executor_) {
        executor = executor_;
    }

    receive() external payable {}

    function allocate(address recipient, uint256 amount, uint256) external {
        if (msg.sender != executor) revert NotExecutor();
        owed[recipient] += amount;
        totalOwed += amount;
    }

    function available() external view returns (uint256) {
        return address(this).balance - totalOwed;
    }

    function withdraw() external {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        owed[msg.sender] = 0;
        totalOwed -= amount < totalOwed ? amount : totalOwed;
    }
}
