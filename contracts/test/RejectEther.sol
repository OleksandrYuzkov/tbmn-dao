// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface ITreasuryWithdraw {
    function withdraw() external;
}

/// @title Допоміжний контракт для тестів: відмовляється приймати ETH
contract RejectEther {
    error NoEtherPlease();

    function pull(ITreasuryWithdraw treasury) external {
        treasury.withdraw();
    }

    receive() external payable {
        revert NoEtherPlease();
    }
}
