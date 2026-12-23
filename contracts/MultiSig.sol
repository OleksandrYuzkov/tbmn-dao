// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Мультипідпис M з N для адміністративних дій
/// @notice Тримає ролі адміністратора в токені, скарбниці та голосуванні. Будь-яка адмін-дія
///         виконується лише після підтвердження щонайменше threshold власниками.
contract MultiSig {
    struct Tx {
        address target;
        uint96 confirmations;
        bool executed;
        uint256 value;
        bytes data;
    }

    address[] public owners;
    mapping(address => bool) public isOwner;
    uint256 public immutable threshold;
    Tx[] private _txs;
    mapping(uint256 => mapping(address => bool)) public confirmed;

    event Submitted(uint256 indexed txId, address indexed owner, address indexed target, uint256 value, bytes data);
    event Confirmed(uint256 indexed txId, address indexed owner);
    event Revoked(uint256 indexed txId, address indexed owner);
    event Executed(uint256 indexed txId, address indexed owner);

    error NotOwner(address caller);
    error BadOwners();
    error UnknownTx(uint256 txId);
    error AlreadyExecuted(uint256 txId);
    error AlreadyConfirmed(uint256 txId, address owner);
    error NotConfirmed(uint256 txId, address owner);
    error NotEnoughConfirmations(uint256 have, uint256 need);
    error CallFailed(bytes reason);

    modifier onlyOwner() {
        if (!isOwner[msg.sender]) revert NotOwner(msg.sender);
        _;
    }

    modifier pending(uint256 txId) {
        if (txId >= _txs.length) revert UnknownTx(txId);
        if (_txs[txId].executed) revert AlreadyExecuted(txId);
        _;
    }

    /// @param owners_ власники, без повторів і нульових адрес
    /// @param threshold_ скільки підтверджень потрібно, 1..owners.length
    constructor(address[] memory owners_, uint256 threshold_) {
        if (owners_.length == 0 || threshold_ == 0 || threshold_ > owners_.length) revert BadOwners();
        for (uint256 i = 0; i < owners_.length; ++i) {
            address o = owners_[i];
            if (o == address(0) || isOwner[o]) revert BadOwners();
            isOwner[o] = true;
            owners.push(o);
        }
        threshold = threshold_;
    }

    receive() external payable {}

    /// @notice Пропонує виклик і одразу підтверджує його від автора
    function submit(address target, uint256 value, bytes calldata data) external onlyOwner returns (uint256 txId) {
        txId = _txs.length;
        _txs.push(Tx(target, 0, false, value, data));
        emit Submitted(txId, msg.sender, target, value, data);
        _confirm(txId);
    }

    /// @notice Підтвердження власником
    function confirm(uint256 txId) external onlyOwner pending(txId) {
        _confirm(txId);
    }

    /// @notice Відкликання свого підтвердження до виконання
    function revoke(uint256 txId) external onlyOwner pending(txId) {
        if (!confirmed[txId][msg.sender]) revert NotConfirmed(txId, msg.sender);
        confirmed[txId][msg.sender] = false;
        _txs[txId].confirmations -= 1;
        emit Revoked(txId, msg.sender);
    }

    /// @notice Виконує виклик, якщо зібрано достатньо підтверджень
    function execute(uint256 txId) external onlyOwner pending(txId) {
        Tx storage t = _txs[txId];
        if (t.confirmations < threshold) revert NotEnoughConfirmations(t.confirmations, threshold);
        t.executed = true;
        emit Executed(txId, msg.sender);
        (bool ok, bytes memory reason) = t.target.call{value: t.value}(t.data);
        if (!ok) revert CallFailed(reason);
    }

    /// @notice Опис транзакції мультипідпису
    function getTx(uint256 txId) external view returns (Tx memory) {
        if (txId >= _txs.length) revert UnknownTx(txId);
        return _txs[txId];
    }

    /// @notice Кількість запропонованих транзакцій
    function txCount() external view returns (uint256) {
        return _txs.length;
    }

    function _confirm(uint256 txId) internal {
        if (confirmed[txId][msg.sender]) revert AlreadyConfirmed(txId, msg.sender);
        confirmed[txId][msg.sender] = true;
        _txs[txId].confirmations += 1;
        emit Confirmed(txId, msg.sender);
    }
}
