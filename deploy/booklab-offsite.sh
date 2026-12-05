#!/usr/bin/env bash
# Copy last night's Booklab database dump to DigitalOcean Spaces, so a lost droplet
# does not take the backups with it. Runs from cron after booklab-backup.sh.
#
# Install on the droplet (as root):
#   install -m 700 deploy/booklab-offsite.sh /usr/local/bin/booklab-offsite.sh
#   cat > /root/.booklab-offsite.conf <<'EOF'      # chmod 600 afterwards
#   SPACES_KEY=...          # Spaces access key (DO panel → API → Spaces Keys)
#   SPACES_SECRET=...
#   SPACES_REGION=fra1      # the bucket's region
#   SPACES_BUCKET=...       # bucket name; keep it private
#   EOF
#   chmod 600 /root/.booklab-offsite.conf
#   echo '45 2 * * * root /usr/local/bin/booklab-offsite.sh >> /var/log/booklab-backup.log 2>&1 || echo "$(date -Is) OFFSITE FAILED" >> /var/log/booklab-backup.log' > /etc/cron.d/booklab-offsite
#   /usr/local/bin/booklab-offsite.sh    # first run, by hand
#
# Uses only curl (its built-in AWS signing), so nothing new is installed. Each night's
# file is uploaded once, under booklab/<year>/, and checked by size afterwards. Old
# copies are kept; add a lifecycle rule on the bucket if they should expire.
set -euo pipefail

CONF=/root/.booklab-offsite.conf
DIR=/root/backups/nightly

if [ ! -r "$CONF" ]; then
  echo "$(date -Is) OFFSITE SKIPPED: no $CONF yet"
  exit 0
fi
# shellcheck disable=SC1090
. "$CONF"
: "${SPACES_KEY:?missing in $CONF}" "${SPACES_SECRET:?missing in $CONF}" "${SPACES_REGION:?missing in $CONF}" "${SPACES_BUCKET:?missing in $CONF}"

F=$(ls -1t "$DIR"/booklab-*.sql.gz 2>/dev/null | head -n 1 || true)
[ -n "$F" ] || { echo "$(date -Is) OFFSITE FAILED: no dump in $DIR"; exit 1; }
# Never ship a dump that is not a complete gzip file.
gunzip -t "$F"

NAME=$(basename "$F")
YEAR=$(echo "$NAME" | sed -E 's/^booklab-([0-9]{4}).*/\1/')
URL="https://${SPACES_BUCKET}.${SPACES_REGION}.digitaloceanspaces.com/booklab/${YEAR}/${NAME}"
SIGN=(--aws-sigv4 "aws:amz:${SPACES_REGION}:s3" --user "${SPACES_KEY}:${SPACES_SECRET}")
SIZE=$(stat -c %s "$F")

# Already there with the same size: nothing to do (a re-run, or a manual run earlier).
REMOTE=$(curl -sS -I "${SIGN[@]}" "$URL" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}' || true)
if [ "$REMOTE" = "$SIZE" ]; then
  echo "$(date -Is) OFFSITE OK (already uploaded) $NAME"
  exit 0
fi

curl --fail -sS --retry 3 --retry-delay 20 "${SIGN[@]}" -H "x-amz-acl: private" -T "$F" "$URL" >/dev/null

REMOTE=$(curl -sS -I "${SIGN[@]}" "$URL" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}' || true)
if [ "$REMOTE" != "$SIZE" ]; then
  echo "$(date -Is) OFFSITE FAILED: $NAME uploaded as ${REMOTE:-nothing} bytes, expected $SIZE"
  exit 1
fi
echo "$(date -Is) OFFSITE OK $SIZE bytes $NAME → ${SPACES_BUCKET}/booklab/${YEAR}/"
