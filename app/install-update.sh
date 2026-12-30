#!/bin/sh
# Replaces the app after it has quit, and puts the old one back if anything fails.
# Arguments: process id, installed app, new app, where to keep the old app meanwhile, open|stay
pid=$1; installed=$2; fresh=$3; old=$4; after=$5

tries=0
while kill -0 "$pid" 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -gt 150 ]; then echo "AIteam did not quit, so nothing was changed."; exit 1; fi
  sleep 0.2
done

if mv "$installed" "$old"; then
  if mv "$fresh" "$installed"; then
    echo "Updated."
    rm -rf "$old"
  else
    echo "Could not move the new version into place. Restoring the old one."
    rm -rf "$installed"
    mv "$old" "$installed"
  fi
else
  echo "Could not move the installed version, so nothing was changed."
fi

if [ "$after" = open ]; then open "$installed"; fi
