#!/usr/bin/env bash
# Local Postgres + Redis setup for Ubuntu / Pop!_OS.
# Uses the standard `postgres` superuser role (password: postgres).
# Idempotent — safe to re-run.
set -euo pipefail

DB_USER="postgres"
DB_PASSWORD="postgres"
DB_NAME="ecc_dev"

require_apt() {
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "This script assumes Debian/Ubuntu (apt). Install Postgres 16 + Redis manually, then re-run." >&2
    exit 1
  fi
}

install_postgres() {
  if command -v psql >/dev/null 2>&1; then
    echo "[pg] psql already installed"
  else
    echo "[pg] installing postgresql-16…"
    sudo apt-get update
    sudo apt-get install -y postgresql-16 postgresql-contrib
  fi
  sudo systemctl enable --now postgresql
}

install_redis() {
  if command -v redis-cli >/dev/null 2>&1; then
    echo "[redis] redis-cli already installed"
  else
    echo "[redis] installing redis-server…"
    sudo apt-get install -y redis-server
  fi
  sudo systemctl enable --now redis-server
}

set_postgres_password() {
  echo "[pg] setting password for postgres role"
  sudo -u postgres psql -c "ALTER ROLE ${DB_USER} WITH LOGIN PASSWORD '${DB_PASSWORD}';"
}

ensure_db() {
  local exists
  exists=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" || true)
  if [[ "${exists}" != "1" ]]; then
    echo "[pg] creating database ${DB_NAME}"
    sudo -u postgres createdb -O "${DB_USER}" "${DB_NAME}"
  else
    echo "[pg] database ${DB_NAME} already exists"
  fi
}

allow_md5_localhost() {
  local hba
  hba=$(sudo -u postgres psql -tAc "SHOW hba_file" | tr -d '[:space:]')
  if [[ -z "${hba}" || ! -f "${hba}" ]]; then
    echo "[pg] could not locate pg_hba.conf — skipping auth tweak" >&2
    return
  fi
  if sudo grep -qE '^host\s+all\s+postgres\s+127\.0\.0\.1/32\s+md5' "${hba}"; then
    echo "[pg] md5 auth already enabled for 127.0.0.1"
    return
  fi
  echo "[pg] enabling md5 auth for postgres@127.0.0.1 in ${hba}"
  echo 'host    all             postgres        127.0.0.1/32            md5' | sudo tee -a "${hba}" >/dev/null
  sudo systemctl reload postgresql
}

require_apt
install_postgres
install_redis
set_postgres_password
ensure_db
allow_md5_localhost

echo
echo "Done. Local services:"
echo "  DATABASE_URL=postgresql://${DB_USER}:${DB_PASSWORD}@localhost:5432/${DB_NAME}?schema=public"
echo "  REDIS_URL=redis://localhost:6379"
echo
echo "Next:"
echo "  cp .env.example .env      # if not already"
echo "  pnpm install              # REQUIRED before any db: script"
echo "  pnpm --filter @ecc/api db:generate"
echo "  pnpm --filter @ecc/api db:migrate"
