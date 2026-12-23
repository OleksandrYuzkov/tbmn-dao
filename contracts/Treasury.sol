// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ITreasury} from "./interfaces/ITreasury.sol";

/// @title Скарбниця DAO
/// @notice Приймає внески в ETH і виконує рішення голосування. Виплата лише резервується за
///         отримувачем, а забирає її він сам (pull payment), тож один «поганий» отримувач не блокує інших.
contract Treasury is ITreasury, AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant EXECUTOR_ROLE = keccak256("EXECUTOR_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    mapping(address => uint256) public owed;
    uint256 public totalOwed;

    event Deposited(address indexed from, uint256 amount);
    event Allocated(uint256 indexed proposalId, address indexed recipient, uint256 amount);
    event Withdrawn(address indexed recipient, uint256 amount);

    error InsufficientFunds(uint256 requested, uint256 available);
    error NothingToWithdraw();
    error ZeroAddress();
    error ZeroAmount();
    error TransferFailed();

    /// @param admin адміністратор (у розгортанні це мультипідпис)
    /// @param guardian адреса, яка може поставити скарбницю на паузу
    constructor(address admin, address guardian) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GUARDIAN_ROLE, guardian);
    }

    /// @notice Внесок у скарбницю
    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    /// @inheritdoc ITreasury
    function available() public view returns (uint256) {
        return address(this).balance - totalOwed;
    }

    /// @inheritdoc ITreasury
    function allocate(address recipient, uint256 amount, uint256 proposalId)
        external
        onlyRole(EXECUTOR_ROLE)
        whenNotPaused
    {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 free = available();
        if (amount > free) revert InsufficientFunds(amount, free);
        owed[recipient] += amount;
        totalOwed += amount;
        emit Allocated(proposalId, recipient, amount);
    }

    /// @notice Отримувач забирає всі призначені йому кошти
    function withdraw() external nonReentrant whenNotPaused {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        owed[msg.sender] = 0;
        totalOwed -= amount;
        emit Withdrawn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Аварійна зупинка виплат і призначень
    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    /// @notice Зняття аварійної зупинки
    function unpause() external onlyRole(GUARDIAN_ROLE) {
        _unpause();
    }
}
