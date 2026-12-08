#!/usr/bin/env bash
# Stage the current checkout into the test repo (monoor/fieldplan-app-tstbld) so a change can be tried on Unraid before it goes to main.
# The copy gets its own name, image, container name and port (6303), so it runs next to the real app and never touches its data.
#   usage: scripts/stage-to-test-repo.sh /path/to/clone-of-fieldplan-app-tstbld
# Then commit and push from that clone (main branch); its CI builds ghcr.io/monoor/fieldplan-app-tstbld.
set -euo pipefail
SRC="$(git rev-parse --show-toplevel)"; DEST="${1:?path to a clone of the test repo}"
[ -d "$DEST/.git" ] || { echo "$DEST is not a git clone"; exit 1; }
[ "$(cd "$DEST" && pwd)" != "$SRC" ] || { echo "DEST must not be the main checkout"; exit 1; }
git -C "$DEST" rm -rq --ignore-unmatch . >/dev/null 2>&1 || true          # drop what was staged before (tracked files only)
(cd "$SRC" && git ls-files -z --cached --others --exclude-standard) | (cd "$SRC" && xargs -0 tar cf -) | (cd "$DEST" && tar xf -)
cd "$DEST"
git mv -f unraid/fieldplan-app-tstbld.xml unraid/fieldplan-app-tstbld.xml 2>/dev/null || mv unraid/fieldplan-app-tstbld.xml unraid/fieldplan-app-tstbld.xml
FILES=$(grep -rIl "fieldplan-app-tstbld" --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.git --exclude=package-lock.json . || true)
for f in $FILES; do perl -pi -e 's/fieldplan-app-tstbld(?!-tstbld)/fieldplan-app-tstbld/g' "$f"; done
perl -pi -e 's/\b6300\b/6303/g' README.md docker-compose.yml unraid/fieldplan-app-tstbld.xml
perl -pi -e 's#<Overview>#<Overview>TEST BUILD: staging copy of Fieldplan for trying changes before they reach the main app. Uses its own data folder and port. #' unraid/fieldplan-app-tstbld.xml
perl -pi -e 's/^# Fieldplan \(v2\)$/# Fieldplan (v2) - TEST BUILD\n\nStaging copy of [fieldplan-app-tstbld](https:\/\/github.com\/monoor\/fieldplan-app-tstbld): changes are tried here first. Do not edit by hand; it is overwritten by scripts\/stage-to-test-repo.sh./' README.md
echo "Staged into $DEST. Next: cd $DEST && git add -A && git commit -m '…' && git push origin HEAD:main"
