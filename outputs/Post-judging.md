# UndoAI after judging

The hackathon source stays at the hackodisha-6.0 tag. Begin product work on a fresh feature branch after judging.

## First release • Recover one file in the editor

1. Build a VS Code extension for trusted local workspaces. Start and stop the existing Node 24 companion from the command palette. Ask before watching a folder. Show the active folder, skipped files and any watcher failure. Stop on workspace close.
2. Reuse the companion's SQLite snapshots and two-second polling. Explain that rapid edits between scans can merge. Add an explicit checkpoint before an agent session and a final scan when it ends. Keep the history outside the repository.
3. Display a read-only before/after diff for the selected file. Offer Restore only for the latest eligible change. Block unsaved buffers and refuse stale or unsupported paths. Record the restore in history.
4. Test with Cursor, Claude Code and Codex editing the same checkout fixture in separate sessions. Use the same file watcher for each. Label sessions manually until reliable agent attribution exists.

Release when a clean install can capture two edits, restore only the pricing file, retain the new color and refuse a conflicting write after restart. Run this with hosted providers disabled.

## Second release • Review pull requests

Use a read-only GitHub integration to compare a pull request diff with the author's stated checks. Reuse the text verifier and Graphify context. Show unsupported and truncated changes as incomplete. Never execute code from the pull request. Keep review drafts local unless the developer explicitly chooses to publish.

## Later • Local AI and teams

Measure time to first review and fallback behavior with Ollama available and unavailable. Keep the offline guide usable in both cases. Pilot opt-in sharing of redacted check results only after defining workspace permissions, retention, deletion and audit history.
