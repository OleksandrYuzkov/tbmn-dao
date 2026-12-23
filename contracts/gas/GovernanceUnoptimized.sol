// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IGovToken} from "../interfaces/IGovToken.sol";

/// @title Перша версія голосування, залишена лише для порівняння газу до оптимізацій
/// @notice Відмінності від Governance: опис зберігається рядком у сховищі, поля структури не
///         упаковані (кожне займає окремий слот), лічильники голосів uint256, у castVote повторні читання сховища.
///         Перевірка паузи така сама, як в оптимізованій версії, щоб порівняння було чесним.
contract GovernanceUnoptimized {
    struct Proposal {
        address proposer;
        uint256 snapshot;
        uint256 deadline;
        address recipient;
        uint256 amount;
        bool executed;
        bool canceled;
        uint256 forVotes;
        uint256 againstVotes;
        uint256 abstainVotes;
        string description;
    }

    IGovToken public immutable token;
    uint256 public votingPeriod;
    uint256 public proposalThreshold;
    uint256 public proposalCount;
    bool public paused;
    mapping(uint256 => Proposal) public proposals;
    mapping(uint256 => mapping(address => bool)) public hasVoted;

    event ProposalCreated(uint256 indexed id, address indexed proposer, string description);
    event VoteCast(uint256 indexed id, address indexed voter, uint8 support, uint256 weight);

    error BelowThreshold();
    error NotActive();
    error AlreadyVoted();
    error NoVotingPower();
    error EnforcedPause();

    constructor(IGovToken token_, uint256 votingPeriod_, uint256 threshold_) {
        token = token_;
        votingPeriod = votingPeriod_;
        proposalThreshold = threshold_;
    }

    function propose(address recipient, uint256 amount, string calldata description) external returns (uint256) {
        if (paused) revert EnforcedPause();
        if (token.getPastVotes(msg.sender, block.number - 1) < proposalThreshold) revert BelowThreshold();
        proposalCount = proposalCount + 1;
        proposals[proposalCount].proposer = msg.sender;
        proposals[proposalCount].snapshot = block.number - 1;
        proposals[proposalCount].deadline = block.timestamp + votingPeriod;
        proposals[proposalCount].recipient = recipient;
        proposals[proposalCount].amount = amount;
        proposals[proposalCount].description = description;
        emit ProposalCreated(proposalCount, msg.sender, description);
        return proposalCount;
    }

    function castVote(uint256 id, uint8 support) external returns (uint256) {
        if (paused) revert EnforcedPause();
        if (proposals[id].canceled || proposals[id].executed || block.timestamp > proposals[id].deadline) {
            revert NotActive();
        }
        if (hasVoted[id][msg.sender]) revert AlreadyVoted();
        uint256 weight = token.getPastVotes(msg.sender, proposals[id].snapshot);
        if (weight == 0) revert NoVotingPower();
        hasVoted[id][msg.sender] = true;
        if (support == 1) proposals[id].forVotes = proposals[id].forVotes + weight;
        else if (support == 0) proposals[id].againstVotes = proposals[id].againstVotes + weight;
        else proposals[id].abstainVotes = proposals[id].abstainVotes + weight;
        emit VoteCast(id, msg.sender, support, weight);
        return weight;
    }
}
