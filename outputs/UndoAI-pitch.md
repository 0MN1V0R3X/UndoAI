# UndoAI | HackOdisha 6.0

## 30-second pitch

I asked a coding agent to make a checkout button teal. The button looked right, but the cart total fell to zero. Would you have checked the receipt? I built UndoAI to help people catch that gap. It explains what a prompt could change, helps you write a clearer request, and checks the edits you bring back. In the sandbox, you can watch a bad pricing change get blocked and a corrected version pass while the button stays teal.

## Live demo

1. Open https://undoai-x.ai.studio/#how-it-works and point out the two files.
2. Choose Open Verify, Try a guided example, then Check my changes. Explain why cart.ts matters when only the button color should change.
3. Use Try sandbox demo and select the new proposal. Choose Verify & apply. Show the blocked result, choose Propose baseline fix, then verify again.
4. If the connection drops, play the local MP4. The guided example and sandbox are separate scenarios.

## Judge questions

**What does UndoAI actually run?** Pasted edits receive a text review. The sandbox runs bounded QuickJS checks on stored proposals. The native companion can compare Playwright journeys in separate Git worktrees.

**Why use this alongside Git?** Git shows the history. UndoAI compares the requested behavior with the edits and gives you a concrete follow-up to take back to the agent.

**How does Graphify help?** When a supported graph is present, UndoAI follows reverse dependencies to show which callers might need retesting. Otherwise it uses a source import scanner. Reachability alone does not establish a bug.

**Can a passing check guarantee safety?** No. It covers the scenario exercised. A failing baseline can make a comparison inconclusive, and pasted code cannot prove runtime behavior.

**What does the 97/100 score mean?** The [ArgosX event board](https://getargosx.com/events/hackodisha-6) listed UndoAI at 97 in the Pro category on December 13, tied for 13th at the time of checking. Results are provisional. The earlier 95 came from a different public scan.

**What if AI is unavailable?** The guided example uses built-in checks. Hosted inference is optional. A rules-based forecast cannot anticipate every possible implementation.

**How do you compare with AI code review?** A review often starts with an existing patch. UndoAI starts with the request, records what should stay true and carries those checks into review. The user still chooses what to accept.

**Did a trained model achieve 100% precision?** No. The deterministic baseline flagged seven real regressions and no safe examples on the separate 12-case set. It missed one regression. The dataset is small and the archived report contains no live Adaption comparison.

**What did you build yourself?** I built the project solo with AI coding assistance, including Codex. I used automated tests and browser replays to check the results. The video uses local production screen captures and synthetic narration.

**What would you improve next?** Evaluate the reviewer on more real-world changes, including harmless refactors, and measure how often it raises false alarms.

https://github.com/0MN1V0R3X/UndoAI
