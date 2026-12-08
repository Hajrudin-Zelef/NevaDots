#!/bin/sh
# journal.sh — journal auto du cerveau projet (faits bruts, aucun jugement).
# À symliker sur post-commit ET post-merge (jamais de secret dedans) :
#   ln -s ../../scripts/git-hooks/journal.sh .git/hooks/post-commit
#   ln -s ../../scripts/git-hooks/journal.sh .git/hooks/post-merge
# Append-only, fail-open, < 1 s, sans réseau, jamais bloquant.
# N'enregistre JAMAIS de secrets : hash, message, fichiers, branche, date
# uniquement. Ne pas mettre de secret dans un message de commit : ce hook
# enregistre les messages tels quels, il ne filtre rien.
BRAIN_DIR="$(git rev-parse --show-toplevel 2>/dev/null)/.operator"
[ -n "$BRAIN_DIR" ] && [ "$BRAIN_DIR" != "/.operator" ] || exit 0
mkdir -p "$BRAIN_DIR" 2>/dev/null || exit 0
{
  echo "## $(date '+%F %T %Z') $(git branch --show-current 2>/dev/null) $(git log -1 --format='%h %s' 2>/dev/null)"
  git show --stat --format='' HEAD 2>/dev/null | head -12
} >> "$BRAIN_DIR/_journal.md" 2>/dev/null || true
