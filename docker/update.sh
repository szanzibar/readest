#!/bin/sh
# Updates the server to the newest image, with any database change it needs.
set -eu
cd "$(dirname "$0")"
git pull -q --ff-only --no-recurse-submodules
docker compose pull -q client
docker compose up -d --wait db
docker compose exec -T db /docker-entrypoint-initdb.d/zz-readest-migrations.sh
docker compose up -d
