#!/bin/bash
# Refreshes your installed Fieldplan v2 Unraid template from GitHub and carries your saved values over.
# Run on the Unraid terminal:  curl -fsSL https://raw.githubusercontent.com/monoor/fieldplan-app-tstbld/main/unraid/update-template.sh | bash
# Nothing is saved to disk, so there is nothing to clean up. Your old template is backed up first.
set -euo pipefail
DIR="${TEMPLATE_DIR:-/boot/config/plugins/dockerMan/templates-user}"; BAK="${BACKUP_DIR:-/boot/config/plugins/dockerMan/template-backup}"
OLD="$DIR/my-fieldplan-app-tstbld.xml"; URL="${TEMPLATE_URL:-https://raw.githubusercontent.com/monoor/fieldplan-app-tstbld/main/unraid/fieldplan-app-tstbld.xml}"
[ -f "$OLD" ] || { echo "Not found: $OLD"; exit 1; }
mkdir -p "$BAK"; cp "$OLD" "$BAK/my-fieldplan-app-tstbld.$(date +%Y%m%d%H%M%S).xml"
NEW=$(mktemp); curl -fsSL "$URL" -o "$NEW"; grep -q '<Container' "$NEW" || { echo "Download did not look like a template"; exit 1; }
for T in 8080 /data PUID PGID ANTHROPIC_API_KEY GEMINI_API_KEY; do
  v=$(grep -m1 "Target=\"$T\"" "$OLD" | sed -En 's#.*>([^<]*)</Config>.*#\1#p' || true)
  [ -n "$v" ] || continue
  e=$(printf '%s' "$v" | sed 's/[&#\\]/\\&/g')
  sed -i "\@Target=\"$T\"@ s#>[^<]*</Config>#>$e</Config>#" "$NEW"
  echo "kept $T"
done
cp "$NEW" "$OLD"; rm -f "$NEW"
echo "Done. Docker tab → fieldplan-app-tstbld → Edit → Apply to pick up the new fields (backup in $BAK)."
