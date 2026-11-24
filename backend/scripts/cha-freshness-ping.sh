#!/bin/sh
# The daily check on CHA's assessment file, as a Render cron job on the
# Engagement Tracker Workspace. It asks the backend to check; the backend reads
# its own database and sends any alert with its own email settings, so this
# job needs only two settings:
#
#   CHA_CHECK_URL    https://<ET backend>/integrations/cha/freshness-check
#   CHA_CHECK_TOKEN  the same value as the backend's CHA_CHECK_TOKEN
#
# Append ?test=true to CHA_CHECK_URL for one run to get a test email even when
# nothing is wrong, then remove it.
#
# Exits non-zero when the backend can't be reached, refuses the token, or
# couldn't send an alert that was due, so the run shows as failed in Render.
set -eu
: "${CHA_CHECK_URL:?Set CHA_CHECK_URL}"
: "${CHA_CHECK_TOKEN:?Set CHA_CHECK_TOKEN}"

# Retried only when the backend can't be reached (a sleeping service can take
# a minute to wake). An HTTP error is the backend's answer, e.g. that an alert
# couldn't be sent: retrying it would only repeat the attempt.
attempt=1
while :; do
  set +e
  curl --fail-with-body --silent --show-error --max-time 120 \
    -X POST -H "Authorization: Bearer ${CHA_CHECK_TOKEN}" "${CHA_CHECK_URL}"
  code=$?
  set -e
  echo
  case $code in
    0) exit 0 ;;
    6 | 7 | 28 | 52 | 56)
      # DNS, connection refused, timeout, empty reply, connection reset.
      [ "$attempt" -lt 4 ] || exit "$code"
      attempt=$((attempt + 1))
      sleep 30
      ;;
    *) exit "$code" ;;
  esac
done
