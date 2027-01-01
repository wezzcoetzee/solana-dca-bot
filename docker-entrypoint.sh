#!/bin/sh
set -e

echo "Checking database..."
bun run db:check

echo "Starting DCA Bot..."
exec bun run start
