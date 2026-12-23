// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IGovToken} from "./interfaces/IGovToken.sol";
import {ITreasury} from "./interfaces/ITreasury.sol";

/// @title Пропозиції та голосування DAO
/// @notice Власник токенів понад поріг створює пропозицію виплати зі скарбниці. Голосують токени
///         на блок знімка, рішення ухвалюється після дедлайну за умови кворуму і переваги «за».
///         Ухвалену пропозицію будь-хто передає на виконання в скарбницю.
contract Governance is AccessControl, Pausable, Nonces, EIP712 {
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant BALLOT_TYPEHASH =
        keccak256("Ballot(uint256 proposalId,uint8 support,address voter,uint256 nonce,uint256 deadline)");
    uint256 public constant MAX_PAGE = 50;

    enum State {
        Active,
        Defeated,
        Succeeded,
        Executed,
        Canceled
    }

    enum Support {
        Against,
        For,
        Abstain
    }

    struct Proposal {
        address proposer;
        uint48 snapshot;
        uint48 deadline;
        address recipient;
        bool executed;
        bool canceled;
        uint128 forVotes;
        uint128 againstVotes;
        uint128 abstainVotes;
        uint256 amount;
        bytes32 descriptionHash;
    }

    struct ProposalView {
        uint256 id;
        address proposer;
        address recipient;
        uint256 amount;
        uint256 snapshot;
        uint256 deadline;
        uint256 forVotes;
        uint256 againstVotes;
        uint256 abstainVotes;
        uint256 quorum;
        State state;
        bytes32 descriptionHash;
    }

    IGovToken public immutable token;
    ITreasury public immutable treasury;

    uint48 public votingPeriod;
    uint16 public quorumBps;
    uint256 public proposalThreshold;
    uint256 public proposalCount;

    mapping(uint256 => Proposal) private _proposals;
    mapping(uint256 => mapping(address => bool)) public hasVoted;

    event ProposalCreated(
        uint256 indexed id,
        address indexed proposer,
        address indexed recipient,
        uint256 amount,
        uint256 snapshot,
        uint256 deadline,
        string description
    );
    event VoteCast(uint256 indexed id, address indexed voter, Support support, uint256 weight);
    event ProposalExecuted(uint256 indexed id, address indexed executor);
    event ProposalCanceled(uint256 indexed id, address indexed by);
    event ParamsChanged(uint48 votingPeriod, uint16 quorumBps, uint256 proposalThreshold);

    error UnknownProposal(uint256 id);
    error BelowThreshold(uint256 votes, uint256 threshold);
    error NotActive(uint256 id, State state);
    error NotSucceeded(uint256 id, State state);
    error AlreadyVoted(uint256 id, address voter);
    error NoVotingPower(address voter);
    error NotAllowedToCancel(address caller);
    error SignatureExpired(uint256 deadline);
    error InvalidSignature();
    error InvalidParams();
    error ZeroAmount();

    /// @param token_ токен голосу зі знімками
    /// @param treasury_ скарбниця, у якій цей контракт має роль виконавця
    /// @param admin адміністратор параметрів (мультипідпис)
    /// @param guardian хто може ставити на паузу і скасовувати пропозиції
    /// @param votingPeriod_ тривалість голосування в секундах
    /// @param quorumBps_ кворум у базисних пунктах від емісії на момент знімка (2000 = 20 %)
    /// @param threshold_ мінімум голосів для створення пропозиції
    constructor(
        IGovToken token_,
        ITreasury treasury_,
        address admin,
        address guardian,
        uint48 votingPeriod_,
        uint16 quorumBps_,
        uint256 threshold_
    ) EIP712("DAO Governance", "1") {
        token = token_;
        treasury = treasury_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GUARDIAN_ROLE, guardian);
        _setParams(votingPeriod_, quorumBps_, threshold_);
    }

    /// @notice Створює пропозицію виплати зі скарбниці
    /// @param recipient хто отримає кошти
    /// @param amount сума у wei
    /// @param description опис; у сховищі лишається лише його хеш, текст є в події
    /// @return id номер пропозиції
    function propose(address recipient, uint256 amount, string calldata description)
        external
        whenNotPaused
        returns (uint256 id)
    {
        if (amount == 0) revert ZeroAmount();
        uint48 snapshot = uint48(block.number - 1);
        uint256 votes = token.getPastVotes(msg.sender, snapshot);
        uint256 threshold = proposalThreshold;
        if (votes < threshold) revert BelowThreshold(votes, threshold);
        id = ++proposalCount;
        uint48 deadline = uint48(block.timestamp) + votingPeriod;
        Proposal storage p = _proposals[id];
        p.proposer = msg.sender;
        p.snapshot = snapshot;
        p.deadline = deadline;
        p.recipient = recipient;
        p.amount = amount;
        p.descriptionHash = keccak256(bytes(description));
        emit ProposalCreated(id, msg.sender, recipient, amount, snapshot, deadline, description);
    }

    /// @notice Голосує від свого імені
    /// @param id номер пропозиції
    /// @param support 0 проти, 1 за, 2 утримався
    function castVote(uint256 id, Support support) external whenNotPaused returns (uint256) {
        return _castVote(id, msg.sender, support);
    }

    /// @notice Голос за підписом EIP-712: виборець підписує бюлетень, газ платить відправник
    function castVoteBySig(uint256 id, Support support, address voter, uint256 deadline, bytes calldata signature)
        external
        whenNotPaused
        returns (uint256)
    {
        if (block.timestamp > deadline) revert SignatureExpired(deadline);
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(BALLOT_TYPEHASH, id, uint8(support), voter, _useNonce(voter), deadline))
        );
        if (ECDSA.recover(digest, signature) != voter) revert InvalidSignature();
        return _castVote(id, voter, support);
    }

    /// @notice Передає ухвалену пропозицію в скарбницю; викликати може будь-хто
    function execute(uint256 id) external whenNotPaused {
        State s = state(id);
        if (s != State.Succeeded) revert NotSucceeded(id, s);
        Proposal storage p = _proposals[id];
        p.executed = true;
        emit ProposalExecuted(id, msg.sender);
        treasury.allocate(p.recipient, p.amount, id);
    }

    /// @notice Скасування активної пропозиції автором або гардіаном
    function cancel(uint256 id) external {
        State s = state(id);
        if (s != State.Active) revert NotActive(id, s);
        if (msg.sender != _proposals[id].proposer && !hasRole(GUARDIAN_ROLE, msg.sender)) {
            revert NotAllowedToCancel(msg.sender);
        }
        _proposals[id].canceled = true;
        emit ProposalCanceled(id, msg.sender);
    }

    /// @notice Зміна параметрів голосування адміністратором
    function setParams(uint48 votingPeriod_, uint16 quorumBps_, uint256 threshold_)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        _setParams(votingPeriod_, quorumBps_, threshold_);
    }

    /// @notice Аварійна зупинка створення, голосування і виконання
    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    /// @notice Зняття аварійної зупинки
    function unpause() external onlyRole(GUARDIAN_ROLE) {
        _unpause();
    }

    /// @notice Поточний стан пропозиції
    function state(uint256 id) public view returns (State) {
        Proposal storage p = _proposals[id];
        if (p.proposer == address(0)) revert UnknownProposal(id);
        if (p.canceled) return State.Canceled;
        if (p.executed) return State.Executed;
        if (block.timestamp <= p.deadline) return State.Active;
        uint256 forVotes = p.forVotes;
        if (forVotes + p.abstainVotes >= quorum(id) && forVotes > p.againstVotes) return State.Succeeded;
        return State.Defeated;
    }

    /// @notice Кворум пропозиції: частка емісії на момент знімка
    function quorum(uint256 id) public view returns (uint256) {
        return token.getPastTotalSupply(_proposals[id].snapshot) * quorumBps / 10_000;
    }

    /// @notice Повний запис однієї пропозиції
    function getProposal(uint256 id) public view returns (ProposalView memory v) {
        State s = state(id);
        Proposal storage p = _proposals[id];
        v = ProposalView(
            id,
            p.proposer,
            p.recipient,
            p.amount,
            p.snapshot,
            p.deadline,
            p.forVotes,
            p.againstVotes,
            p.abstainVotes,
            quorum(id),
            s,
            p.descriptionHash
        );
    }

    /// @notice Пропозиції сторінками, від найновіших: offset 0 означає останню
    /// @param offset скільки найновіших пропустити
    /// @param limit скільки повернути, не більше MAX_PAGE
    function getProposals(uint256 offset, uint256 limit) external view returns (ProposalView[] memory page) {
        uint256 total = proposalCount;
        if (offset >= total) return new ProposalView[](0);
        if (limit > MAX_PAGE) limit = MAX_PAGE;
        uint256 n = total - offset < limit ? total - offset : limit;
        page = new ProposalView[](n);
        for (uint256 i = 0; i < n; ++i) {
            page[i] = getProposal(total - offset - i);
        }
    }

    /// @notice Домен EIP-712 для підпису бюлетеня в інтерфейсі
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function _castVote(uint256 id, address voter, Support support) internal returns (uint256 weight) {
        State s = state(id);
        if (s != State.Active) revert NotActive(id, s);
        if (hasVoted[id][voter]) revert AlreadyVoted(id, voter);
        Proposal storage p = _proposals[id];
        weight = token.getPastVotes(voter, p.snapshot);
        if (weight == 0) revert NoVotingPower(voter);
        hasVoted[id][voter] = true;
        if (support == Support.For) p.forVotes += uint128(weight);
        else if (support == Support.Against) p.againstVotes += uint128(weight);
        else p.abstainVotes += uint128(weight);
        emit VoteCast(id, voter, support, weight);
    }

    function _setParams(uint48 votingPeriod_, uint16 quorumBps_, uint256 threshold_) internal {
        if (votingPeriod_ == 0 || quorumBps_ == 0 || quorumBps_ > 10_000) revert InvalidParams();
        votingPeriod = votingPeriod_;
        quorumBps = quorumBps_;
        proposalThreshold = threshold_;
        emit ParamsChanged(votingPeriod_, quorumBps_, threshold_);
    }
}
