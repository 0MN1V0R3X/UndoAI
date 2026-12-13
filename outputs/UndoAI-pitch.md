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

**What does the 95/100 score mean?** ArgosX assessed the public surface on December 13, 2026. The scan covered two pages and five views. It excluded signed-in flows and reported four findings.

**What did you build yourself?** I built the project solo with AI coding assistance, including Codex. I used automated tests and browser replays to check the results. The video uses local production screen captures and synthetic narration.

**What would you improve next?** Evaluate the reviewer on more real-world changes, including harmless refactors, and measure how often it raises false alarms.

https://github.com/0MN1V0R3X/UndoAI
